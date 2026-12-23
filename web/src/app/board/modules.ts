/**
 * Module frontends in the browser (ARCHITECTURE §6.9): import each module's frontend.js once
 * and let it register its custom elements; run actions for widgets (with confirmation);
 * reload when a module whose code this page runs is upgraded.
 */
import { useEffect, useState } from 'react';
import { ApiError, post } from '../api.js';

/** What `register(colony)` receives. Additive within colonyApi 1. */
export const COLONY_FRONTEND_API = { apiVersion: 1 } as const;

const scripts = new Map<string, Promise<void>>();
/** Module ids whose frontend.js ran in this page. */
const running = new Set<string>();

export function loadFrontend(moduleId: string, script: string): Promise<void> {
  let p = scripts.get(script);
  if (!p) {
    p = import(/* @vite-ignore */ script).then((mod: { register?: (c: unknown) => void }) => {
      running.add(moduleId);
      mod.register?.(COLONY_FRONTEND_API);
    });
    // A failed load (offline, module just disabled) may be retried later.
    p.catch(() => scripts.delete(script));
    scripts.set(script, p);
  }
  return p;
}

export const frontendRunning = (moduleId: string) => running.has(moduleId);

// ---- reload on module changes ---------------------------------------------------------------

let blockers = 0;
/** While something holds this (e.g. the board editor), module updates don't reload the page. */
export function holdReload(): () => void {
  blockers++;
  return () => void blockers--;
}
export const reloadHeld = () => blockers > 0;

// ---- confirmations --------------------------------------------------------------------------

export interface PendingConfirm {
  message: string;
  resolve: (ok: boolean) => void;
}
let pending: PendingConfirm | null = null;
const confirmListeners = new Set<() => void>();
const setPending = (p: PendingConfirm | null) => {
  pending = p;
  confirmListeners.forEach((l) => l());
};

/** Ask the user (rendered by <ConfirmHost/>). A second question cancels the first. */
export function askConfirm(message: string): Promise<boolean> {
  pending?.resolve(false);
  return new Promise((resolve) => setPending({ message, resolve }));
}

export function usePendingConfirm(): [PendingConfirm | null, (ok: boolean) => void] {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    confirmListeners.add(l);
    return () => void confirmListeners.delete(l);
  }, []);
  return [
    pending,
    (ok) => {
      const p = pending;
      setPending(null);
      p?.resolve(ok);
    },
  ];
}

type RunResult =
  | { status: 'ok' | 'error'; message: string | null; data: unknown; logId: number }
  | { status: 'confirm'; token: string; message: string };

/**
 * Run an action for a widget. Actions that need confirmation ask first; the result's message
 * is returned, an error is thrown as Error(message). Declined → { status: 'cancelled' }.
 */
export async function runAction(
  key: string,
  target: string | null,
  params: Record<string, unknown> = {},
  via: 'widget' | 'search' = 'widget',
  /** How to ask "are you sure?" (default: the app-wide dialog in LiveBridge). */
  confirm: (message: string) => Promise<boolean> = askConfirm,
): Promise<{ status: string; message: string | null; data?: unknown }> {
  const path = `/actions/${encodeURIComponent(key)}/run`;
  const body = { target, params, via };
  try {
    let r = await post<RunResult>(path, body);
    if (r.status === 'confirm') {
      if (!(await confirm(r.message))) return { status: 'cancelled', message: null };
      r = await post<RunResult>(path, { ...body, confirmToken: r.token });
    }
    if (r.status === 'error') throw new Error(r.message ?? 'The action failed.');
    if (r.status === 'confirm') throw new Error(r.message);
    return { status: r.status, message: r.message, data: r.data };
  } catch (err) {
    if (err instanceof ApiError) throw new Error(err.message, { cause: err });
    throw err;
  }
}

/** `context.runUserAction`: for the actions every signed-in user may run (`access: 'user'`). */
export const runUserAction = (key: string, params: Record<string, unknown> = {}) =>
  runAction(key, null, params);
