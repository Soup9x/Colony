/**
 * Module worker entry point. The core forks one of these per enabled module with Node's
 * permission model on (read-only access to the module's package folder and this runtime;
 * no network, child processes, workers, addons or file writes) and talks to it over
 * JSON-RPC on the IPC channel. Only Node builtins and SDK files may be imported here.
 */

import { pathToFileURL } from 'node:url';
import { createFormat, DEFAULT_FORMAT_PREFS, type FormatPrefs } from '../format.ts';
import {
  HOOKS,
  HTTP_STREAM_MAX_MS,
  RPC_METHOD_NOT_FOUND,
  RpcError,
  RpcPeer,
  type Actor,
  type CoreToWorker,
  type CoreToWorkerNotify,
  type WorkerCapabilities,
  type WorkerInit,
} from '../ipc.ts';
import type {
  ColonyEvent,
  Device,
  HandlerContext,
  HttpResponse,
  Json,
  ModuleDefinition,
  Sdk,
  TlsHandlers,
  WidgetContext,
} from '../module.ts';

// Imports above are SDK files only. Module code is imported in start(), after the lockdown.

// ---- 1. Lock down process APIs the permission model doesn't cover -------------------------
// Signals: every process in the container runs as the same user, so without this a module
// could kill the core or switch on its debugger (_debugProcess sends SIGUSR1).
const send = process.send?.bind(process);
if (!send) {
  console.error('colony worker: no IPC channel; this file is started by the Colony core');
  process.exit(1);
}
const denied = (name: string) => () => {
  throw Object.assign(new Error(`process.${name} is not available to modules`), {
    code: 'ERR_ACCESS_DENIED',
  });
};
for (const k of [
  'kill',
  '_kill',
  '_debugProcess',
  'dlopen',
  'setuid',
  'setgid',
  'seteuid',
  'setegid',
  'setgroups',
  'initgroups',
  'send',
  'disconnect',
]) {
  if (k in process) {
    Object.defineProperty(process, k, { value: denied(k), writable: false, configurable: false });
  }
}

// ---- 2. RPC with the core ---------------------------------------------------------------

let def: ModuleDefinition = {};
let init: WorkerInit | null = null;
let settings: Record<string, Json> = {};
let prefs: FormatPrefs = DEFAULT_FORMAT_PREFS;
const settingsListeners: ((s: Record<string, Json>) => void)[] = [];
const scheduled = new Map<string, () => unknown>();
/** Running sdk.http.stream calls: where their text goes. */
const streams = new Map<string, (text: string) => void>();
/** Open sdk.tls connections. */
const tlsOpen = new Map<string, TlsHandlers>();
const subscriptions = new Map<string, (e: ColonyEvent) => unknown>();
let seq = 0;

const rpc = new RpcPeer(
  (msg) => send(msg),
  (method, params) => handle(method, params),
);
process.on('message', (m) => rpc.handle(m));

const call = <T = unknown>(method: string, params?: unknown, timeoutMs?: number) =>
  rpc.call<T>(`sdk.${method}`, params, timeoutMs);

const log =
  (level: 'debug' | 'info' | 'warn' | 'error') => (msg: string, data?: Record<string, unknown>) =>
    rpc.notify('log', { level, msg: String(msg), data });

process.on('unhandledRejection', (reason) => {
  log('error')(
    `Unhandled promise rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`,
  );
});

// ---- 3. The sdk object handed to the module --------------------------------------------
function makeSdk(i: WorkerInit): Sdk {
  return {
    module: { id: i.moduleId, version: i.version },
    mock: i.mock,
    log: { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') },
    settings: {
      get: async <T>() => structuredClone(settings) as T,
      onChange: (fn) => void settingsListeners.push(fn),
    },
    kv: {
      // The core answers null for "nothing there" (JSON has no undefined); the SDK's types say
      // undefined, as the fake core gives.
      get: async <T>(key: string) => (await call<T | null>('kv.get', { key })) ?? undefined,
      set: async (key, value, opts) =>
        void (await call('kv.set', { key, value, ttlSec: opts?.ttlSec })),
      delete: async (key) => void (await call('kv.delete', { key })),
      list: (prefix) => call('kv.list', { prefix }),
    },
    db: { query: (sql, params) => call('db.query', { sql, params: params ?? [] }, 30_000) },
    secrets: {
      get: async (name) => (await call<string | null>('secrets.get', { name })) ?? undefined,
      set: async (name, value) => void (await call('secrets.set', { name, value })),
      delete: async (name) => void (await call('secrets.delete', { name })),
    },
    http: {
      async fetch(url, req) {
        const timeoutMs = Math.min(req?.timeoutMs ?? 10_000, 60_000);
        const r = await call<Omit<HttpResponse, 'json'>>(
          'http.fetch',
          { url, ...req, timeoutMs },
          timeoutMs + 5_000,
        );
        return { ...r, json: <T>() => JSON.parse(r.body) as T };
      },
      async stream(url, { signal, ...req }, onText) {
        const aborted = () => new RpcError('The request was aborted.', 'ERR_ABORTED');
        if (signal?.aborted) throw aborted();
        const streamId = `h${++seq}`;
        const abort = () => void call('http.abort', { streamId }).catch(() => {});
        // A listener that throws ends the stream; its error is what the caller gets.
        let failure: { error: unknown } | null = null;
        streams.set(streamId, (text) => {
          if (failure || signal?.aborted) return;
          try {
            onText(text);
          } catch (error) {
            failure = { error };
            abort();
          }
        });
        signal?.addEventListener('abort', abort, { once: true });
        try {
          const r = await call<Omit<HttpResponse, 'json'>>(
            'http.stream',
            { ...req, url, streamId },
            HTTP_STREAM_MAX_MS + 5_000,
          );
          return { ...r, json: <T>() => JSON.parse(r.body) as T };
        } catch (err) {
          throw failure ? (failure as { error: unknown }).error : err;
        } finally {
          streams.delete(streamId);
          signal?.removeEventListener('abort', abort);
        }
      },
    },
    tls: {
      async connect(to, on) {
        const id = `t${++seq}`;
        // The answer to connect() and what follows can arrive in one go: the module gets its
        // connection first.
        let early: (() => void)[] | null = [];
        let left = false;
        const inOrder = (fn: () => void) => (early ? void early.push(fn) : fn());
        tlsOpen.set(id, {
          data: (d) => inOrder(() => left || on.data(d)),
          close: (e) => inOrder(() => left || on.close(e)),
        });
        const timeoutMs = Math.min(to.timeoutMs ?? 10_000, 60_000);
        try {
          await call('tls.connect', { ...to, timeoutMs, id }, timeoutMs + 5_000);
        } catch (err) {
          tlsOpen.delete(id);
          throw err;
        }
        setImmediate(() => {
          const waiting = early ?? [];
          early = null;
          // One that throws is logged (unhandledRejection), as it doesn't end the worker otherwise.
          for (const fn of waiting) void Promise.resolve().then(fn);
        });
        const end = () => void call('tls.close', { id }).catch(() => {});
        return {
          write(data) {
            if (!tlsOpen.has(id)) return;
            call('tls.write', { id, data: Buffer.from(data as string).toString('base64') }).catch(
              (e: Error) => {
                if (!tlsOpen.delete(id)) return;
                end();
                on.close(e);
              },
            );
          },
          close() {
            left = true;
            if (tlsOpen.delete(id)) end();
          },
        };
      },
    },
    schedule: {
      every(interval, fn, opts) {
        const id = `s${++seq}`;
        scheduled.set(id, fn);
        call('schedule.add', { id, kind: 'every', spec: interval, name: opts?.name }).catch(
          (e: Error) => log('error')(`schedule.every failed: ${e.message}`),
        );
        return { cancel: () => cancelSchedule(id) };
      },
      cron(expr, fn, opts) {
        const id = `s${++seq}`;
        scheduled.set(id, fn);
        call('schedule.add', { id, kind: 'cron', spec: expr, name: opts?.name }).catch((e: Error) =>
          log('error')(`schedule.cron failed: ${e.message}`),
        );
        return { cancel: () => cancelSchedule(id) };
      },
    },
    get format() {
      return createFormat(prefs);
    },
    status: { set: async (s) => void (await call('status.set', s)) },
    events: {
      publish: async (type, payload, opts) =>
        void (await call('events.publish', {
          type,
          payload: payload ?? null,
          subject: opts?.subject,
        })),
      subscribe(type, fn) {
        const subId = `e${++seq}`;
        subscriptions.set(subId, fn);
        call('events.subscribe', { subId, type }).catch((e: Error) =>
          log('error')(`events.subscribe failed: ${e.message}`),
        );
      },
    },
    devices: {
      list: (filter) => call('devices.list', { filter }),
      get: async (id) => (await call<Device | null>('devices.get', { id })) ?? undefined,
    },
    metrics: {
      write: async (samples) => void (await call('metrics.write', { samples })),
      query: (q) => call('metrics.query', q, 30_000),
    },
    jobs: {
      enqueue: (type, data, opts) =>
        call('jobs.enqueue', { type, data: data ?? null, delaySec: opts?.delaySec }),
    },
    checks: {
      http: (key, check) => call('checks.http', { key, ...check }),
      watch: (key, check) => call('checks.watch', { key, ...check }),
      // Longer than a probe takes: it may have to wait its turn behind others.
      run: async (key) => (await call('checks.run', { key }, 60_000)) ?? undefined,
      get: async (key) => (await call('checks.get', { key })) ?? undefined,
      list: () => call('checks.list', {}),
      remove: async (key) => void (await call('checks.remove', { key })),
    },
    notify: (n) => call('notify', n),
    attention: { list: () => call('attention.list', {}, 15_000) },
    inbox: {
      create: (name) => call('inbox.create', { name }),
      list: () => call('inbox.list', {}),
      remove: async (id) => void (await call('inbox.remove', { id })),
    },
    services: {
      call: (ref, method, args) =>
        call('services.call', { ref, method, args: args ?? null }, 30_000),
    },
    agents: {
      list: () => call('agents.list', {}),
      setTargets: async (collector, targets) => {
        await call('agents.setTargets', { collector, targets });
      },
    },
  };
}

function cancelSchedule(id: string) {
  scheduled.delete(id);
  call('schedule.cancel', { id }).catch(() => {});
}

let sdk: Sdk | null = null;
const ctx = (actor?: Actor): HandlerContext => ({ sdk: sdk!, ...(actor ? { actor } : {}) });

function notFound(what: string): never {
  throw new RpcError(`This module has no ${what}.`, 'ERR_NOT_IMPLEMENTED', RPC_METHOD_NOT_FOUND);
}

// ---- 4. Requests from the core ------------------------------------------------------------
type P<K extends keyof CoreToWorker> = CoreToWorker[K]['params'];

const widgetCtx = (p: P<'widget'>): WidgetContext => ({
  ...ctx(p.actor),
  widgetId: p.widgetId,
  params: p.params ?? {},
  ...(p.integrationId !== undefined ? { integrationId: p.integrationId } : {}),
  ...(p.integration ? { integration: p.integration, integrationId: p.integration.id } : {}),
  ...(p.integrations ? { integrations: p.integrations } : {}),
});

async function handle(method: string, params: unknown): Promise<unknown> {
  switch (method) {
    case 'init':
      return start(params as P<'init'>);
    case 'ping':
      return 'pong';
    case 'shutdown':
      setTimeout(() => process.exit(0), 10);
      return null;
  }
  if (!sdk) throw new RpcError('Worker not initialized.', 'ERR_NOT_READY');

  switch (method) {
    case 'hook': {
      const { name, args } = params as P<'hook'>;
      if (!(HOOKS as readonly string[]).includes(name)) throw new RpcError(`Unknown hook ${name}`);
      const fn = def[name as (typeof HOOKS)[number]] as
        ((sdk: Sdk, a?: unknown) => unknown) | undefined;
      return fn ? ((await fn.call(def, sdk, args)) ?? null) : null;
    }
    case 'migrateSettings': {
      const p = params as P<'migrateSettings'>;
      return def.migrateSettings ? def.migrateSettings(p.from, p.to, p.settings) : p.settings;
    }
    case 'widget': {
      const p = params as P<'widget'>;
      const mockFn = init?.mock ? def.mock?.widgets?.[p.provider] : undefined;
      if (mockFn) return mockFn(p.options);
      const fn = def.widgets?.[p.provider] ?? notFound(`widget data provider "${p.provider}"`);
      return fn(p.options, widgetCtx(p));
    }
    case 'video': {
      const p = params as P<'video'>;
      const fn = def.videos?.[p.provider] ?? notFound(`video provider "${p.provider}"`);
      return fn(p.options, widgetCtx(p));
    }
    case 'deviceSection': {
      const p = params as P<'deviceSection'>;
      const fn =
        def.deviceSections?.[p.provider] ?? notFound(`device section provider "${p.provider}"`);
      return fn(p.device, { ...ctx(p.actor), params: p.params ?? {} });
    }
    case 'deviceColumns': {
      const p = params as P<'deviceColumns'>;
      const fn =
        def.deviceColumns?.[p.provider] ?? notFound(`device column provider "${p.provider}"`);
      return fn(p.devices, ctx(p.actor));
    }
    case 'page': {
      const p = params as P<'page'>;
      const fn = def.pages?.[p.provider] ?? notFound(`page data provider "${p.provider}"`);
      return fn({ ...ctx(p.actor), params: p.params ?? {} });
    }
    case 'action': {
      const p = params as P<'action'>;
      const fn = def.actions?.[p.id] ?? notFound(`action "${p.id}"`);
      const runId = p.runId;
      return fn(p.target, p.params, {
        ...ctx(p.actor),
        ...(p.integration ? { integration: p.integration } : {}),
        agents: {
          // The core accepts the run's grant only while this action runs.
          act: (agentId, collector, action, actParams) => {
            if (!runId)
              return Promise.reject(new Error('This Colony is too old for agent actions.'));
            return call(
              'agents.act',
              { runId, agentId, collector, action, params: actParams ?? null },
              130_000,
            );
          },
        },
      });
    }
    case 'search': {
      const p = params as P<'search'>;
      return def.search ? def.search(p.query, ctx(p.actor)) : [];
    }
    case 'attention': {
      const p = params as P<'attention'>;
      return def.attention ? def.attention({ ...ctx(), integrations: p.integrations ?? [] }) : [];
    }
    case 'receive': {
      const fn = def.receive ?? notFound('receive handler');
      return (await fn.call(def, params as P<'receive'>, ctx())) ?? null;
    }
    case 'lookup': {
      const p = params as P<'lookup'>;
      const fn = def.lookups?.[p.name] ?? notFound(`settings lookup "${p.name}"`);
      return fn(p.query, ctx(p.actor));
    }
    case 'integrationTest': {
      const p = params as P<'integrationTest'>;
      const t = def.integrations?.[p.type] ?? notFound(`integration type "${p.type}"`);
      return t.test(p.config, p.secrets, ctx());
    }
    case 'job': {
      const p = params as P<'job'>;
      const fn = def.jobs?.[p.id] ?? notFound(`job handler "${p.id}"`);
      return fn(p.data, {
        ...ctx(),
        jobId: p.jobId,
        progress: async (fraction, message) =>
          void (await call('jobs.progress', { jobId: p.jobId, fraction, message })),
      });
    }
    case 'service': {
      const p = params as P<'service'>;
      const fn =
        def.services?.[p.name]?.[p.method] ?? notFound(`service method ${p.name}.${p.method}`);
      return fn(p.args, { ...ctx(p.actor), integrations: p.integrations ?? [] });
    }
    case 'scheduleRun': {
      const fn = scheduled.get((params as P<'scheduleRun'>).id);
      return fn ? ((await fn()) ?? null) : null;
    }
    // Notifications
    case 'event': {
      const p = params as CoreToWorkerNotify['event'];
      await subscriptions.get(p.subId)?.(p.event);
      return null;
    }
    case 'settingsChanged': {
      settings = (params as CoreToWorkerNotify['settingsChanged']).settings;
      for (const fn of settingsListeners) {
        try {
          fn(structuredClone(settings));
        } catch (e) {
          log('error')(`settings.onChange handler failed: ${(e as Error).message}`);
        }
      }
      return null;
    }
    case 'httpText': {
      const p = params as CoreToWorkerNotify['httpText'];
      streams.get(p.streamId)?.(p.text);
      return null;
    }
    case 'tlsData': {
      const p = params as CoreToWorkerNotify['tlsData'];
      tlsOpen.get(p.id)?.data(Buffer.from(p.data, 'base64'));
      return null;
    }
    case 'tlsClosed': {
      const p = params as CoreToWorkerNotify['tlsClosed'];
      const on = tlsOpen.get(p.id);
      tlsOpen.delete(p.id);
      on?.close(p.error === null ? null : new RpcError(p.error, p.code));
      return null;
    }
    case 'prefsChanged':
      prefs = (params as CoreToWorkerNotify['prefsChanged']).prefs;
      return null;
  }
  throw new RpcError(`Unknown method ${method}`, 'ERR_UNKNOWN_METHOD', RPC_METHOD_NOT_FOUND);
}

async function start(i: WorkerInit): Promise<WorkerCapabilities> {
  if (init) throw new RpcError('Already initialized.');
  init = i;
  settings = i.settings;
  prefs = i.prefs;
  const mod = (await import(pathToFileURL(i.backendPath).href)) as { default?: unknown };
  const d = mod.default;
  if (!d || typeof d !== 'object') {
    throw new RpcError('backend.js must default-export defineModule({...}).', 'ERR_BAD_MODULE');
  }
  def = d as ModuleDefinition;
  sdk = makeSdk(i);
  const keys = (o: object | undefined) => Object.keys(o ?? {});
  return {
    hooks: HOOKS.filter((h) => typeof def[h] === 'function'),
    widgets: keys(def.widgets),
    videos: keys(def.videos),
    mockWidgets: keys(def.mock?.widgets),
    deviceSections: keys(def.deviceSections),
    deviceColumns: keys(def.deviceColumns),
    pages: keys(def.pages),
    actions: keys(def.actions),
    jobs: keys(def.jobs),
    integrations: keys(def.integrations),
    services: Object.fromEntries(
      Object.entries(def.services ?? {}).map(([n, m]) => [n, Object.keys(m)]),
    ),
    search: typeof def.search === 'function',
    attention: typeof def.attention === 'function',
    receive: typeof def.receive === 'function',
    lookups: keys(def.lookups),
    migrateSettings: typeof def.migrateSettings === 'function',
  };
}
