import type { FormatPrefs } from './format.ts';
/**
 * The module contract, colonyApi 1. A module's backend.js default-exports defineModule({...}).
 * Everything here is stable within colonyApi 1: we only add, never change or remove.
 */

export type StatusState = 'up' | 'degraded' | 'down' | 'unknown';
export interface Status {
  state: StatusState;
  reason?: string;
}

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export interface Logger {
  debug(msg: string, data?: Record<string, unknown>): void;
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
  error(msg: string, data?: Record<string, unknown>): void;
}

export interface HttpRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  headers?: Record<string, string>;
  /** String body. Use JSON.stringify for JSON (and set content-type). */
  body?: string;
  /** Default 10 000, max 60 000. */
  timeoutMs?: number;
  /**
   * PEM certificates to trust for this request, besides the usual public CAs: a homelab
   * service's own CA (Caddy's `tls internal` root, an internal CA) or its self-signed
   * certificate. The certificate is always verified, name included; nothing turns that off.
   */
  caCert?: string;
  /**
   * `'base64'`: the answer's body as base64 instead of text, for pictures and other files that
   * aren't text (API revision 9).
   */
  encoding?: 'base64';
}

/** A request whose answer is read while it arrives (`sdk.http.stream`). */
export interface HttpStreamRequest extends Omit<HttpRequest, 'timeoutMs' | 'encoding'> {
  /**
   * The longest silence to accept, before the answer starts and between two pieces of it.
   * Default 60 000, max 300 000. A stream lasts at most 30 minutes.
   */
  idleTimeoutMs?: number;
  /** Abort it to stop the request; the call then rejects with `ERR_ABORTED`. */
  signal?: AbortSignal;
}

export interface HttpResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  /** Response body as text (or base64, see `encoding`), capped at 5 MB. */
  body: string;
  json<T = unknown>(): T;
}

export interface ScheduleHandle {
  cancel(): void;
}

/** Formatting that follows the user's settings (time zone, 12/24h, units). */
export interface Format {
  /** The settings behind it (time zone, 12/24h, units), for widgets that format themselves. */
  readonly prefs?: FormatPrefs;
  dateTime(t: Date | number | string): string;
  date(t: Date | number | string): string;
  time(t: Date | number | string): string;
  /** "3 min ago", "in 2 h". */
  relative(t: Date | number | string): string;
  /** Byte sizes in the user's unit system (IEC or SI). */
  bytes(n: number, decimals?: number): string;
  /** Takes Celsius; renders in the user's unit. */
  temperature(celsius: number): string;
  number(n: number, opts?: Intl.NumberFormatOptions): string;
  percent(fraction: number, decimals?: number): string;
  /** 90061000 → "1d 1h 1m". */
  duration(ms: number): string;
}

export interface MetricSample {
  key: string;
  value: number;
  time?: Date | string;
  deviceId?: number;
  tags?: Record<string, string>;
}

export interface MetricQuery {
  key: string;
  deviceId?: number;
  from: Date | string;
  to?: Date | string;
  /** Picks raw, 5m or 1h data automatically when omitted. */
  resolution?: 'raw' | '5m' | '1h';
  agg?: 'avg' | 'min' | 'max' | 'last';
  /** Writer module id. Defaults to the calling module; '*' for any module. */
  module?: string;
  /** Only samples whose tags include all of these. */
  tags?: Record<string, string>;
}

export interface Device {
  id: number;
  name: string;
  address: string | null;
  icon: string | null;
  tags: string[];
  parentId: number | null;
  typeId: string | null;
  fields: Record<string, Json>;
}

export interface Notification {
  title: string;
  body?: string;
  severity?: 'info' | 'warning' | 'critical';
  /** Status subject this is about (e.g. `device:12`); used for dedup and maintenance windows. */
  subject?: string;
  dedupKey?: string;
  /**
   * For this person only (`ctx.actor.id`): it goes to the channels an admin set for their
   * reminders, whatever the channel's minimum severity, also during maintenance, and its text
   * isn't written to the activity log. Give each occurrence of a reminder its own `dedupKey`.
   * API revision 11.
   */
  userId?: string;
  /**
   * A path in Colony to open from the notification, like `/m/my-module`. Left out when Colony
   * doesn't know its own address. API revision 11.
   */
  link?: string;
}

/** What `sdk.notify` did (API revision 11; nothing before that). */
export interface NotifyReceipt {
  /** Channels it goes to. 0 for a `userId`: nobody set up a channel for that person yet. */
  channels: number;
}

/** What a module's backend can do. Each call is checked against the manifest's permissions. */
/** The latest result of a check (`sdk.checks`). */
export interface CheckResult {
  key: string;
  url: string;
  intervalSec: number;
  /** The DNS servers it asks instead of Colony's own, normalized; absent or null: Colony's own. */
  dnsServer?: string | null;
  /**
   * `unknown` until the first check has run, and with a `reason` when Colony itself can't do
   * this kind of check (it isn't allowed to send pings, say).
   */
  state: 'up' | 'down' | 'unknown';
  /** Web checks only. */
  httpStatus: number | null;
  /** Time to the response headers, the ping's reply, the connection or the DNS answer. */
  responseMs: number | null;
  /** TCP connect time to the host and port; null for ping and DNS checks. */
  connectMs: number | null;
  reason: string | null;
  checkedAt: string | null;
}

/** An agent, as modules with `permissions.agentCollectors` see it (sdk.agents.list). */
export interface AgentInfo {
  id: string;
  /** The name shown in Colony (the hostname unless someone renamed it). */
  name: string;
  hostname: string | null;
  /** `linux`, `windows`, `freebsd`. */
  os: string | null;
  online: boolean;
  lastSeenAt: string | null;
  /** The host allows actions (installed with --allow-actions). */
  allowActions: boolean;
  /** The device this agent belongs to. */
  deviceId: number | null;
  /** Collectors compiled into this agent (only the ones this module may read). */
  collectors: string[];
  /**
   * For the collectors that read things you choose (`sdk.agents.setTargets`): `ready`,
   * `refused` (the host doesn't allow it) or `outdated` (the agent has to be updated first).
   */
  targets?: Record<string, 'ready' | 'refused' | 'outdated'>;
}

/** A UPS for the `ups` collector to read (`sdk.agents.setTargets`). */
export interface AgentTarget {
  /** Yours: lowercase letters, digits and `-`. The reading carries it as `target`. */
  id: string;
  /** The program that watches the UPS. */
  source: 'nut' | 'apcupsd';
  /** `host:port`, as the agent reaches it. Empty: on the agent's own host. */
  address?: string;
  /** The UPS's name on a NUT server. Empty: its only one. */
  unit?: string;
}

/** An agent collector's reading, the payload of an `agent.sample` event. */
export interface AgentSample<T = Json> {
  agentId: string;
  collector: string;
  /** When the agent took it (RFC 3339). */
  at: string;
  data?: T;
  /** Set instead of `data` when the collector failed. */
  error?: string;
}

/** Where `sdk.tls.connect` goes. */
export interface TlsTarget {
  host: string;
  port: number;
  /**
   * The name the certificate has to be for, when it isn't the host: devices are often named by
   * their serial number there.
   */
  serverName?: string;
  /** As for `sdk.http.fetch`: certificates to trust besides the usual ones. Always checked. */
  caCert?: string;
  /** For a device whose TLS 1.3 is broken. */
  maxVersion?: 'TLSv1.2';
  /** How long connecting may take (default 10 s, at most 60 s). */
  timeoutMs?: number;
}

export interface TlsHandlers {
  data(chunk: Uint8Array): void;
  /** The connection is over: null when either side ended it, else what went wrong. */
  close(error: Error | null): void;
}

export interface TlsConnection {
  /** At most 64 KB at a time. What can't be sent ends the connection. */
  write(data: Uint8Array | string): void;
  /** End it. `on.close` isn't called. */
  close(): void;
}

export interface Sdk {
  readonly module: { id: string; version: string };
  readonly mock: boolean;
  log: Logger;
  settings: {
    get<T = Record<string, Json>>(): Promise<T>;
    onChange(fn: (settings: Record<string, Json>) => void): void;
  };
  /** Small key-value storage scoped to this module. Values are JSON. */
  kv: {
    get<T = Json>(key: string): Promise<T | undefined>;
    set(key: string, value: Json, opts?: { ttlSec?: number }): Promise<void>;
    delete(key: string): Promise<void>;
    list(prefix?: string): Promise<{ key: string; value: Json }[]>;
  };
  /** SQL in this module's own schema (mod_<id>), created by its migrations. */
  db: {
    query<R = Record<string, unknown>>(
      sql: string,
      params?: unknown[],
    ): Promise<{ rows: R[]; rowCount: number }>;
  };
  /** Encrypted secrets scoped to this module. Needs `permissions.secrets`. */
  secrets: {
    get(name: string): Promise<string | undefined>;
    set(name: string, value: string): Promise<void>;
    delete(name: string): Promise<void>;
  };
  /** Outbound HTTP, limited to `permissions.network` hosts and rate-limited. */
  http: {
    fetch(url: string, init?: HttpRequest): Promise<HttpResponse>;
    /**
     * Read a long answer piece by piece (API revision 7): `onText` gets the text of a 2xx
     * answer as it arrives, cut anywhere, and the call resolves at its end with an empty
     * `body`. Any other status resolves like `fetch`, with the body and without `onText`.
     * Same hosts and limits as `fetch`; at most 4 at a time.
     */
    stream(
      url: string,
      init: HttpStreamRequest,
      onText: (text: string) => void,
    ): Promise<HttpResponse>;
  };
  tls: {
    /**
     * Open an encrypted connection to a device that doesn't speak HTTP, such as MQTT over TLS
     * (API revision 15). Same hosts as `http`; the certificate is always checked. Resolves once
     * connected; `on.data` gets what arrives, cut anywhere, and `on.close` is called once when it
     * ends. At most 16 at a time.
     */
    connect(to: TlsTarget, on: TlsHandlers): Promise<TlsConnection>;
  };
  schedule: {
    /** "30s", "5m", "1h" or milliseconds. Overlapping runs are skipped. */
    every(interval: string | number, fn: () => unknown, opts?: { name?: string }): ScheduleHandle;
    cron(expr: string, fn: () => unknown, opts?: { name?: string }): ScheduleHandle;
  };
  format: Format;
  /** Report status. `subject` defaults to this module (`module:<id>`). */
  status: { set(status: Status & { subject?: string }): Promise<void> };
  events: {
    /** Publish a type declared in manifest.events. */
    publish(type: string, payload?: Json, opts?: { subject?: string }): Promise<void>;
    /** Subscribe to event types ("container.stopped", "status.changed", "*"). */
    subscribe(type: string, fn: (event: ColonyEvent) => unknown): void;
  };
  devices: {
    list(filter?: { tag?: string; typeId?: string }): Promise<Device[]>;
    get(id: number): Promise<Device | undefined>;
  };
  metrics: {
    write(samples: MetricSample[]): Promise<void>;
    query(q: MetricQuery): Promise<{ time: string; value: number }[]>;
  };
  jobs: {
    /** Enqueue a job type declared in manifest.jobs. Returns the job id. */
    enqueue(type: string, data?: Json, opts?: { delaySec?: number }): Promise<string>;
  };
  /**
   * Send a notification to the admin's channels, or to one person's (`userId`). Resolves once
   * it is queued: retries are the core's, kept in memory. Rejects with `ERR_RATE_LIMIT` above
   * 20 a minute.
   */
  notify(n: Notification): Promise<NotifyReceipt>;
  /**
   * Checks the core runs (permission `checks`), timings included. Call `http` or `watch`
   * again with the same key to keep using a check; checks not asked about for a day are
   * dropped.
   */
  checks: {
    /** A web address: up for any answer below 500. */
    http(key: string, check: { url: string; intervalSec?: number }): Promise<CheckResult>;
    /**
     * Any address `parseCheckUrl` reads: http(s), `ping://host`, `tcp://host:port` or
     * `dns://server/name?type=A` (API revision 3).
     *
     * `dnsServer` (API revision 20) is the DNS server to look names up at instead of the one
     * Colony itself uses, as `parseDnsServer` reads it. Since API revision 21 it may be several,
     * as `parseDnsServers` reads them: the next one is asked when one doesn't answer or can't
     * look a name up, but not when it answers that the name doesn't exist. Names without a dot (`localhost`, a
     * container's name) still go to Colony's own, and so does everything without it.
     */
    watch(
      key: string,
      check: { url: string; intervalSec?: number; dnsServer?: string },
    ): Promise<CheckResult>;
    /**
     * Do a check now instead of at its next turn, and wait for the result (API revision 22).
     * The interval starts again from here. undefined when there is no check with this key.
     */
    run(key: string): Promise<CheckResult | undefined>;
    get(key: string): Promise<CheckResult | undefined>;
    list(): Promise<CheckResult[]>;
    remove(key: string): Promise<void>;
  };
  /**
   * Everything that is wrong now, from the core and every module (permission `attention`, API
   * revision 13).
   */
  attention: { list(): Promise<AttentionList> };
  /**
   * Addresses other machines can send to, each with a token of its own (permission `inbox`, API
   * revision 16). What arrives goes to `ModuleDefinition.receive` and nowhere else.
   */
  inbox: {
    /** The token is returned only here: Colony keeps no copy. At most 50 addresses. */
    create(name: string): Promise<InboxAddress & { token: string }>;
    list(): Promise<InboxAddress[]>;
    /** Nothing can be sent there anymore. */
    remove(id: string): Promise<void>;
  };
  /** Call a service another module provides ("host-metrics@^1"). */
  services: { call<T = Json>(ref: string, method: string, args?: Json): Promise<T> };
  /**
   * Agents (permissions.agentCollectors). Readings arrive as `agent.sample` events (subscribe
   * to them); only collectors this module may read are delivered. To act on an agent, use
   * `ctx.agents.act` in an action handler.
   */
  agents: {
    list(): Promise<AgentInfo[]>;
    /**
     * Choose what each agent's collector reads, by agent id: this replaces what you set
     * before, and agents you leave out read nothing for you. Only for `ups`, at most 16 per
     * agent. Colony doesn't keep it over a restart: call it in `onEnable` too.
     */
    setTargets(collector: string, targets: Record<string, AgentTarget[]>): Promise<void>;
  };
}

/** An address of `sdk.inbox`. */
export interface InboxAddress {
  id: string;
  name: string;
  /**
   * Where to POST to, after Colony's own address: `/api/v1/inbox/<id>`, or anything below it. The
   * token goes in the header `X-Colony-Token`, or `Authorization: Bearer`.
   */
  path: string;
  createdAt: string;
  lastReceivedAt: string | null;
}

/** What someone sent to one of the module's addresses. */
export interface InboxMessage {
  address: Pick<InboxAddress, 'id' | 'name'>;
  /** What came after the address: `v1/logs`, say, or an empty string. */
  path: string;
  contentType: string;
  /** Parsed when it is JSON, else the text. At most 1 MB. */
  body: Json;
}

export interface ColonyEvent {
  id: string;
  type: string;
  source: string;
  subject?: string;
  time: string;
  payload: Json;
}

export interface Actor {
  type: 'user' | 'apiKey' | 'system';
  /** The user's id: stays the same when they're renamed, so keep someone's data under it. */
  id?: string;
  /** API revision 12. */
  role?: 'admin' | 'viewer';
  /** The user name (API revision 12). */
  name?: string;
}

export interface HandlerContext {
  sdk: Sdk;
  /** The signed-in user who triggered this, when there is one. */
  actor?: Actor;
}

/** What a page's or device section's data provider gets. */
export interface ViewContext extends HandlerContext {
  /**
   * What the element asked for with `context.load(params)`; empty for the element's regular
   * `data`. It comes from the browser: check it before using it.
   */
  params: Record<string, string>;
}

/** The device a device section's data provider is asked about. */
export interface DeviceSectionTarget {
  id: number;
  typeId: string | null;
  /** The agent on this device, if any (match it with agent data from the core). */
  agentId: string | null;
}

/** What the device page itself reads from a device section provider's answer. */
export interface DeviceSectionData {
  /** Nothing to show on this device (it has no Docker, say): the section is left out. */
  empty?: boolean;
}

/**
 * One cell of a module's column in the Devices list (manifest.deviceColumns). The core draws
 * it with design-system parts: the text, and a bar when `meter` is set.
 */
export interface DeviceCell {
  /** What the cell says: plain text, at most 60 characters. */
  text: string;
  /** Also draw a bar: `value` of `max` (default 100), amber from `warn`, red from `crit`. */
  meter?: { value: number; max?: number; warn?: number; crit?: number };
  /** Dimmed: the reading is old. */
  stale?: boolean;
  /** Shown on hover, at most 200 characters. */
  title?: string;
}

/** A device column provider's answer: by device id, then by column id. Leave out what's unknown. */
export type DeviceColumnCells = Record<number, Record<string, DeviceCell>>;

/** The integration a widget is bound to, as its data provider receives it. */
export interface WidgetIntegration {
  id: number;
  /** `<moduleId>.<typeId>`. */
  type: string;
  name: string;
  /** The non-secret settings. */
  config: Record<string, Json>;
  /** Secret settings; only for integrations of this module's own types (else empty). */
  secrets: Record<string, string>;
  /** Its health, from the core's connection checks. */
  status?: { state: 'up' | 'degraded' | 'down' | 'unknown'; reason: string | null };
}

export interface WidgetContext extends HandlerContext {
  widgetId: string;
  /**
   * What the element asked for with `context.load(params)` (API revision 7), as for pages;
   * then `actor` is the signed-in user. Empty for the widget's regular `data`, which everyone
   * who sees the board shares.
   */
  params: Record<string, string>;
  integrationId?: number;
  /** Set when the widget is bound to an integration (manifest widgets[].integrationTypes). */
  integration?: WidgetIntegration;
  /**
   * Widgets with `combinesIntegrations` and no integration chosen: every integration the
   * widget accepts, by name (at most 20; API revision 8).
   */
  integrations?: WidgetIntegration[];
}

/** Where a widget's live video comes from (`ModuleDefinition.videos`). */
export interface VideoSource {
  /**
   * `rtsps://host:port/path`: RTSP over TLS, with H.264 or H.265 video. The host has to be one
   * of `permissions.network`; for `"integration"` any port of an integration's host will do.
   * The browser never sees this address.
   */
  url: string;
  /** As for `sdk.http.fetch`: certificates to trust besides the usual ones. Always checked. */
  caCert?: string;
  /** As for `sdk.tls.connect`: the name the certificate has to be for (API revision 15). */
  serverName?: string;
  /** For a device whose TLS 1.3 is broken (API revision 15). */
  maxVersion?: 'TLSv1.2';
  /** For a camera that asks who is there (API revision 15). Not in `url`. */
  username?: string;
  password?: string;
}

/** What an action handler gets: what every handler gets, plus agent actions. */
export interface ActionContext extends HandlerContext {
  /**
   * The integration the action was run on (target `integration:<id>`), with its settings; the
   * secrets only for this module's own types (API revision 7).
   */
  integration?: WidgetIntegration;
  agents: {
    /**
     * Run a collector's action on an agent (e.g. `docker` `restart`). Only while this action
     * runs, so only after the user confirmed it; needs permissions.actions and the collector
     * in permissions.agentCollectors, and the host must allow actions. Resolves with the
     * agent's answer; rejects when the agent refuses or fails.
     */
    act(agentId: string, collector: string, action: string, params?: Json): Promise<Json>;
  };
}

export interface ActionResult {
  ok: boolean;
  message?: string;
  data?: Json;
}

export interface SearchResult {
  title: string;
  subtitle?: string;
  icon?: string;
  href?: string;
  /** Run this action when chosen (`<id>` of this module, or `<module>.<id>`). */
  actionId?: string;
  /** Parameters for `actionId` (validated against its paramsSchema when run). */
  params?: Record<string, Json>;
  /** Target for `actionId` (`device:<id>`, `container:…`). */
  target?: string;
}

/**
 * One answer of a settings lookup (`x-colony-lookup` on an options field): shown as `label`
 * with `detail` below it; choosing it merges `value` into the options being edited.
 */
export interface LookupResult {
  label: string;
  detail?: string;
  value: Record<string, Json>;
}

/** Something that needs a person now (`ModuleDefinition.attention`). */
export interface AttentionItem {
  /** Yours, and the same every time for the same problem: hiding it goes by this. */
  key: string;
  /** What is wrong, in one line that makes sense on its own: "nginx on nas-01 is stopped". */
  title: string;
  detail?: string;
  /** `critical`: it doesn't work. `warning`: it will, or it works only partly. */
  severity: 'warning' | 'critical';
  /** Since when (RFC 3339), if you know. */
  since?: string;
  /** Where to look into it: a path in Colony, or an http(s) address. */
  href?: string;
  /**
   * What it is about, as in `sdk.status` (`device:12`, `container:…`). Maintenance windows go by
   * it, and a status you reported for the same subject isn't listed a second time.
   */
  subject?: string;
  /** The metric it is about: a firing alert rule on it, for `subject`, isn't listed too. */
  metric?: string;
}

/** What `ModuleDefinition.attention` gets. */
export interface AttentionContext extends HandlerContext {
  /** The integrations of this module's own types, by name (at most 20). */
  integrations: WidgetIntegration[];
}

/** What a method of `ModuleDefinition.services` gets. */
export interface ServiceContext extends HandlerContext {
  /**
   * The integrations of this module's own types, by name (at most 20; API revision 17). Their
   * secrets are for reaching the service: never put them in an answer.
   */
  integrations: WidgetIntegration[];
}

/** One line of `sdk.attention.list`. Its `key` is unique over all modules. */
export interface AttentionEntry extends AttentionItem {
  /** Who says so: a module's name, or "Agents", "Integrations", "Alert rules", "Backups". */
  source: string;
}

export interface AttentionList {
  /** Worst first, then newest. */
  items: AttentionEntry[];
  /** How many more there are than `items` holds. */
  more: number;
  /** Modules that didn't answer: what is wrong there isn't known. */
  unchecked: string[];
  /** How many things Colony knows the state of, good or bad. */
  watching: number;
}

export interface JobContext extends HandlerContext {
  jobId: string;
  /** Report progress 0..1 with an optional message (shown in Admin → Jobs). */
  progress(fraction: number, message?: string): Promise<void>;
}

export interface ModuleDefinition {
  onInstall?(sdk: Sdk): unknown;
  onEnable?(sdk: Sdk): unknown;
  onDisable?(sdk: Sdk): unknown;
  onUpgrade?(sdk: Sdk, versions: { from: string; to: string }): unknown;
  onUninstall?(sdk: Sdk): unknown;
  /** Turn settings saved by an older version into this version's shape. */
  migrateSettings?(from: string, to: string, settings: Record<string, Json>): Record<string, Json>;
  /** Widget data providers, keyed by manifest widgets[].data.provider. */
  widgets?: Record<string, (options: Record<string, Json>, ctx: WidgetContext) => unknown>;
  /**
   * Live video, keyed by manifest widgets[].video.provider (API revision 14): asked each time
   * someone starts watching. The core opens the address, once for everyone who watches it, and
   * passes the video on. `ctx.actor` is absent for a visitor of a public board: throw to refuse
   * them. An error's message is shown to who wanted to watch.
   */
  videos?: Record<
    string,
    (options: Record<string, Json>, ctx: WidgetContext) => VideoSource | Promise<VideoSource>
  >;
  /**
   * Device section data providers, keyed by manifest deviceSections[].provider. Answer with
   * `empty: true` among the data (DeviceSectionData) when this device has nothing for the
   * section: its page then leaves the section out.
   */
  deviceSections?: Record<string, (device: DeviceSectionTarget, ctx: ViewContext) => unknown>;
  /**
   * Devices list cell providers, keyed by manifest deviceColumns[].provider: given the listed
   * devices, the cells of every column that names this provider.
   */
  deviceColumns?: Record<
    string,
    (
      devices: DeviceSectionTarget[],
      ctx: HandlerContext,
    ) => DeviceColumnCells | Promise<DeviceColumnCells>
  >;
  /** Page data providers, keyed by manifest pages[].data.provider. */
  pages?: Record<string, (ctx: ViewContext) => unknown>;
  /** Action handlers, keyed by manifest actions[].id. */
  actions?: Record<
    string,
    (target: string | null, params: Record<string, Json>, ctx: ActionContext) => unknown
  >;
  search?(query: string, ctx: HandlerContext): SearchResult[] | Promise<SearchResult[]>;
  /**
   * What needs a person now, for "Needs attention" (API revision 13). Asked about twice a
   * minute while someone looks, with 8 seconds to answer, so answer from what you already
   * know. Everyone who sees the board sees it: nothing of one user's. What you report with
   * `sdk.status` is listed without this; use it for what has no status, or for a better text.
   * An older Colony ignores it.
   */
  attention?(ctx: AttentionContext): AttentionItem[] | Promise<AttentionItem[]>;
  /**
   * Something arrived at one of the module's `sdk.inbox` addresses, with the right token (API
   * revision 16). What it returns is the answer: a string as plain text, anything else as JSON,
   * nothing as `{}`. The sender waits, for at most 10 seconds. Throw, and it gets a 502 without
   * the reason. The sender is only as trustworthy as whoever has the token: check what it sent.
   */
  receive?(message: InboxMessage, ctx: HandlerContext): unknown;
  /**
   * Settings lookups, keyed by the name an options field gives in `x-colony-lookup`: the
   * field becomes a search box (a place by name or postal code, say), and the chosen result
   * fills in that field and others (`x-colony-lookup-fills`).
   */
  lookups?: Record<
    string,
    (query: string, ctx: HandlerContext) => LookupResult[] | Promise<LookupResult[]>
  >;
  integrations?: Record<
    string,
    {
      /** "Test connection" in the UI. Use ctx.sdk.http.fetch to reach the service. */
      test(
        config: Record<string, Json>,
        secrets: Record<string, string>,
        ctx: HandlerContext,
      ): Status | Promise<Status>;
    }
  >;
  /** Job handlers, keyed by manifest jobs[].id. */
  jobs?: Record<string, (data: Json, ctx: JobContext) => unknown>;
  /** Services this module provides (manifest.provides), name → method → handler. */
  services?: Record<string, Record<string, (args: Json, ctx: ServiceContext) => unknown>>;
  /** Fixtures used instead of the real providers in mock mode. */
  mock?: { widgets?: Record<string, (options: Record<string, Json>) => unknown> };
}

/** Identity helper that gives module authors types. */
export function defineModule(def: ModuleDefinition): ModuleDefinition {
  return def;
}
