import type { Json, Sdk } from '@colony/sdk';

/**
 * What Colony reads from Tailscale's API (https://tailscale.com/api): the list of machines, with
 * an OAuth client that may do nothing else. Unlike an access token, that one doesn't expire.
 */

const API = 'https://api.tailscale.com/api/v2';

export type Watch = 'auto' | 'named' | 'all' | 'none';

export interface Conn {
  clientId: string;
  clientSecret: string;
  watch: Watch;
  /** Lowercase; only for `named`. */
  names: string[];
}

export interface Machine {
  /** The first part of its MagicDNS name: unique in the network. */
  name: string;
  os: string;
  address: string | null;
  online: boolean;
  /** Null while online, or when it never was. */
  lastSeen: string | null;
  /** Null when it doesn't expire. */
  keyExpires: string | null;
  authorized: boolean;
  /** From someone else's network. */
  external: boolean;
  updateAvailable: boolean;
  version: string | null;
  /** Networks that go through it: offered by the machine and approved. */
  routes: string[];
  exitNode: boolean;
  /** Offered, but not approved. */
  waitingRoutes: string[];
  waitingExitNode: boolean;
  lockError: string | null;
  /** Its key is in use on several machines at once. */
  copied: boolean;
  /** It should always be online. */
  watched: boolean;
}

export class TailscaleError extends Error {}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const strs = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : [];
/** Tailscale writes "never" as an empty text or as the year 1. */
const date = (v: unknown) => {
  const at = Date.parse(str(v) ?? '');
  return at > 0 ? new Date(at).toISOString() : null;
};

const WATCH: Watch[] = ['auto', 'named', 'all', 'none'];

export function connOf(config: Record<string, Json>, secrets: Record<string, string>): Conn {
  const clientId = str(config.clientId);
  const clientSecret = str(secrets.clientSecret);
  if (!clientId || !clientSecret) throw new TailscaleError('Set a client ID and a client secret.');
  if (/^tskey-(?!client-)/.test(clientSecret))
    throw new TailscaleError(
      'That is another kind of key. Colony needs the secret of an OAuth client, which starts with tskey-client-.',
    );
  return {
    clientId,
    clientSecret,
    watch: WATCH.find((w) => w === config.watch) ?? 'auto',
    names: (str(config.names) ?? '')
      .split(/[\s,;]+/)
      .filter(Boolean)
      .map((n) => shortName(n)),
  };
}

const shortName = (name: string) => name.split('.')[0]!.toLowerCase();

// ── Requests ───────────────────────────────────────────────────────────────────────────────

const tokens = new Map<string, { value: string; until: number }>();
const kept = new Map<string, { until: number; asking: Promise<Obj[]> }>();
/** Widgets that refresh together share one answer. */
const KEEP_MS = 20_000;

/** Forget everything (tests, and when the module stops). */
export function forget() {
  tokens.clear();
  kept.clear();
}

const keyOf = (conn: Conn) => `${conn.clientId} ${conn.clientSecret}`;

async function ask(
  sdk: Sdk,
  conn: Conn,
  path: string,
  init: { method?: 'POST'; headers: Record<string, string>; body?: string },
) {
  let res;
  try {
    res = await sdk.http.fetch(`${API}${path}`, { ...init, timeoutMs: 15_000 });
  } catch (err) {
    if ((err as { code?: string }).code === 'ERR_PERMISSION') throw err;
    const text = (err instanceof Error ? err.message : String(err))
      .split(conn.clientSecret)
      .join('…');
    throw new TailscaleError(`Tailscale did not answer: ${text.slice(0, 200)}`);
  }
  let body: Obj = {};
  try {
    body = obj(JSON.parse(res.body));
  } catch {
    // An error page; the status says enough.
  }
  return { status: res.status, ok: res.ok, body };
}

const failed = (status: number) =>
  new TailscaleError(
    status === 429
      ? 'Tailscale is getting too many requests.'
      : `Tailscale answered HTTP ${status}.`,
  );

async function tokenOf(sdk: Sdk, conn: Conn): Promise<string> {
  const known = tokens.get(keyOf(conn));
  if (known && known.until > Date.now()) return known.value;
  const { status, ok, body } = await ask(sdk, conn, '/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: conn.clientId,
      client_secret: conn.clientSecret,
    }).toString(),
  });
  if ([400, 401, 403].includes(status))
    throw new TailscaleError(
      'Tailscale refused the client ID or secret. Check that both are copied whole and that the credential still exists.',
    );
  const value = str(body.access_token);
  if (!ok || !value) throw failed(status);
  // An hour, normally. A little earlier, so it doesn't end on the way.
  const seconds = typeof body.expires_in === 'number' ? body.expires_in : 3600;
  tokens.set(keyOf(conn), { value, until: Date.now() + (seconds - 120) * 1000 });
  return value;
}

async function devices(sdk: Sdk, conn: Conn): Promise<Obj[]> {
  for (let again = false; ; again = true) {
    const token = await tokenOf(sdk, conn);
    // "-" is the network the credential belongs to. Without "all" there are no routes.
    const { status, ok, body } = await ask(sdk, conn, '/tailnet/-/devices?fields=all', {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    if (ok && Array.isArray(body.devices)) return body.devices.map(obj);
    if (status === 401 && !again) {
      tokens.delete(keyOf(conn));
      continue;
    }
    if (status === 401 || status === 403)
      throw new TailscaleError(
        'The credential may not read machines. Make one with Devices › Core › Read.',
      );
    throw failed(status);
  }
}

export async function readMachines(sdk: Sdk, conn: Conn): Promise<Machine[]> {
  const key = keyOf(conn);
  const now = Date.now();
  for (const [k, v] of kept) if (v.until <= now) kept.delete(k);
  let entry = kept.get(key);
  if (!entry) {
    entry = { until: now + KEEP_MS, asking: devices(sdk, conn) };
    kept.set(key, entry);
  }
  try {
    return (await entry.asking).map((d) => machineOf(d, conn));
  } catch (err) {
    if (kept.get(key) === entry) kept.delete(key);
    throw err;
  }
}

// ── Machines ───────────────────────────────────────────────────────────────────────────────

const EXIT = ['0.0.0.0/0', '::/0'];
/** A connection that drops for a moment isn't a machine that went away. */
const BLIP_MS = 3 * 60_000;

export function machineOf(raw: Obj, conn: Pick<Conn, 'watch' | 'names'>, now = Date.now()) {
  const seen = date(raw.lastSeen);
  const online =
    raw.connectedToControl === true || (seen !== null && now - Date.parse(seen) < BLIP_MS);
  const enabled = strs(raw.enabledRoutes);
  const offered = strs(raw.advertisedRoutes);
  const isExit = (r: string) => EXIT.includes(r);
  const external = raw.isExternal === true;
  const m: Machine = {
    name: (str(raw.name) ?? str(raw.hostname) ?? 'unnamed').split('.')[0]!,
    os: str(raw.os) ?? '',
    address: strs(raw.addresses).find((a) => !a.includes(':')) ?? strs(raw.addresses)[0] ?? null,
    online,
    lastSeen: online ? null : seen,
    keyExpires: raw.keyExpiryDisabled === true || external ? null : date(raw.expires),
    authorized: raw.authorized !== false || external,
    external,
    updateAvailable: raw.updateAvailable === true,
    // "1.92.3-t8a4c1b2d3-g…": the build behind the dash says nothing here.
    version: str(raw.clientVersion)?.replace(/^v/, '').split('-')[0] ?? null,
    routes: offered.filter((r) => !isExit(r) && enabled.includes(r)),
    exitNode: offered.some((r) => isExit(r) && enabled.includes(r)),
    waitingRoutes: external ? [] : offered.filter((r) => !isExit(r) && !enabled.includes(r)),
    waitingExitNode:
      !external && offered.some(isExit) && !offered.some((r) => isExit(r) && enabled.includes(r)),
    lockError: str(raw.tailnetLockError),
    copied: raw.multipleConnections === true,
    watched: false,
  };
  const looksLikeServer =
    strs(raw.tags).length > 0 ||
    raw.keyExpiryDisabled === true ||
    m.exitNode ||
    m.routes.length > 0;
  m.watched =
    !external &&
    (conn.watch === 'named'
      ? conn.names.includes(m.name.toLowerCase())
      : // Ephemeral ones, such as build runners, are meant to disappear.
        raw.isEphemeral !== true &&
        (conn.watch === 'all' || (conn.watch === 'auto' && looksLikeServer)));
  return m;
}
