import type { HttpResponse, Json, Sdk } from '@colony/sdk';

/**
 * UniFi's official, read-only calls: the Network API (`integration/v1`), on the controller
 * itself or through Ubiquiti's cloud connector, and the Site Manager API (api.ui.com) for the
 * list of controllers. https://developer.ui.com documents both. Fields come and go between
 * versions: unknown ones are ignored and missing ones read as unknown.
 */

export const CLOUD = 'https://api.ui.com';

/** What an integration holds. */
export type Conn =
  { kind: 'console'; base: string; key: string; caCert?: string } | { kind: 'cloud'; key: string };

export type Problem = 'down' | 'attention' | 'waiting' | 'busy';

export interface Device {
  id: string;
  name: string;
  controller: string;
  site: string;
  model: string | null;
  ip: string | null;
  kind: 'gateway' | 'switch' | 'ap' | 'other';
  problem: Problem | null;
  /** The state in words: "online", "offline", "updating". */
  state: string;
  firmware: string | null;
  updatable: boolean;
  /** Only when the Network API answers; see fillStats. */
  stats: Stats | null;
}

export interface Stats {
  uptimeSec: number | null;
  cpuPct: number | null;
  memoryPct: number | null;
  /** The device's uplink, bits per second; for a gateway that's the internet connection. */
  downBps: number | null;
  upBps: number | null;
}

export interface Client {
  id: string;
  name: string;
  controller: string;
  site: string;
  type: 'wifi' | 'wired' | 'vpn' | 'other';
  guest: boolean;
  ip: string | null;
  connectedAt: string | null;
}

/** Connected clients by how they connect; null where UniFi didn't say. */
export interface ClientCounts {
  total: number | null;
  wifi: number | null;
  wired: number | null;
  vpn: number | null;
  guests: number | null;
}

export interface Site {
  controller: string;
  name: string;
  clients: ClientCounts;
}

export interface Controller {
  name: string;
  /** Why this controller isn't (fully) shown, or null. */
  warning: string | null;
  offline: boolean;
  sites: Site[];
  devices: Device[];
  clients: Client[];
  /** Where fillStats asks for a device: its id to its path. Not for the browser. */
  stats: Map<string, string>;
}

export class UnifiError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }
}

/** The Network API allows 200 per page; more clients than this are counted, not listed. */
const PAGE = 200;
const MAX_CLIENT_PAGES = 5;
const MAX_DEVICE_PAGES = 5;
/** The cloud allows 100 requests a minute per controller, and Colony 5 a second per module. */
export const MAX_SITES = 10;
export const MAX_CONNECTORS = 10;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
export const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
export const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function connOf(
  type: string,
  config: Record<string, Json>,
  secrets: Record<string, string>,
): Conn {
  const key = (secrets.apiKey ?? '').trim();
  if (!key) throw new UnifiError('Set an API key.');
  if (type.endsWith('cloud')) return { kind: 'cloud', key };
  let url: URL;
  try {
    url = new URL(typeof config.url === 'string' ? config.url.trim() : '');
  } catch {
    throw new UnifiError('Set the address of the UniFi controller.');
  }
  if (url.protocol !== 'https:') throw new UnifiError('The address has to start with https://.');
  if (/(^|\.)ui\.com$/i.test(url.hostname)) {
    throw new UnifiError(
      `${url.hostname} is Ubiquiti's cloud, not a controller. Add a UniFi Site Manager integration for it.`,
    );
  }
  const caCert = typeof config.caCert === 'string' ? config.caCert.trim() : '';
  // Only the host counts: people paste the page they have open (/network/default/dashboard).
  return { kind: 'console', base: url.origin, key, ...(caCert ? { caCert } : {}) };
}

// ── Requests ───────────────────────────────────────────────────────────────────────────────

/**
 * Colony allows a module 5 requests a second (bursts of 20) and 10 at a time, and refuses the
 * rest. Everything here waits its turn a little below that.
 */
const BURST = 12;
const PER_SECOND = 4;
const AT_ONCE = 6;
let tokens = BURST;
let filledAt = Date.now();
let running = 0;
const waiting: (() => void)[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

function next() {
  const now = Date.now();
  tokens = Math.min(BURST, tokens + (Math.max(0, now - filledAt) / 1000) * PER_SECOND);
  filledAt = now;
  while (waiting.length && running < AT_ONCE && tokens >= 1) {
    tokens--;
    running++;
    waiting.shift()!();
  }
  if (waiting.length && running < AT_ONCE && !timer) {
    timer = setTimeout(
      () => {
        timer = null;
        next();
      },
      Math.ceil(((1 - tokens) / PER_SECOND) * 1000),
    );
  }
}

async function paced<T>(run: () => Promise<T>): Promise<T> {
  await new Promise<void>((resolve) => {
    waiting.push(resolve);
    next();
  });
  try {
    return await run();
  } finally {
    running--;
    next();
  }
}

/** What went wrong with the connection, in words someone can act on. */
function explain(err: unknown, conn: Conn): Error {
  const e = err as Error & { code?: string };
  const message = err instanceof Error ? err.message : String(err);
  if (e.code === 'ERR_PERMISSION') return e;
  const who = conn.kind === 'cloud' ? "UniFi's cloud" : 'The controller';
  if (conn.kind === 'console') {
    if (/SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|CERT_UNTRUSTED/.test(message)) {
      return new UnifiError(
        conn.caCert
          ? "The controller's certificate isn't the one you gave, or isn't signed by it. Paste it again under Certificate to trust."
          : "Colony doesn't trust the controller's certificate. Edit the integration and paste the certificate under Certificate to trust.",
      );
    }
    if (/ALTNAME/.test(message)) {
      return new UnifiError(
        "The controller's certificate is for another name. Use the address the certificate was made for; the module's README says how to see it.",
      );
    }
  }
  if (/CERT_HAS_EXPIRED|CERT_NOT_YET_VALID/.test(message)) {
    return new UnifiError(`${who}'s certificate has expired, or isn't valid yet.`);
  }
  const text = message.split(conn.key).join('…');
  return new UnifiError(`${who} did not answer: ${text.slice(0, 200)}`);
}

/** One request to a console or the cloud. A path never carries the key, and errors never show it. */
export async function fetchFrom(
  sdk: Sdk,
  conn: Conn,
  path: string,
  api: 'UniFi Network' | 'UniFi Protect',
  init: { method?: 'POST'; body?: string; encoding?: 'base64' } = {},
): Promise<HttpResponse> {
  const cloud = conn.kind === 'cloud';
  let res;
  try {
    res = await paced(() =>
      sdk.http.fetch(`${cloud ? CLOUD : conn.base}${path}`, {
        ...init,
        headers: {
          'x-api-key': conn.key,
          accept: init.encoding ? 'image/jpeg' : 'application/json',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
        },
        timeoutMs: 10_000,
        ...(!cloud && conn.caCert ? { caCert: conn.caCert } : {}),
      }),
    );
  } catch (err) {
    throw explain(err, conn);
  }
  if (res.status === 401) {
    throw new UnifiError(
      cloud
        ? 'UniFi refused the API key. Create one at unifi.ui.com; a key made on a controller works only there.'
        : 'The controller refused the API key. Create it on the controller itself (Integrations, in its settings); a key from unifi.ui.com works only with a UniFi Site Manager integration.',
      401,
    );
  }
  if (res.status === 403) {
    throw new UnifiError(`The API key may not ${init.body ? 'change' : 'read'} this.`, 403);
  }
  if (res.status === 429) {
    const wait = Number(res.headers['retry-after']);
    throw new UnifiError(
      `UniFi is getting too many requests${wait > 0 ? ` and asks to wait ${Math.ceil(wait)} s` : ''}.`,
      429,
    );
  }
  if (res.status === 408) throw new UnifiError('The controller did not answer in time.', 408);
  if (res.status === 404)
    throw new UnifiError(`There is no ${api}${api.endsWith('k') ? ' API' : ''} there.`, 404);
  if (!res.ok) throw new UnifiError(`UniFi answered HTTP ${res.status}.`, res.status);
  return res;
}

/** GET a JSON answer of the Network API. */
async function get(sdk: Sdk, conn: Conn, path: string): Promise<Obj> {
  const res = await fetchFrom(sdk, conn, path, 'UniFi Network');
  try {
    return obj(JSON.parse(res.body));
  } catch {
    // A web page: some other server, or a controller that sends unknown paths to its login.
    throw new UnifiError('There is no UniFi Network API there.', 404);
  }
}

// ── The Network API of one controller ──────────────────────────────────────────────────────

/** Where a controller's Network API was found, so the other places aren't tried again. */
const roots = new Map<string, string>();

async function rootOf(
  sdk: Sdk,
  conn: Conn,
  host: string | null,
): Promise<{ root: string; sites: Obj }> {
  const key = `${conn.kind === 'cloud' ? CLOUD : conn.base} ${host ?? ''}`;
  const via = host === null ? '' : `/v1/connector/consoles/${encodeURIComponent(host)}`;
  // Ubiquiti documents both spellings for its connector. A Network application without UniFi
  // OS has no /proxy/network.
  const known = roots.get(key);
  const places = known
    ? [known]
    : [
        `${via}/proxy/network/integration/v1`,
        host === null ? '/integration/v1' : `${via}/network/integration/v1`,
      ];
  for (const [n, root] of places.entries()) {
    try {
      const sites = await get(sdk, conn, `${root}/sites?limit=${PAGE}`);
      if (!Array.isArray(sites.data))
        throw new UnifiError('There is no UniFi Network API there.', 404);
      roots.set(key, root);
      return { root, sites };
    } catch (err) {
      if (!(err instanceof UnifiError) || err.status !== 404) throw err;
      roots.delete(key);
      if (n === places.length - 1) break;
    }
  }
  throw new UnifiError(
    host === null
      ? 'There is no UniFi Network API at that address. Check the address, and that UniFi Network is recent enough to have an Integrations page.'
      : 'This controller has no UniFi Network API: UniFi Network may need an update.',
    404,
  );
}

/** Every page of a list, up to `pages`; `total` counts the rest too. */
async function list(sdk: Sdk, conn: Conn, path: string, pages: number) {
  const items: Obj[] = [];
  let total = 0;
  for (let p = 0; p < pages; p++) {
    const page = await get(sdk, conn, `${path}?offset=${items.length}&limit=${PAGE}`);
    const data = arr(page.data);
    items.push(...data);
    total = Math.max(num(page.totalCount) ?? 0, items.length);
    if (!data.length || items.length >= total) break;
  }
  return { items, total };
}

const STATES: Record<string, { problem: Problem | null; text: string }> = {
  ONLINE: { problem: null, text: 'online' },
  OFFLINE: { problem: 'down', text: 'offline' },
  CONNECTION_INTERRUPTED: { problem: 'attention', text: 'connection interrupted' },
  ISOLATED: { problem: 'attention', text: 'isolated' },
  U5G_INCORRECT_TOPOLOGY: { problem: 'attention', text: 'connected in the wrong place' },
  PENDING_ADOPTION: { problem: 'waiting', text: 'waiting for adoption' },
  ADOPTING: { problem: 'busy', text: 'being adopted' },
  UPDATING: { problem: 'busy', text: 'updating' },
  GETTING_READY: { problem: 'busy', text: 'getting ready' },
  DELETING: { problem: 'busy', text: 'being removed' },
};

function stateOf(v: unknown): { problem: Problem | null; text: string } {
  const s = (str(v) ?? '').toUpperCase();
  return (
    STATES[s] ?? {
      problem: 'attention',
      text: s ? s.toLowerCase().replaceAll('_', ' ') : 'unknown state',
    }
  );
}

function kindOf(features: unknown): Device['kind'] {
  // A list of names in the overview, an object with them as keys in the details.
  const f = Array.isArray(features) ? features : Object.keys(obj(features));
  if (f.includes('gateway')) return 'gateway';
  // Before switching: some access points have ports too.
  if (f.includes('accessPoint')) return 'ap';
  return f.includes('switching') ? 'switch' : 'other';
}

const CLIENT_TYPES: Record<string, Client['type']> = {
  WIRELESS: 'wifi',
  WIRED: 'wired',
  VPN: 'vpn',
  TELEPORT: 'vpn',
};

async function readSite(sdk: Sdk, conn: Conn, controller: string, root: string, raw: Obj) {
  const id = str(raw.id) ?? '';
  const site = str(raw.name) ?? str(raw.internalReference) ?? 'Default';
  const base = `${root}/sites/${encodeURIComponent(id)}`;
  const [devices, clients] = await Promise.all([
    list(sdk, conn, `${base}/devices`, MAX_DEVICE_PAGES),
    list(sdk, conn, `${base}/clients`, MAX_CLIENT_PAGES),
  ]);
  const people = clients.items.map((c): Client => ({
    id: str(c.id) ?? '',
    name: str(c.name) ?? str(c.ipAddress) ?? str(c.macAddress) ?? 'Unnamed',
    controller,
    site,
    type: CLIENT_TYPES[(str(c.type) ?? '').toUpperCase()] ?? 'other',
    guest: str(obj(c.access).type)?.toUpperCase() === 'GUEST',
    ip: str(c.ipAddress),
    connectedAt: str(c.connectedAt),
  }));
  // Past the pages read, the split by type isn't known: only the total is.
  const all = people.length >= clients.total;
  const count = (f: (c: Client) => boolean) => (all ? people.filter(f).length : null);
  return {
    site: {
      controller,
      name: site,
      clients: {
        total: clients.total,
        wifi: count((c) => c.type === 'wifi'),
        wired: count((c) => c.type === 'wired'),
        vpn: count((c) => c.type === 'vpn'),
        guests: count((c) => c.guest),
      },
    } satisfies Site,
    clients: people,
    devices: devices.items.map((d) => {
      const state = stateOf(d.state);
      const deviceId = str(d.id) ?? '';
      return {
        path: `${base}/devices/${encodeURIComponent(deviceId)}/statistics/latest`,
        device: {
          id: deviceId,
          name: str(d.name) ?? str(d.model) ?? str(d.macAddress) ?? 'Unnamed',
          controller,
          site,
          model: str(d.model),
          ip: str(d.ipAddress),
          kind: kindOf(d.features),
          problem: state.problem,
          state: state.text,
          firmware: str(d.firmwareVersion),
          updatable: d.firmwareUpdatable === true,
          stats: null,
        } satisfies Device,
      };
    }),
  };
}

async function readNetwork(
  sdk: Sdk,
  conn: Conn,
  name: string,
  host: string | null,
): Promise<Controller> {
  const { root, sites } = await rootOf(sdk, conn, host);
  const all = arr(sites.data);
  const total = Math.max(num(sites.totalCount) ?? 0, all.length);
  const parts = await Promise.all(
    all.slice(0, MAX_SITES).map((s) => readSite(sdk, conn, name, root, s)),
  );
  return {
    name,
    warning: total > MAX_SITES ? `Shows ${MAX_SITES} of its ${total} sites.` : null,
    offline: false,
    sites: parts.map((p) => p.site),
    devices: parts.flatMap((p) => p.devices.map((d) => d.device)),
    clients: parts.flatMap((p) => p.clients),
    stats: new Map(parts.flatMap((p) => p.devices.map((d) => [d.device.id, d.path] as const))),
  };
}

// ── All controllers, through Site Manager ──────────────────────────────────────────────────

async function cloudList(sdk: Sdk, conn: Conn, path: string): Promise<Obj[]> {
  const out: Obj[] = [];
  let token: string | null = null;
  for (let p = 0; p < 10; p++) {
    const q: string = token ? `?nextToken=${encodeURIComponent(token)}` : '';
    const page: Obj = await get(sdk, conn, `${path}${q}`);
    out.push(...arr(page.data));
    token = str(page.nextToken);
    if (!token) break;
  }
  return out;
}

/** False for a console that says it has applications, but not Network (a Protect recorder). */
function hasNetwork(host: Obj): boolean {
  const apps = obj(host.userData).controllers;
  if (!Array.isArray(apps) || !apps.length || !apps.every((a) => typeof a === 'string'))
    return true;
  return apps.includes('network');
}

/** Hosts whose Network API didn't answer, and until when not to ask again. */
const skipUntil = new Map<string, number>();
const SKIP_MS = 10 * 60_000;

/**
 * What Site Manager itself knows of a controller whose Network API can't be asked (older
 * console, or someone else's): its devices and client counts, but not who is connected.
 */
function fromSiteManager(
  name: string,
  hostId: string,
  devices: Obj[],
  sites: Obj[],
): Omit<Controller, 'warning'> {
  const own = sites.filter((s) => s.hostId === hostId);
  const siteName = (s: Obj) => str(obj(s.meta).desc) ?? str(obj(s.meta).name) ?? 'Default';
  const only = own.length === 1 ? siteName(own[0]!) : '';
  return {
    name,
    offline: false,
    clients: [],
    stats: new Map(),
    sites: own.map((s) => {
      const c = obj(obj(s.statistics).counts);
      const wifi = num(c.wifiClient);
      const wired = num(c.wiredClient);
      return {
        controller: name,
        name: siteName(s),
        clients: {
          total: wifi === null || wired === null ? null : wifi + wired,
          wifi,
          wired,
          vpn: null,
          guests: num(c.guestClient),
        },
      };
    }),
    devices: devices
      .filter((h) => h.hostId === hostId)
      .flatMap((h) => arr(h.devices))
      .filter((d) => (str(d.productLine) ?? 'network') === 'network')
      .map((d) => {
        const state = stateOf(d.status);
        return {
          id: str(d.id) ?? str(d.mac) ?? '',
          name: str(d.name) ?? str(d.model) ?? 'Unnamed',
          controller: name,
          site: only,
          model: str(d.model),
          ip: str(d.ip),
          kind: d.isConsole === true ? 'gateway' : 'other',
          problem: state.problem,
          state: state.text,
          firmware: str(d.version),
          updatable: str(d.updateAvailable) !== null || d.updateAvailable === true,
          stats: null,
        } satisfies Device;
      }),
  };
}

const offlineController = (name: string, warning: string): Controller => ({
  name,
  warning,
  offline: true,
  sites: [],
  devices: [],
  clients: [],
  stats: new Map(),
});

async function readCloud(sdk: Sdk, conn: Conn): Promise<Controller[]> {
  const hosts = (await cloudList(sdk, conn, '/v1/hosts')).filter(
    (h) => str(h.id) && h.isBlocked !== true && hasNetwork(h),
  );
  const used = new Map<string, number>();
  const named = hosts.map((h) => {
    const s = obj(h.reportedState);
    const name = str(s.name) ?? str(s.hostname) ?? str(h.ipAddress) ?? 'UniFi console';
    // Two consoles with one name would be shown as one.
    const n = (used.get(name) ?? 0) + 1;
    used.set(name, n);
    return {
      id: str(h.id)!,
      name: n > 1 ? `${name} (${n})` : name,
      offline: /^(disconnected|offline)$/i.test(str(s.state) ?? ''),
    };
  });

  // The extra lists only when some controller needs them, and once for all of them.
  let lists: Promise<[Obj[], Obj[]]> | null = null;
  const siteManager = () =>
    (lists ??= Promise.all([
      cloudList(sdk, conn, '/v1/devices'),
      cloudList(sdk, conn, '/v1/sites'),
    ]));

  let asked = 0;
  return Promise.all(
    named.map(async (h): Promise<Controller> => {
      if (h.offline) return offlineController(h.name, "Not connected to UniFi's cloud.");
      let why: string;
      if ((skipUntil.get(h.id) ?? 0) > Date.now()) {
        why = 'Shows less: its Network API can’t be reached through the cloud.';
      } else if (asked++ >= MAX_CONNECTORS) {
        why = `Shows less: Colony asks at most ${MAX_CONNECTORS} controllers for details.`;
      } else {
        try {
          return await readNetwork(sdk, conn, h.name, h.id);
        } catch (err) {
          const e = err as UnifiError;
          // Not when it was slow or busy: that passes.
          if ([400, 403, 404].includes(e.status ?? 0)) skipUntil.set(h.id, Date.now() + SKIP_MS);
          why = `Shows less: ${e.message}`;
        }
      }
      try {
        return { ...fromSiteManager(h.name, h.id, ...(await siteManager())), warning: why };
      } catch (err) {
        return offlineController(h.name, (err as Error).message);
      }
    }),
  );
}

// ── What the widgets ask for ───────────────────────────────────────────────────────────────

export async function readControllers(sdk: Sdk, conn: Conn, name: string): Promise<Controller[]> {
  return conn.kind === 'cloud' ? readCloud(sdk, conn) : [await readNetwork(sdk, conn, name, null)];
}

/** The Network application's version, for "Test connection". Null when it doesn't say. */
export async function versionOf(sdk: Sdk, conn: Conn): Promise<string | null> {
  if (conn.kind === 'cloud') return null;
  const root = roots.get(`${conn.base} `);
  if (!root) return null;
  return get(sdk, conn, `${root}/info`).then(
    (i) => str(i.applicationVersion),
    () => null,
  );
}

/**
 * Uptime, load and traffic take one request per device, so they're kept: a call asks for the
 * oldest few, and the rest show what was read before.
 */
const STATS_FRESH_MS = 45_000;
const STATS_KEEP_MS = 10 * 60_000;
export const STATS_PER_CALL = 25;
const known = new Map<string, { at: number; stats: Stats }>();
const asking = new Map<string, Promise<void>>();

function statsOf(raw: Obj): Stats {
  const up = obj(raw.uplink);
  return {
    uptimeSec: num(raw.uptimeSec),
    cpuPct: num(raw.cpuUtilizationPct),
    memoryPct: num(raw.memoryUtilizationPct),
    downBps: num(up.rxRateBps),
    upBps: num(up.txRateBps),
  };
}

export async function withStats(
  sdk: Sdk,
  conn: Conn,
  controllers: Controller[],
  devices: Device[],
  waitMs: number,
): Promise<Device[]> {
  const now = Date.now();
  for (const [k, v] of known) if (now - v.at > STATS_KEEP_MS) known.delete(k);
  const where = conn.kind === 'cloud' ? CLOUD : conn.base;
  const paths = new Map(controllers.map((c) => [c.name, c.stats]));
  const keyOf = (d: Device) => {
    const path = paths.get(d.controller)?.get(d.id);
    return path ? `${where}${path}` : null;
  };
  const due = devices
    .filter((d) => d.problem !== 'down' && d.problem !== 'waiting')
    .map((d) => keyOf(d))
    .filter((k): k is string => k !== null && now - (known.get(k)?.at ?? 0) > STATS_FRESH_MS)
    .sort((a, b) => (known.get(a)?.at ?? 0) - (known.get(b)?.at ?? 0))
    .slice(0, STATS_PER_CALL);
  const jobs = due.map((k) => {
    let job = asking.get(k);
    if (!job) {
      job = get(sdk, conn, k.slice(where.length))
        .then(
          (raw) => void known.set(k, { at: Date.now(), stats: statsOf(raw) }),
          // One device's numbers: the list is fine without them.
          () => undefined,
        )
        .finally(() => asking.delete(k));
      asking.set(k, job);
    }
    return job;
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(jobs),
    new Promise<void>((resolve) => (timeout = setTimeout(resolve, waitMs))),
  ]);
  clearTimeout(timeout);
  return devices.map((d) => {
    const k = keyOf(d);
    // Numbers from before it went offline aren't its numbers now.
    return { ...d, stats: (k && d.problem !== 'down' && known.get(k)?.stats) || null };
  });
}

/** Forget everything kept between calls (tests). */
export function forget() {
  roots.clear();
  skipUntil.clear();
  known.clear();
  asking.clear();
  tokens = BURST;
}
