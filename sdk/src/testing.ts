/**
 * A fake core for module unit tests: runs a module definition in-process with an in-memory
 * SDK, so tests don't need Colony, a database or a network. It checks the same permissions
 * the real core does (network allowlist, secrets, devices, declared events and jobs) and
 * throws the same error codes, so a module that passes here behaves the same when installed.
 *
 *   import { createFakeCore } from '@colony/sdk/testing';
 *   const core = createFakeCore(module, { manifest, settings: { host: 'nas' } });
 *   await core.start();                       // onInstall + onEnable
 *   expect(await core.widget('summary')).toEqual(...);
 */
import { parseCheckUrl, parseDnsServers, type CheckTarget } from './checks.ts';
import { createFormat, DEFAULT_FORMAT_PREFS, type FormatPrefs } from './format.ts';
import { isCoreEvent } from './coreEvents.ts';
import type { Manifest } from './manifest.ts';
import type {
  ActionContext,
  Actor,
  AgentInfo,
  AgentTarget,
  AttentionItem,
  AttentionList,
  ColonyEvent,
  Device,
  DeviceColumnCells,
  DeviceSectionTarget,
  HandlerContext,
  HttpRequest,
  HttpResponse,
  InboxAddress,
  Json,
  CheckResult,
  MetricQuery,
  MetricSample,
  ModuleDefinition,
  Notification,
  Sdk,
  Status,
  TlsTarget,
  VideoSource,
  WidgetIntegration,
} from './module.ts';
import {
  hostAllowed,
  integrationHosts,
  targetsProblem,
  tlsProblem,
  videoProblem,
  widgetHosts,
} from './network.ts';
import { RpcError } from './rpc.ts';

export interface FakeHttpRequest extends HttpRequest {
  url: string;
}
export interface FakeHttpResponse extends Partial<Omit<HttpResponse, 'json' | 'ok'>> {
  /** For sdk.http.stream: the pieces to hand over one by one (default: `body` in one piece). */
  chunks?: Iterable<string> | AsyncIterable<string>;
}
export type FakeHttpHandler = (
  req: FakeHttpRequest,
) => FakeHttpResponse | Promise<FakeHttpResponse>;

/** The other end of an `sdk.tls.connect` connection in a test. */
export interface FakeTlsPeer {
  /** The module wrote something. */
  data?(chunk: Uint8Array): void;
  /** The module closed the connection. */
  close?(): void;
}
/**
 * Plays the device: `to.send` gives the module something, `to.end` ends the connection. Throw to
 * refuse it.
 */
export type FakeTlsHandler = (
  target: TlsTarget,
  to: { send(data: Uint8Array | string): void; end(error?: Error): void },
) => FakeTlsPeer | Promise<FakeTlsPeer>;

export interface FakeCoreOptions {
  /** The module's manifest (permissions, events, jobs are enforced from it). */
  manifest?: Partial<Manifest>;
  settings?: Record<string, Json>;
  prefs?: Partial<FormatPrefs>;
  mock?: boolean;
  devices?: Device[];
  /**
   * Answers sdk.http.fetch and sdk.http.stream calls (after the allowlist check). Default: 404.
   * For a request with `encoding: 'base64'`, give `body` as base64.
   */
  http?: FakeHttpHandler;
  /** Answers sdk.tls.connect calls (after the allowlist check). Default: refused. */
  tls?: FakeTlsHandler;
  /** Answers sdk.db.query. Default: throws (use an integration test for SQL). */
  db?: (
    sql: string,
    params: unknown[],
  ) => { rows: unknown[]; rowCount?: number } | Promise<{ rows: unknown[]; rowCount?: number }>;
  /** Answers sdk.services.call. */
  services?: (ref: string, method: string, args: Json) => unknown;
  /** Fixed clock for sdk.format and kv TTLs. */
  now?: () => number;
  /** Hosts `"integration"` in permissions.network allows (the module's integrations). */
  integrationHosts?: string[];
  /**
   * Hosts `"widgets"` in permissions.network allows, besides those of the options passed to
   * `widget()` (as in Colony: URLs in this module's widget options on boards).
   */
  widgetHosts?: string[];
  /** Results for sdk.checks by URL. Default: up in 12 ms (web: HTTP 200, connected in 1 ms). */
  checks?: (url: string) => Partial<Omit<CheckResult, 'key' | 'url' | 'intervalSec'>>;
  /** Answers sdk.attention.list (permissions.attention). Default: nothing is wrong. */
  attention?: () => Partial<AttentionList>;
  /** How many notification channels a person has, by user id (`sdk.notify` with `userId`); default 1. */
  userChannels?: Record<string, number>;
  /** Agents for sdk.agents.list (permissions.agentCollectors). */
  agents?: AgentInfo[];
  /**
   * Answers ctx.agents.act in action handlers (after the same checks as the core). Throw to
   * act as an agent that refused or failed. Default: `{}`.
   */
  agentAct?: (agentId: string, collector: string, action: string, params: Json) => unknown;
}

export interface FakeSchedule {
  id: string;
  kind: 'every' | 'cron';
  spec: string | number;
  name?: string;
  fn: () => unknown;
}

const denied = (what: string) => new RpcError(`Permission denied: ${what}`, 'ERR_PERMISSION');
const invalid = (msg: string) => new RpcError(msg, 'ERR_INVALID');

export function createFakeCore(def: ModuleDefinition, opts: FakeCoreOptions = {}) {
  const manifest = opts.manifest ?? {};
  const perms = manifest.permissions ?? {};
  const now = opts.now ?? Date.now;
  const id = manifest.id ?? 'test-module';
  const version = manifest.version ?? '0.0.0';
  let settings: Record<string, Json> = structuredClone(opts.settings ?? {});
  const settingsListeners: ((s: Record<string, Json>) => void)[] = [];
  const subscriptions: { pattern: string; fn: (e: ColonyEvent) => unknown }[] = [];
  let seq = 0;

  /** Hosts of settings under test right now (integrationTest). */
  const testingHosts: string[] = [];
  const optionHosts: string[] = [...(opts.widgetHosts ?? [])];
  const state = {
    kv: new Map<string, { value: Json; expires: number | null }>(),
    secrets: new Map<string, string>(),
    logs: [] as { level: string; msg: string; data?: Record<string, unknown> }[],
    statuses: [] as (Status & { subject: string })[],
    published: [] as ColonyEvent[],
    metrics: [] as (MetricSample & { time: string })[],
    notifications: [] as Notification[],
    jobs: [] as { type: string; data: Json; delaySec?: number; id: string }[],
    httpCalls: [] as FakeHttpRequest[],
    checks: new Map<string, CheckResult>(),
    schedules: new Map<string, FakeSchedule>(),
    /** Every ctx.agents.act the core let through. */
    agentActs: [] as { agentId: string; collector: string; action: string; params: Json }[],
    /** The last sdk.agents.setTargets per collector. */
    agentTargets: new Map<string, Record<string, AgentTarget[]>>(),
    /** The addresses of sdk.inbox, with their tokens. */
    inboxes: new Map<string, InboxAddress & { token: string }>(),
  };
  const collectorsAllowed = perms.agentCollectors ?? [];

  const log = (level: string) => (msg: string, data?: Record<string, unknown>) =>
    void state.logs.push({ level, msg, ...(data ? { data } : {}) });

  const runCheck = (
    key: string,
    check: { intervalSec?: number; dnsServer?: string },
    url: string,
    kind: CheckTarget['kind'],
  ) => {
    const r: CheckResult = {
      key,
      url,
      intervalSec: Math.min(3600, Math.max(30, check.intervalSec ?? 60)),
      dnsServer: check.dnsServer ?? null,
      state: 'up',
      httpStatus: kind === 'http' ? 200 : null,
      responseMs: 12,
      connectMs: kind === 'http' ? 1 : kind === 'tcp' ? 12 : null,
      reason: null,
      checkedAt: new Date(now()).toISOString(),
      ...opts.checks?.(url),
    };
    state.checks.set(key, r);
    return structuredClone(r);
  };

  const allowedHosts = () =>
    (perms.network ?? []).flatMap((h) =>
      h === 'integration'
        ? [...(opts.integrationHosts ?? []), ...testingHosts]
        : h === 'widgets'
          ? optionHosts
          : [h],
    );
  const checkHost = (url: string) => {
    const allow = allowedHosts();
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) throw invalid('Only http and https URLs are allowed.');
    if (!hostAllowed(u, allow)) throw denied(`network: ${u.host} is not in permissions.network`);
  };

  const sdk: Sdk = {
    module: { id, version },
    mock: opts.mock ?? false,
    log: { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') },
    settings: {
      get: async <T>() => structuredClone(settings) as T,
      onChange: (fn) => void settingsListeners.push(fn),
    },
    kv: {
      async get<T>(key: string) {
        const e = state.kv.get(key);
        if (!e || (e.expires !== null && e.expires <= now())) return undefined;
        return structuredClone(e.value) as T;
      },
      async set(key, value, o) {
        if (JSON.stringify(value).length > 256 * 1024)
          throw new RpcError('kv values are limited to 256 KB.', 'ERR_TOO_LARGE');
        state.kv.set(key, {
          value: structuredClone(value),
          expires: o?.ttlSec ? now() + o.ttlSec * 1000 : null,
        });
      },
      async delete(key) {
        state.kv.delete(key);
      },
      async list(prefix = '') {
        return [...state.kv.entries()]
          .filter(([k, e]) => k.startsWith(prefix) && (e.expires === null || e.expires > now()))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, e]) => ({ key, value: structuredClone(e.value) }));
      },
    },
    db: {
      async query<R>(sql: string, params?: unknown[]) {
        if (!opts.db)
          throw new RpcError(
            'sdk.db is not available in the fake core; pass options.db.',
            'ERR_NOT_IMPLEMENTED',
          );
        const r = await opts.db(sql, params ?? []);
        return { rows: r.rows as R[], rowCount: r.rowCount ?? r.rows.length };
      },
    },
    secrets: {
      async get(name) {
        if (!perms.secrets) throw denied('secrets');
        return state.secrets.get(name);
      },
      async set(name, value) {
        if (!perms.secrets) throw denied('secrets');
        state.secrets.set(name, value);
      },
      async delete(name) {
        if (!perms.secrets) throw denied('secrets');
        state.secrets.delete(name);
      },
    },
    http: {
      async fetch(url, req) {
        checkHost(url);
        const call: FakeHttpRequest = { url, ...req };
        state.httpCalls.push(call);
        const r = opts.http ? await opts.http(call) : { status: 404, body: '' };
        const status = r.status ?? 200;
        const body = r.body ?? '';
        return {
          status,
          ok: status >= 200 && status < 300,
          headers: r.headers ?? {},
          body,
          json: <T>() => JSON.parse(body) as T,
        };
      },
      async stream(url, { signal, idleTimeoutMs: _idle, ...req }, onText) {
        checkHost(url);
        const aborted = () => new RpcError('The request was aborted.', 'ERR_ABORTED');
        if (signal?.aborted) throw aborted();
        const call: FakeHttpRequest = { url, ...req };
        state.httpCalls.push(call);
        const stop = new Promise<never>((_, reject) =>
          signal?.addEventListener('abort', () => reject(aborted()), { once: true }),
        );
        stop.catch(() => {});
        const run = async (): Promise<HttpResponse> => {
          const r: FakeHttpResponse = opts.http ? await opts.http(call) : { status: 404, body: '' };
          const status = r.status ?? 200;
          const ok = status >= 200 && status < 300;
          if (ok) {
            for await (const text of r.chunks ?? [r.body ?? '']) {
              if (signal?.aborted) break;
              if (text) onText(text);
            }
          }
          const body = ok ? '' : (r.body ?? '');
          return {
            status,
            ok,
            headers: r.headers ?? {},
            body,
            json: <T>() => JSON.parse(body) as T,
          };
        };
        return Promise.race([run(), stop]);
      },
    },
    tls: {
      async connect(to, on) {
        const problem = tlsProblem(to.host, to.port, allowedHosts());
        if (problem) throw denied(`network: ${problem}`);
        if (!opts.tls) throw new RpcError(`${to.host} refused the connection.`, 'ERR_TLS');
        let open = true;
        const early: (() => void)[] = [];
        let ready = false;
        // Nothing arrives before connect() has resolved, as in Colony's own order.
        const later = (fn: () => void) => (ready ? fn() : void early.push(fn));
        const bytes = (d: Uint8Array | string) =>
          typeof d === 'string' ? new TextEncoder().encode(d) : d;
        const peer = await opts.tls(structuredClone(to), {
          send: (d) => later(() => open && on.data(bytes(d))),
          end: (err) =>
            later(() => {
              if (!open) return;
              open = false;
              on.close(err ?? null);
            }),
        });
        setTimeout(() => {
          ready = true;
          for (const fn of early) fn();
        }, 0);
        return {
          write: (d) => void (open && peer.data?.(bytes(d))),
          close() {
            if (!open) return;
            open = false;
            peer.close?.();
          },
        };
      },
    },
    schedule: {
      every(interval, fn, o) {
        const sid = `s${++seq}`;
        state.schedules.set(sid, {
          id: sid,
          kind: 'every',
          spec: interval,
          ...(o?.name ? { name: o.name } : {}),
          fn,
        });
        return { cancel: () => void state.schedules.delete(sid) };
      },
      cron(expr, fn, o) {
        const sid = `s${++seq}`;
        state.schedules.set(sid, {
          id: sid,
          kind: 'cron',
          spec: expr,
          ...(o?.name ? { name: o.name } : {}),
          fn,
        });
        return { cancel: () => void state.schedules.delete(sid) };
      },
    },
    get format() {
      return createFormat({ ...DEFAULT_FORMAT_PREFS, ...opts.prefs }, now);
    },
    status: {
      async set(s) {
        const subject = s.subject ?? `module:${id}`;
        if (subject.startsWith('module:') && subject !== `module:${id}`)
          throw denied(`status for ${subject}`);
        state.statuses.push({ ...s, subject });
      },
    },
    events: {
      async publish(type, payload, o) {
        if (!(manifest.events ?? []).some((e) => e.type === type)) {
          throw invalid(`Event type "${type}" is not declared in ${id}'s manifest.events.`);
        }
        if (isCoreEvent(type)) {
          throw invalid(`Event type "${type}" belongs to the core; modules can't publish it.`);
        }
        state.published.push({
          id: `evt-${++seq}`,
          type,
          source: `module:${id}`,
          ...(o?.subject ? { subject: o.subject } : {}),
          time: new Date(now()).toISOString(),
          payload: payload ?? null,
        });
      },
      subscribe(pattern, fn) {
        subscriptions.push({ pattern, fn });
      },
    },
    devices: {
      async list(filter) {
        if (!perms.devices) throw denied('devices: read');
        return (opts.devices ?? []).filter(
          (d) =>
            (!filter?.tag || d.tags.includes(filter.tag)) &&
            (!filter?.typeId || d.typeId === filter.typeId),
        );
      },
      async get(deviceId) {
        if (!perms.devices) throw denied('devices: read');
        return (opts.devices ?? []).find((d) => d.id === deviceId);
      },
    },
    metrics: {
      async write(samples) {
        for (const s of samples) {
          if (!/^[a-z0-9][a-z0-9_.-]{0,99}$/i.test(s.key)) throw invalid(`invalid key "${s.key}"`);
          if (!Number.isFinite(s.value)) throw invalid('value must be a finite number');
          state.metrics.push({ ...s, time: new Date(s.time ?? now()).toISOString() });
        }
      },
      async query(q: MetricQuery) {
        const from = new Date(q.from).getTime();
        const to = q.to ? new Date(q.to).getTime() : now();
        return state.metrics
          .filter((m) => m.key === q.key && (q.deviceId === undefined || m.deviceId === q.deviceId))
          .filter((m) => Object.entries(q.tags ?? {}).every(([k, v]) => m.tags?.[k] === v))
          .filter((m) => {
            const t = new Date(m.time).getTime();
            return t >= from && t < to;
          })
          .map((m) => ({ time: m.time, value: m.value }));
      },
    },
    checks: {
      async http(key, check) {
        if (!perms.checks) throw denied('checks');
        if (!/^https?:\/\//i.test(check.url)) throw invalid('Only http(s) URLs can be checked.');
        // `http` has no dnsServer, like in the core.
        return runCheck(
          key,
          check.intervalSec === undefined ? {} : { intervalSec: check.intervalSec },
          check.url,
          'http',
        );
      },
      async watch(key, check) {
        if (!perms.checks) throw denied('checks');
        const target = parseCheckUrl(check.url);
        if ('error' in target) throw invalid(target.error);
        const server = check.dnsServer === undefined ? null : parseDnsServers(check.dnsServer);
        if (check.dnsServer !== undefined && !server)
          throw invalid('dnsServer must be IP addresses, optionally with a port.');
        const { dnsServer: _typed, ...rest } = check;
        return runCheck(
          key,
          { ...rest, ...(server ? { dnsServer: server.text } : {}) },
          target.url,
          target.kind,
        );
      },
      async run(key) {
        if (!perms.checks) throw denied('checks');
        const r = state.checks.get(key);
        if (!r) return undefined;
        const target = parseCheckUrl(r.url);
        const { intervalSec, dnsServer } = r;
        return runCheck(
          key,
          { intervalSec, ...(dnsServer ? { dnsServer } : {}) },
          r.url,
          'error' in target ? 'http' : target.kind,
        );
      },
      async get(key) {
        if (!perms.checks) throw denied('checks');
        const r = state.checks.get(key);
        return r ? structuredClone(r) : undefined;
      },
      async list() {
        if (!perms.checks) throw denied('checks');
        return [...state.checks.values()].map((r) => structuredClone(r));
      },
      async remove(key) {
        if (!perms.checks) throw denied('checks');
        state.checks.delete(key);
      },
    },
    jobs: {
      async enqueue(type, data, o) {
        if (!(manifest.jobs ?? []).some((j) => j.id === type))
          throw invalid(`Job "${type}" is not declared in manifest.jobs.`);
        const jobId = `job-${++seq}`;
        state.jobs.push({
          type,
          data: data ?? null,
          ...(o?.delaySec ? { delaySec: o.delaySec } : {}),
          id: jobId,
        });
        return jobId;
      },
    },
    async notify(n) {
      if (n.link !== undefined && !/^\/(?![/\\])/.test(n.link))
        throw invalid('link: Use a path in Colony, like /m/my-module.');
      state.notifications.push(n);
      return { channels: n.userId ? (opts.userChannels?.[n.userId] ?? 1) : 1 };
    },
    attention: {
      async list() {
        if (!perms.attention) throw denied('attention');
        return { items: [], more: 0, unchecked: [], watching: 0, ...opts.attention?.() };
      },
    },
    inbox: {
      async create(name) {
        if (!perms.inbox) throw denied('inbox');
        if (!name.trim() || name.length > 100) throw invalid('Give the address a name.');
        const boxId = (++seq).toString(16).padStart(12, '0');
        const box = {
          id: boxId,
          name: name.trim(),
          path: `/api/v1/inbox/${boxId}`,
          createdAt: new Date(now()).toISOString(),
          lastReceivedAt: null,
          token: `token-${boxId}`,
        };
        state.inboxes.set(boxId, box);
        return { ...box };
      },
      async list() {
        if (!perms.inbox) throw denied('inbox');
        return [...state.inboxes.values()].map(({ token: _, ...box }) => ({ ...box }));
      },
      async remove(boxId) {
        if (!perms.inbox) throw denied('inbox');
        state.inboxes.delete(boxId);
      },
    },
    services: {
      async call<T>(ref: string, method: string, args?: Json) {
        const name = ref.split('@')[0];
        if (!(manifest.consumes ?? []).some((c) => c.split('@')[0] === name)) {
          throw denied(`"${name}" is not in manifest.consumes`);
        }
        if (!opts.services)
          throw new RpcError(`No installed module provides "${ref}".`, 'ERR_NO_PROVIDER');
        return (await opts.services(ref, method, args ?? null)) as T;
      },
    },
    agents: {
      async list() {
        if (!collectorsAllowed.length) throw denied('agents (permissions.agentCollectors)');
        return (opts.agents ?? []).map((a) => ({
          ...structuredClone(a),
          collectors: a.collectors.filter((c) => collectorsAllowed.includes(c)),
        }));
      },
      async setTargets(collector, targets) {
        if (!collectorsAllowed.includes(collector))
          throw denied(`collector "${collector}" is not in permissions.agentCollectors`);
        const problem = targetsProblem(collector, targets);
        if (problem) throw invalid(problem);
        state.agentTargets.set(collector, structuredClone(targets));
      },
    },
  };

  /** ctx.agents for one action run: refused once the handler has finished, like the core. */
  const agentsFor = (personal: boolean): { api: ActionContext['agents']; done(): void } => {
    let open = true;
    return {
      done: () => void (open = false),
      api: {
        async act(agentId, collector, action, params) {
          if (!open || personal) throw denied('agents.act outside a running action');
          if (!perms.actions) throw denied('actions');
          if (!collectorsAllowed.includes(collector))
            throw denied(`collector "${collector}" is not in permissions.agentCollectors`);
          const agent = (opts.agents ?? []).find((a) => a.id === agentId);
          if (!agent) throw new RpcError(`There's no agent ${agentId}.`, 'ERR_NOT_FOUND');
          if (!agent.online) throw new RpcError('The agent is offline.', 'ERR_UNAVAILABLE');
          if (!agent.allowActions)
            throw new RpcError(
              `${agent.name} doesn't allow actions (it was installed without --allow-actions).`,
              'ERR_PERMISSION',
            );
          state.agentActs.push({ agentId, collector, action, params: params ?? null });
          return ((await opts.agentAct?.(agentId, collector, action, params ?? null)) ??
            {}) as Json;
        },
      },
    };
  };

  let user: Actor = { type: 'user', id: 'test-user', role: 'admin', name: 'test-user' };
  const ctx = (actor?: Actor): HandlerContext => ({
    sdk,
    ...(actor ? { actor } : {}),
  });
  const need = <T>(fn: T | undefined, what: string): T => {
    if (!fn) throw new RpcError(`This module has no ${what}.`, 'ERR_NOT_IMPLEMENTED');
    return fn;
  };
  const matches = (pattern: string, type: string) =>
    pattern === '*' ||
    (pattern.endsWith('.*') ? type.startsWith(pattern.slice(0, -1)) : pattern === type);

  return {
    sdk,
    ...state,
    /** Runs onInstall (unless `installed`) and onEnable, like a fresh install. */
    async start(o: { installed?: boolean } = {}) {
      if (!o.installed) await def.onInstall?.(sdk);
      await def.onEnable?.(sdk);
    },
    async stop() {
      await def.onDisable?.(sdk);
      state.schedules.clear();
    },
    hook: (name: 'onInstall' | 'onEnable' | 'onDisable' | 'onUninstall') => def[name]?.(sdk),
    upgrade: (from: string, to: string) => def.onUpgrade?.(sdk, { from, to }),
    /**
     * Run a data provider; pass `integration` to test a bound widget (a list for one that
     * combines them: manifest widgets[].combinesIntegrations), and `params` for what the
     * element passes to `context.load`.
     */
    widget(
      provider: string,
      options: Record<string, Json> = {},
      integration?: WidgetIntegration | WidgetIntegration[],
      params: Record<string, string> = {},
    ) {
      optionHosts.push(...widgetHosts(options));
      const mockFn = sdk.mock ? def.mock?.widgets?.[provider] : undefined;
      if (mockFn) return Promise.resolve(mockFn(options));
      const fn = need(def.widgets?.[provider], `widget data provider "${provider}"`);
      return Promise.resolve(
        fn(options, {
          ...ctx(user),
          widgetId: 'test-widget',
          params,
          ...(Array.isArray(integration)
            ? { integrations: integration }
            : integration
              ? { integration, integrationId: integration.id }
              : {}),
        }),
      );
    },
    /**
     * Ask where a widget's live video comes from (manifest widgets[].video.provider), as
     * someone who starts watching; `signedOut` as a visitor of a public board. Rejects an
     * address the core would refuse.
     */
    async video(
      provider: string,
      options: Record<string, Json> = {},
      integration?: WidgetIntegration,
      { signedOut = false } = {},
    ): Promise<VideoSource> {
      const fn = need(def.videos?.[provider], `video provider "${provider}"`);
      const source = await fn(options, {
        ...ctx(signedOut ? undefined : user),
        widgetId: 'test-widget',
        params: {},
        ...(integration ? { integration, integrationId: integration.id } : {}),
      });
      const hosts = perms.network ?? [];
      const problem = videoProblem(
        source?.url,
        hosts.filter((h) => h !== 'integration' && h !== 'widgets'),
        hosts.includes('integration') ? (opts.integrationHosts ?? []) : [],
      );
      if (problem) throw denied(`network: ${problem}`);
      return source;
    },
    /**
     * Run a device section's data provider (manifest deviceSections[].provider); `params` is
     * what the element passes to `context.load`.
     */
    deviceSection(
      provider: string,
      device: Partial<DeviceSectionTarget> & { id: number } = { id: 1 },
      params: Record<string, string> = {},
    ) {
      const fn = need(def.deviceSections?.[provider], `device section provider "${provider}"`);
      return Promise.resolve(
        fn({ typeId: null, agentId: null, ...device }, { ...ctx(user), params }),
      );
    },
    /** Run a Devices list column provider (manifest deviceColumns[].provider). */
    deviceColumns(
      provider: string,
      devices: (Partial<DeviceSectionTarget> & { id: number })[] = [{ id: 1 }],
    ): Promise<DeviceColumnCells> {
      const fn = need(def.deviceColumns?.[provider], `device column provider "${provider}"`);
      return Promise.resolve(
        fn(
          devices.map((d) => ({ typeId: null, agentId: null, ...d })),
          ctx(user),
        ),
      );
    },
    /** Run a page's data provider (manifest pages[].data.provider), as for deviceSection. */
    page(provider: string, params: Record<string, string> = {}) {
      const fn = need(def.pages?.[provider], `page data provider "${provider}"`);
      return Promise.resolve(fn({ ...ctx(user), params }));
    },
    /** Whose widget, page, search and action calls the next ones are (default: an admin). */
    as(actor: Partial<Actor>) {
      user = { type: 'user', id: 'test-user', role: 'admin', name: 'test-user', ...actor };
    },
    /**
     * Run an action as a confirmed user would (ctx.agents works while it runs); `integration`
     * is what an `integration:<id>` target stands for.
     */
    action(
      actionId: string,
      target: string | null = null,
      params: Record<string, Json> = {},
      integration?: WidgetIntegration,
    ) {
      const fn = need(def.actions?.[actionId], `action "${actionId}"`);
      const decl = manifest.actions?.find((a) => a.id === actionId);
      const personal = decl?.access === 'user' && decl.target === 'none';
      if (user.role === 'viewer' && !personal)
        return Promise.reject(denied("viewers can't run this action"));
      const agents = agentsFor(personal);
      return Promise.resolve()
        .then(() =>
          fn(target, params, {
            ...ctx(user),
            ...(integration ? { integration } : {}),
            agents: agents.api,
          }),
        )
        .finally(agents.done);
    },
    search: (query: string) => Promise.resolve(def.search ? def.search(query, ctx(user)) : []),
    /** What the module says needs attention, given its integrations. */
    attention: (integrations: WidgetIntegration[] = []): Promise<AttentionItem[]> =>
      Promise.resolve(def.attention ? def.attention({ ...ctx(), integrations }) : []),
    /**
     * Send something to one of the module's `sdk.inbox` addresses, as a machine with its token;
     * resolves with what the sender gets.
     */
    async receive(boxId: string, body: Json, path = '') {
      const box = state.inboxes.get(boxId);
      if (!box) throw denied('no such inbox address');
      const fn = need(def.receive, 'receive handler');
      box.lastReceivedAt = new Date(now()).toISOString();
      const contentType = typeof body === 'string' ? 'text/plain' : 'application/json';
      const message = { address: { id: box.id, name: box.name }, path, contentType, body };
      return (await fn(structuredClone(message), ctx())) ?? {};
    },
    /** Run a settings lookup (the name an options field gives in `x-colony-lookup`). */
    lookup(name: string, query: string) {
      const fn = need(def.lookups?.[name], `settings lookup "${name}"`);
      return Promise.resolve(fn(query, ctx(user)));
    },
    job(jobId: string, data: Json = null) {
      const fn = need(def.jobs?.[jobId], `job handler "${jobId}"`);
      const progress: { fraction: number; message?: string }[] = [];
      return Promise.resolve(
        fn(data, {
          ...ctx(),
          jobId: 'test-job',
          progress: async (fraction, message) =>
            void progress.push({ fraction, ...(message ? { message } : {}) }),
        }),
      ).then((result) => ({ result, progress }));
    },
    /** Call one of the module's services, given its integrations. */
    service(
      name: string,
      method: string,
      args: Json = null,
      integrations: WidgetIntegration[] = [],
    ) {
      const fn = need(def.services?.[name]?.[method], `service method ${name}.${method}`);
      return Promise.resolve(fn(args, { ...ctx(), integrations }));
    },
    integrationTest(
      type: string,
      config: Record<string, Json>,
      secrets: Record<string, string> = {},
    ) {
      // Like the core: the hosts in the settings being tested are allowed during the test.
      const t = need(def.integrations?.[type], `integration type "${type}"`);
      const schema = manifest.integrationTypes?.find((x) => x.id === type)?.configSchema;
      const hosts = integrationHosts(config, schema);
      testingHosts.push(...hosts);
      return Promise.resolve(t.test(config, secrets, ctx())).finally(() => {
        for (const h of hosts) testingHosts.splice(testingHosts.indexOf(h), 1);
      });
    },
    /** Change settings as the admin would; onChange listeners run. */
    setSettings(next: Record<string, Json>) {
      settings = structuredClone(next);
      for (const fn of settingsListeners) fn(structuredClone(settings));
    },
    /** Deliver an event to the module's subscriptions (default source: core). */
    async emit(event: Partial<ColonyEvent> & { type: string }) {
      const full: ColonyEvent = {
        id: `evt-${++seq}`,
        source: 'core',
        time: new Date(now()).toISOString(),
        payload: null,
        ...event,
      };
      // Like the core: a module never receives the events it published itself, nor readings of
      // collectors it may not read.
      if (full.source === `module:${id}`) return;
      if (full.type === 'agent.sample') {
        const c = (full.payload as { collector?: unknown } | null)?.collector;
        if (typeof c !== 'string' || !collectorsAllowed.includes(c)) return;
      }
      for (const s of subscriptions) if (matches(s.pattern, full.type)) await s.fn(full);
    },
    /** Run every registered schedule once (or the ones with this name). */
    async runSchedules(name?: string) {
      for (const s of [...state.schedules.values()]) if (!name || s.name === name) await s.fn();
    },
  };
}

export type FakeCore = ReturnType<typeof createFakeCore>;
