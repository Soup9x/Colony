/**
 * The core ⇄ worker protocol (internal; modules use the Sdk interface, not this).
 * Only types and plain JS: the sandboxed worker runtime loads this file.
 */
import type { FormatPrefs } from './format.ts';
import type {
  Actor,
  ColonyEvent,
  DeviceSectionTarget,
  InboxMessage,
  Json,
  WidgetIntegration,
} from './module.ts';

export * from './rpc.ts';

export interface WorkerInit {
  moduleId: string;
  version: string;
  /** Absolute path of the module's backend.js. */
  backendPath: string;
  settings: Record<string, Json>;
  prefs: FormatPrefs;
  mock: boolean;
}

/** What the loaded backend implements, reported back from `init`. */
export interface WorkerCapabilities {
  hooks: string[];
  widgets: string[];
  mockWidgets: string[];
  /** Absent from workers built with an SDK before live video. */
  videos?: string[];
  /** Absent from workers built with an SDK before device sections had data. */
  deviceSections?: string[];
  /** Absent from workers built with an SDK before device columns. */
  deviceColumns?: string[];
  /** Absent from workers built with an SDK before pages had data. */
  pages?: string[];
  actions: string[];
  jobs: string[];
  integrations: string[];
  services: Record<string, string[]>;
  search: boolean;
  /** Absent from workers built with an SDK before it. */
  attention?: boolean;
  /** Absent from workers built with an SDK before `sdk.inbox`. */
  receive?: boolean;
  /** Absent from workers built with an SDK before settings lookups. */
  lookups?: string[];
  migrateSettings: boolean;
}

export type { Actor };

/** Methods the core calls on the worker. */
export interface CoreToWorker {
  init: { params: WorkerInit; result: WorkerCapabilities };
  ping: { params: undefined; result: 'pong' };
  hook: { params: { name: string; args?: Json }; result: unknown };
  migrateSettings: {
    params: { from: string; to: string; settings: Record<string, Json> };
    result: Record<string, Json>;
  };
  widget: {
    params: {
      provider: string;
      options: Record<string, Json>;
      widgetId: string;
      integrationId?: number;
      integration?: WidgetIntegration;
      integrations?: WidgetIntegration[];
      params?: Record<string, string>;
      actor?: Actor;
    };
    result: unknown;
  };
  /** Same parameters as `widget`; the answer is a VideoSource. */
  video: { params: CoreToWorker['widget']['params']; result: unknown };
  deviceSection: {
    params: {
      provider: string;
      device: DeviceSectionTarget;
      params?: Record<string, string>;
      actor?: Actor;
    };
    result: unknown;
  };
  deviceColumns: {
    params: { provider: string; devices: DeviceSectionTarget[]; actor?: Actor };
    result: unknown;
  };
  page: {
    params: { provider: string; params?: Record<string, string>; actor?: Actor };
    result: unknown;
  };
  action: {
    params: {
      id: string;
      target: string | null;
      params: Record<string, Json>;
      /** What an `integration:<id>` target is. */
      integration?: WidgetIntegration;
      actor?: Actor;
      /** This run's grant for ctx.agents.act (absent from cores before agent actions). */
      runId?: string;
    };
    result: unknown;
  };
  search: { params: { query: string; actor?: Actor }; result: unknown };
  attention: { params: { integrations: WidgetIntegration[] }; result: unknown };
  receive: { params: InboxMessage; result: unknown };
  lookup: { params: { name: string; query: string; actor?: Actor }; result: unknown };
  integrationTest: {
    params: { type: string; config: Record<string, Json>; secrets: Record<string, string> };
    result: unknown;
  };
  job: { params: { id: string; jobId: string; data: Json }; result: unknown };
  service: {
    params: {
      name: string;
      method: string;
      args: Json;
      actor?: Actor;
      integrations: WidgetIntegration[];
    };
    result: unknown;
  };
  scheduleRun: { params: { id: string }; result: unknown };
  shutdown: { params: undefined; result: null };
}

/** Notifications the core sends to the worker (no response). */
export interface CoreToWorkerNotify {
  event: { subId: string; event: ColonyEvent };
  settingsChanged: { settings: Record<string, Json> };
  prefsChanged: { prefs: FormatPrefs };
  /** A piece of the answer to the worker's `sdk.http.stream` call with this id. */
  httpText: { streamId: string; text: string };
  /** What arrived on the worker's `sdk.tls.connect` connection with this id, as base64. */
  tlsData: { id: string; data: string };
  /** That connection is over. */
  tlsClosed: { id: string; error: string | null; code?: string };
}

/** Notifications the worker sends (no response). */
export interface WorkerNotify {
  log: { level: 'debug' | 'info' | 'warn' | 'error'; msg: string; data?: Record<string, unknown> };
}

/**
 * Worker → core SDK calls are named `sdk.<area>.<fn>` (e.g. `sdk.kv.get`) and take a params
 * object. The full list lives with the core's SDK host; every call is permission-checked there.
 */
export const SDK_PREFIX = 'sdk.';

/** The longest an sdk.http.stream call may take in all. */
export const HTTP_STREAM_MAX_MS = 30 * 60_000;

export const HOOKS = ['onInstall', 'onEnable', 'onDisable', 'onUpgrade', 'onUninstall'] as const;
export type HookName = (typeof HOOKS)[number];
