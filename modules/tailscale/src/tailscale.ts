import type { Json, Sdk } from '@colony/sdk';

/**
 * What Colony reads from Tailscale's API (https://tailscale.com/api): machines, auth
 * keys and the log of changes, with an OAuth client that may do nothing else. Unlike an access
 * token, that one doesn't expire. Only the machines are required: a credential without the other
 * permissions still works.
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
  /** Who added it, or null for one with tags: those belong to nobody. */
  owner: string | null;
  tags: string[];
  added: string | null;
  link: Link | null;
}

/** How a machine is connected right now; null when it's offline or doesn't tell. */
export interface Link {
  /** The nearest of Tailscale's relays, and how far away that is. */
  relay: string | null;
  latencyMs: number | null;
  /**
   * `hard`: its router gives every connection another port, so direct connections often fail and
   * traffic takes a relay. `blocked`: no UDP at all, so it always does.
   */
  direct: 'ok' | 'hard' | 'blocked';
}

/** A key that lets machines join the network without anyone signing in. */
export interface AuthKey {
  id: string;
  name: string;
  created: string | null;
  expires: string | null;
  reusable: boolean;
  ephemeral: boolean;
  tags: string[];
}

/** One thing someone did, which may have changed several things at once. */
export interface Change {
  at: string;
  who: string;
  /** Makes sense on its own: "nas was added". */
  what: string;
  kind: 'machine' | 'person' | 'key' | 'rules' | 'settings';
  tone: 'add' | 'remove' | 'edit';
  failed: boolean;
}

export class TailscaleError extends Error {
  /** What Tailscale answered with, when it did. */
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }
}

/** Something that needs a permission of its own. `missing` says why there is nothing, in words. */
export interface Part<T> {
  items: T[];
  missing: string | null;
}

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
const kept = new Map<string, { until: number; asking: Promise<unknown> }>();

/** Forget everything (tests, and when the module stops). */
export function forget() {
  tokens.clear();
  kept.clear();
  nextAt = 0;
}

const keyOf = (conn: Conn) => `${conn.clientId} ${conn.clientSecret}`;

/** Widgets that ask at about the same time share one answer. A failure isn't kept. */
async function keep<T>(key: string, ms: number, read: () => Promise<T>): Promise<T> {
  const now = Date.now();
  for (const [k, v] of kept) if (v.until <= now) kept.delete(k);
  const entry = kept.get(key) ?? { until: now + ms, asking: read() };
  kept.set(key, entry);
  try {
    return (await entry.asking) as T;
  } catch (err) {
    if (kept.get(key) === entry) kept.delete(key);
    throw err;
  }
}

/** Colony allows a module 5 requests a second after a burst of 20: stay a little below that. */
const EVERY_MS = 250;
const BURST = 12;
let nextAt = 0;

async function turn() {
  const now = Date.now();
  nextAt = Math.max(nextAt, now - BURST * EVERY_MS) + EVERY_MS;
  if (nextAt > now) await new Promise((r) => setTimeout(r, nextAt - now));
}

async function ask(
  sdk: Sdk,
  conn: Conn,
  path: string,
  init: { method?: 'POST'; headers: Record<string, string>; body?: string },
) {
  await turn();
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
    status,
  );

async function tokenOf(sdk: Sdk, conn: Conn): Promise<string> {
  const known = tokens.get(keyOf(conn));
  if (known && known.until > Date.now()) return known.value;
  // One at a time, however many widgets ask.
  return keep(`token ${keyOf(conn)}`, 1000, async () => {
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
  });
}

/** `path` is below the network the credential belongs to ("-"). */
async function get(sdk: Sdk, conn: Conn, path: string): Promise<Obj> {
  for (let again = false; ; again = true) {
    const token = await tokenOf(sdk, conn);
    const { status, ok, body } = await ask(sdk, conn, `/tailnet/-${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    if (ok) return body;
    if (status !== 401 || again) throw failed(status);
    if (tokens.get(keyOf(conn))?.value === token) {
      tokens.delete(keyOf(conn));
      kept.delete(`token ${keyOf(conn)}`);
    }
  }
}

const refused = (err: unknown) =>
  err instanceof TailscaleError && (err.status === 401 || err.status === 403);

export async function readMachines(sdk: Sdk, conn: Conn): Promise<Machine[]> {
  const list = await keep(`devices ${keyOf(conn)}`, 20_000, async () => {
    try {
      // Without "all" there are no routes and no connection details.
      const { devices } = await get(sdk, conn, '/devices?fields=all');
      if (Array.isArray(devices)) return devices.map(obj);
    } catch (err) {
      if (!refused(err)) throw err;
      throw new TailscaleError(
        'The credential may not read machines. Make one with Devices › Core › Read.',
      );
    }
    throw new TailscaleError('Tailscale answered without a list of machines.');
  });
  return list.map((d) => machineOf(d, conn));
}

// ── Machines ───────────────────────────────────────────────────────────────────────────────

function linkOf(raw: Obj): Link | null {
  const relays = Object.entries(obj(raw.latency)).flatMap(([name, v]) => {
    const { latencyMs, preferred } = obj(v);
    return typeof latencyMs === 'number' ? [{ name, ms: latencyMs, preferred }] : [];
  });
  const best =
    relays.find((r) => r.preferred === true) ?? relays.sort((a, b) => a.ms - b.ms)[0] ?? null;
  const udp = obj(raw.clientSupports).udp;
  const direct = udp === false ? 'blocked' : raw.mappingVariesByDestIP === true ? 'hard' : 'ok';
  // A machine that hasn't reported yet says "no" to everything.
  if (!best) return null;
  return { relay: best.name, latencyMs: Math.max(1, Math.round(best.ms)), direct };
}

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
    owner: strs(raw.tags).length ? null : str(raw.user),
    tags: strs(raw.tags).map((t) => t.replace(/^tag:/, '')),
    added: date(raw.created),
    link: online ? linkOf(obj(raw.clientConnectivity)) : null,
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

// ── Auth keys ──────────────────────────────────────────────────────────────────────────────

/** The list may hold only ids, so each key can take a request of its own. */
const MAX_KEYS = 40;
const HOUR = 3_600_000;

function authKeyOf(raw: Obj): AuthKey | null {
  const id = str(raw.id);
  const create = obj(obj(raw.capabilities).devices).create;
  const isAuth = raw.keyType === 'auth' || (!str(raw.keyType) && create !== undefined);
  if (!id || !isAuth || date(raw.revoked)) return null;
  const { reusable, ephemeral, tags } = obj(create);
  return {
    id,
    name: str(raw.description) ?? id,
    created: date(raw.created),
    expires: date(raw.expires),
    reusable: reusable === true,
    ephemeral: ephemeral === true,
    tags: strs(tags).map((t) => t.replace(/^tag:/, '')),
  };
}

export function readAuthKeys(sdk: Sdk, conn: Conn): Promise<Part<AuthKey>> {
  return keep(`keys ${keyOf(conn)}`, 5 * 60_000, async () => {
    let list: Obj[];
    try {
      // "all": also the ones people made, not only the network's own.
      const { keys } = await get(sdk, conn, '/keys?all=true');
      list = Array.isArray(keys) ? keys.map(obj) : [];
    } catch (err) {
      if (!refused(err)) throw err;
      return {
        items: [],
        missing: 'No auth keys: the credential lacks Keys › Auth Keys › Read.',
      };
    }
    const wanted = list.filter((k) => str(k.id) && (!str(k.keyType) || k.keyType === 'auth'));
    const full = await Promise.all(
      wanted.slice(0, MAX_KEYS).map((k) =>
        date(k.expires)
          ? k
          : keep(`key ${str(k.id)} ${keyOf(conn)}`, HOUR, () =>
              get(sdk, conn, `/keys/${encodeURIComponent(str(k.id)!)}`),
            ).catch((err: unknown) => {
              // Removed since, or a kind of key that this credential may not see.
              if (refused(err) || (err as TailscaleError).status === 404) return {};
              throw err;
            }),
      ),
    );
    return {
      items: full.map(authKeyOf).filter((k) => k !== null),
      missing: wanted.length > MAX_KEYS ? `Shows the first ${MAX_KEYS} auth keys.` : null,
    };
  });
}

// ── Changes ────────────────────────────────────────────────────────────────────────────────

const DAY = 24 * HOUR;
const NO_CHANGES = 'No change history: the credential lacks Logs › Configuration › Read.';
const logs = (sdk: Sdk, conn: Conn, from: number, to: number) =>
  get(
    sdk,
    conn,
    `/logging/configuration?start=${encodeURIComponent(new Date(from).toISOString())}&end=${encodeURIComponent(new Date(to).toISOString())}`,
  );

/** Newest first. */
export function readChanges(sdk: Sdk, conn: Conn): Promise<Part<Change>> {
  return keep(`changes ${keyOf(conn)}`, 5 * 60_000, async () => {
    const now = Date.now();
    let body: Obj;
    try {
      body = await logs(sdk, conn, now - 30 * DAY, now).catch((err: unknown) => {
        // No answer at all: a busy network's month may be too much for one.
        if (err instanceof TailscaleError && err.status === null)
          return logs(sdk, conn, now - 2 * DAY, now);
        throw err;
      });
    } catch (err) {
      if (!refused(err)) throw err;
      return { items: [], missing: NO_CHANGES };
    }
    return {
      items: changesOf(Array.isArray(body.logs) ? body.logs.map(obj) : [], conn.clientId),
      missing: null,
    };
  });
}

/** Only whether it may be read, with a question as small as they come. */
export function mayReadChanges(sdk: Sdk, conn: Conn): Promise<string | null> {
  return keep(`may ${keyOf(conn)}`, HOUR, async () => {
    try {
      await logs(sdk, conn, Date.now() - 60_000, Date.now());
      return null;
    } catch (err) {
      if (refused(err)) return NO_CHANGES;
      throw err;
    }
  });
}

/** What is left out of a group when it also has something more telling. */
const MINOR = ['KEY_EXPIRY_TIME', 'ADDRESS', 'ATTRIBUTES', 'POSTURE_IDENTITY', 'TKA'];
const MAX_CHANGES = 100;

export function changesOf(events: Obj[], clientId: string): Change[] {
  const groups = new Map<string, Obj[]>();
  events.forEach((e, n) => {
    const actor = obj(e.actor);
    // Colony's own hourly token.
    if (obj(e.target).type === 'API_KEY' && actor.type === 'OAUTH_CLIENT' && actor.id === clientId)
      return;
    const id = str(e.eventGroupID) ?? `#${n}`;
    groups.set(id, [...(groups.get(id) ?? []), e]);
  });
  const weight = (e: Obj) => {
    const property = str(obj(e.target).property);
    return !property ? 0 : MINOR.includes(property) ? 2 : 1;
  };
  return [...groups.values()]
    .flatMap((group): Change[] => {
      const [main] = [...group].sort((a, b) => weight(a) - weight(b));
      const at = date(main!.eventTime);
      return at ? [{ at, who: whoOf(obj(main!.actor)), ...sentenceOf(main!) }] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, MAX_CHANGES);
}

const ACTORS: Record<string, string> = {
  NODE: 'A machine',
  OAUTH_CLIENT: 'An OAuth client',
  SCIM: 'Your identity provider',
};
const whoOf = (actor: Obj) =>
  str(actor.displayName) ??
  str(actor.loginName)?.split('.ts.net')[0] ??
  ACTORS[str(actor.type) ?? ''] ??
  'Tailscale';

const VERBS: Record<string, [verb: string, tone: Change['tone']]> = {
  CREATE: ['was added', 'add'],
  JOIN: ['joined', 'add'],
  ACCEPT: ['was accepted', 'add'],
  APPROVE: ['was approved', 'add'],
  RESTORE: ['was restored', 'add'],
  INVITE: ['was invited', 'add'],
  ENABLE: ['was turned on', 'edit'],
  DISABLE: ['was turned off', 'edit'],
  DELETE: ['was removed', 'remove'],
  REVOKE: ['was revoked', 'remove'],
  SUSPEND: ['was suspended', 'remove'],
  LEAVE: ['left', 'remove'],
  EXPIRED: ['expired', 'remove'],
  CANCEL: ['was cancelled', 'remove'],
  LOGIN: ['signed in', 'edit'],
  LOGOUT: ['signed out', 'edit'],
};
/** What a property is called, for machines and people ("…of nas") and for the network. */
const PROPERTIES: Record<string, string> = {
  ACL: 'access rules',
  ACL_TAGS: 'tags',
  ADDRESS: 'address',
  ALLOWED_IPS: 'approved routes',
  AUTO_APPROVED_ROUTES: 'approved routes',
  DNS_CONFIG: 'DNS settings',
  EXIT_NODE: 'exit node setting',
  HTTPS: 'HTTPS certificates',
  KEY_EXPIRY: 'key expiry',
  KEY_EXPIRY_TIME: 'key expiry date',
  MAGIC_DNS: 'MagicDNS',
  MACHINE_APPROVAL_NEEDED: 'machine approval',
  MACHINE_AUTH_NEEDED: 'machine approval',
  MACHINE_NAME: 'name',
  MAX_KEY_DURATION: 'key lifetime',
  NODE_SHARE: 'sharing',
  TKA: 'tailnet lock',
  USER_APPROVAL_REQUIRED: 'user approval',
  USER_ROLE: 'role',
};
const PLURAL = ['access rules', 'tags', 'approved routes', 'DNS settings', 'HTTPS certificates'];
const NETWORK = ['TAILNET', 'BILLING', 'ADMIN_CONSOLE', 'WEB_INTERFACE', ''];

const words = (code: string) => code.toLowerCase().replaceAll('_', ' ');
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function sentenceOf(e: Obj): Pick<Change, 'what' | 'kind' | 'tone' | 'failed'> {
  const target = obj(e.target);
  const type = str(target.type) ?? '';
  const action = str(e.action) ?? 'UPDATE';
  const code = str(target.property);
  const property = code && (PROPERTIES[code] ?? words(code));
  const kind =
    code === 'ACL'
      ? 'rules'
      : type === 'NODE' || type === 'SHARE'
        ? 'machine'
        : type === 'USER' || type === 'GROUP' || type === 'INVITE'
          ? 'person'
          : type === 'API_KEY'
            ? 'key'
            : 'settings';
  // Of an address people sign in with, the first part says enough on a board.
  const name = str(target.name)?.split(type === 'NODE' ? '.' : '@')[0];
  // Names keep their case, also at the start of a sentence.
  const startsWithName =
    (type === 'NODE' || type === 'USER') && (!property || code === 'MACHINE_NAME');
  const failed = str(e.error) !== null;
  const done = (what: string, tone: Change['tone'] = 'edit') => ({
    what: (startsWithName ? what : upper(what)).slice(0, 200),
    kind: kind as Change['kind'],
    tone,
    failed,
  });
  const [verb, tone] = VERBS[action] ?? ['was changed', 'edit'];

  // The old and new values can hold the whole of the access rules: only these are shown.
  if (code === 'MACHINE_NAME' && str(e.old) && str(e.new))
    return done(`${str(e.old)!.split('.')[0]} is now called ${str(e.new)!.split('.')[0]}`);
  if (action === 'LOGIN' && NETWORK.includes(type)) return done('Signed in to the admin console');
  if (action === 'LOGOUT' && NETWORK.includes(type)) return done('Signed out of the admin console');
  if (!property) return done(`${name ?? (words(type) || 'something')} ${verb}`, tone);
  const many = PLURAL.includes(property);
  const how = many ? verb.replace(/^was/, 'were') : verb;
  return done(
    NETWORK.includes(type) || !name ? `${property} ${how}` : `The ${property} of ${name} ${how}`,
    tone,
  );
}
