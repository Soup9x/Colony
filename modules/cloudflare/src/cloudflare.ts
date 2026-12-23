import type { Json, Sdk } from '@colony/sdk';

/**
 * What Colony reads from Cloudflare's API (https://developers.cloudflare.com/api): tunnels, the
 * certificates Cloudflare serves for each zone, and domains at Cloudflare Registrar. Only GETs.
 * A token may lack a permission: that part then says so and the others still work.
 */

const API = 'https://api.cloudflare.com/client/v4';

export interface Conn {
  token: string;
  /** Null: every account the token can see. */
  accountId: string | null;
}

export interface Tunnel {
  id: string;
  accountId: string;
  name: string;
  /** `inactive`: made, but never connected. */
  status: 'healthy' | 'degraded' | 'down' | 'inactive' | 'unknown';
  /** Up since, or down since. */
  since: string | null;
  /** Data centers ("IAD"), one per connection. */
  connections: { colo: string; reconnecting: boolean }[];
  /** How many cloudflared processes run it. */
  connectors: number;
  versions: string[];
  /** Public names; null when Cloudflare doesn't know them (set in a file next to cloudflared). */
  hostnames: string[] | null;
}

export interface Certificate {
  zone: string;
  hosts: string[];
  issuer: string | null;
  /** Cloudflare renews it. */
  managed: boolean;
  /** Null: Cloudflare couldn't get one. */
  expiresAt: string | null;
  lifetimeDays: number;
  /** What went wrong with getting or renewing it. */
  error: string | null;
}

export interface Domain {
  name: string;
  /** Null when it's registered somewhere else. */
  expiresAt: string | null;
  autoRenew: boolean;
  status: string;
  elsewhere: boolean;
}

/** One of the three things read. `missing` says why there is nothing, in words. */
export interface Part<T> {
  items: T[];
  missing: string | null;
}

export class CloudflareError extends Error {
  /** The token is wrong or lacks the permission; not an outage. */
  readonly refused: boolean;
  constructor(message: string, refused = false) {
    super(message);
    this.refused = refused;
  }
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const strs = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : [];
const date = (v: unknown) => {
  const s = str(v);
  return s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null;
};

export function connOf(config: Record<string, Json>, secrets: Record<string, string>): Conn {
  const token = (secrets.apiToken ?? '').trim().replace(/^Bearer\s+/i, '');
  if (!token) throw new CloudflareError('Set an API token.');
  return { token, accountId: str(config.accountId) };
}

// ── Requests ───────────────────────────────────────────────────────────────────────────────

/** Colony allows a module 5 requests a second after a burst of 20: stay a little below that. */
const EVERY_MS = 250;
const BURST = 12;
let nextAt = 0;

async function turn() {
  const now = Date.now();
  nextAt = Math.max(nextAt, now - BURST * EVERY_MS) + EVERY_MS;
  if (nextAt > now) await new Promise((r) => setTimeout(r, nextAt - now));
}

async function get(sdk: Sdk, conn: Conn, path: string): Promise<Obj> {
  await turn();
  let res;
  try {
    res = await sdk.http.fetch(`${API}${path}`, {
      headers: { authorization: `Bearer ${conn.token}`, accept: 'application/json' },
      timeoutMs: 10_000,
    });
  } catch (err) {
    if ((err as { code?: string }).code === 'ERR_PERMISSION') throw err;
    const text = (err instanceof Error ? err.message : String(err)).split(conn.token).join('…');
    throw new CloudflareError(`Cloudflare did not answer: ${text.slice(0, 200)}`);
  }
  let body: Obj = {};
  try {
    body = obj(JSON.parse(res.body));
  } catch {
    // An error page; the status says enough.
  }
  if (res.ok && body.success !== false) return body;
  if (res.status === 429) throw new CloudflareError('Cloudflare is getting too many requests.');
  const errors = arr(body.errors);
  // 6003: the token isn't even shaped like one. 9109 and 10000: not allowed.
  const refused =
    [401, 403].includes(res.status) ||
    errors.some((e) => [6003, 9109, 10000].includes(Number(e.code)));
  if (refused) throw new CloudflareError('Cloudflare refused the API token.', true);
  const said = str(errors[0]?.message)?.split(conn.token).join('…').slice(0, 200);
  throw new CloudflareError(`Cloudflare answered HTTP ${res.status}${said ? `: ${said}` : ''}.`);
}

/** Every page of a numbered list, up to `max` items. */
async function list(sdk: Sdk, conn: Conn, path: string, perPage: number, max: number) {
  const out: Obj[] = [];
  for (let page = 1; out.length < max; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const body = await get(sdk, conn, `${path}${sep}per_page=${perPage}&page=${page}`);
    const got = arr(body.result);
    out.push(...got);
    if (got.length < perPage) break;
  }
  return out.slice(0, max);
}

// ── Keeping answers ────────────────────────────────────────────────────────────────────────

interface Kept<T> {
  at: number;
  /** When to ask again. */
  until: number;
  value?: T;
  asking?: Promise<T> | undefined;
}
const kept = new Map<string, Kept<unknown>>();
/** After a failure, an earlier answer still counts for this long. */
const FALLBACK_MS = 24 * 3_600_000;

/** One question at a time per key; the answer is kept as long as `ttl` says. */
async function keep<T>(
  key: string,
  read: () => Promise<T>,
  ttl: (value: T) => number,
  fallbackMs = 0,
): Promise<T> {
  const now = Date.now();
  for (const [k, v] of kept) if (!v.asking && now - v.at > FALLBACK_MS) kept.delete(k);
  const entry = (kept.get(key) ?? { at: now, until: 0 }) as Kept<T>;
  kept.set(key, entry);
  if (entry.value !== undefined && now < entry.until) return entry.value;
  entry.asking ??= read()
    .then((value) => {
      entry.value = value;
      entry.at = Date.now();
      entry.until = entry.at + ttl(value);
      return value;
    })
    .finally(() => (entry.asking = undefined));
  try {
    return await entry.asking;
  } catch (err) {
    const refused = err instanceof CloudflareError && err.refused;
    if (!refused && entry.value !== undefined && now - entry.at < fallbackMs) {
      entry.until = Date.now() + 5 * 60_000;
      return entry.value;
    }
    throw err;
  }
}

/** Forget everything (tests, and when the module stops). */
export function forget() {
  kept.clear();
  nextAt = 0;
}

const keyOf = (conn: Conn, what: string) => `${what} ${conn.accountId ?? ''} ${conn.token}`;

// ── Accounts and zones ─────────────────────────────────────────────────────────────────────

/** One certificate request per zone, so there is a limit. */
export const MAX_ZONES = 50;
const MAX_TUNNELS = 200;

interface Zone {
  id: string;
  name: string;
  accountId: string | null;
}

interface Places {
  zones: Zone[];
  accounts: string[];
  /** The token was refused everywhere it was tried. */
  refused: boolean;
}

/** `refused` instead of an error when the token may not read it. */
async function allowed<T>(run: Promise<T>): Promise<T | 'refused'> {
  try {
    return await run;
  } catch (err) {
    if (err instanceof CloudflareError && err.refused) return 'refused';
    throw err;
  }
}

const HOUR = 3_600_000;
const MINUTE = 60_000;

function placesOf(sdk: Sdk, conn: Conn): Promise<Places> {
  return keep(
    keyOf(conn, 'places'),
    async () => {
      const only = conn.accountId ? `?account.id=${encodeURIComponent(conn.accountId)}` : '';
      const [zones, accounts] = await Promise.all([
        allowed(list(sdk, conn, `/zones${only}`, 50, MAX_ZONES + 1)),
        conn.accountId ? [{ id: conn.accountId }] : allowed(list(sdk, conn, '/accounts', 50, 50)),
      ]);
      const found = (zones === 'refused' ? [] : zones).flatMap((z): Zone[] => {
        const id = str(z.id);
        const name = str(z.name);
        return id && name ? [{ id, name, accountId: str(obj(z.account).id) }] : [];
      });
      // A token without account settings sees no accounts, but its zones name theirs.
      const ids = [
        ...(accounts === 'refused' ? [] : accounts).map((a) => str(a.id)),
        ...found.map((z) => z.accountId),
      ].filter((x) => x !== null);
      return {
        zones: found,
        accounts: [...new Set(ids)],
        refused: zones === 'refused' && (accounts === 'refused' || !!conn.accountId),
      };
    },
    (p) => (p.zones.length && p.accounts.length ? HOUR : MINUTE),
    FALLBACK_MS,
  );
}

const NO_ACCOUNT =
  'The token doesn’t say which account it is for. Give it Zone › Zone › Read, or fill in the account ID.';
const lacks = (what: string, permission: string) =>
  `No ${what}: the API token lacks ${permission} › Read.`;

// ── Tunnels ────────────────────────────────────────────────────────────────────────────────

const STATUSES = ['healthy', 'degraded', 'down', 'inactive'] as const;

function tunnelOf(raw: Obj, accountId: string): Omit<Tunnel, 'hostnames'> {
  const status = STATUSES.find((s) => s === raw.status) ?? 'unknown';
  const connections = arr(raw.connections);
  const unique = (field: string) =>
    [...new Set(connections.map((c) => str(c[field])).filter((x) => x !== null))].sort();
  return {
    id: str(raw.id) ?? '',
    accountId,
    name: str(raw.name) ?? 'Unnamed',
    status,
    since: date(status === 'down' ? raw.conns_inactive_at : raw.conns_active_at),
    // Not the addresses it connects from: a board may be public.
    connections: connections.map((c) => ({
      colo: (str(c.colo_name) ?? '').replace(/\d+$/, '').toUpperCase(),
      reconnecting: c.is_pending_reconnect === true,
    })),
    connectors: unique('client_id').length,
    versions: unique('client_version'),
  };
}

async function hostnamesOf(sdk: Sdk, conn: Conn, account: string, id: string) {
  const path = `/accounts/${encodeURIComponent(account)}/cfd_tunnel/${encodeURIComponent(id)}/configurations`;
  try {
    return await keep(
      keyOf(conn, `config ${id}`),
      async () => {
        const config = obj(obj((await get(sdk, conn, path)).result).config);
        if (!Array.isArray(config.ingress)) return { names: null };
        const names = arr(config.ingress).map((r) => str(r.hostname));
        return { names: [...new Set(names.filter((n) => n !== null))].sort() };
      },
      () => 10 * MINUTE,
      FALLBACK_MS,
    ).then((x) => x.names);
  } catch {
    // The tunnel's status matters more than its names.
    return null;
  }
}

export function readTunnels(sdk: Sdk, conn: Conn): Promise<Part<Tunnel>> {
  return keep(
    keyOf(conn, 'tunnels'),
    async () => {
      const { accounts } = await placesOf(sdk, conn);
      if (!accounts.length) return { items: [], missing: NO_ACCOUNT };
      const lists = await Promise.all(
        accounts.map((a) =>
          allowed(
            list(
              sdk,
              conn,
              `/accounts/${encodeURIComponent(a)}/cfd_tunnel?is_deleted=false`,
              100,
              MAX_TUNNELS,
            ),
          ).then((got) => (got === 'refused' ? got : got.map((t) => tunnelOf(t, a)))),
        ),
      );
      if (lists.every((l) => l === 'refused'))
        return { items: [], missing: lacks('tunnels', 'Account › Cloudflare Tunnel') };
      const tunnels = lists.flatMap((l) => (l === 'refused' ? [] : l));
      return {
        items: await Promise.all(
          tunnels.map(async (t, n) => ({
            ...t,
            // One request each: enough for a home, not for a fleet.
            hostnames: n < 30 ? await hostnamesOf(sdk, conn, t.accountId, t.id) : null,
          })),
        ),
        missing: null,
      };
    },
    () => 30_000,
  );
}

// ── Certificates ───────────────────────────────────────────────────────────────────────────

const DAY = 86_400_000;
const ISSUERS: Record<string, string> = {
  google: 'Google Trust Services',
  lets_encrypt: "Let's Encrypt",
  ssl_com: 'SSL.com',
  digicert: 'DigiCert',
  sectigo: 'Sectigo',
};
/** Packs that aren't served: spares Cloudflare keeps, tests, and what was removed. */
const NOT_SERVED =
  /^(backup_issued|holding_deployment|staging_.*|deleted|deletion_timed_out|pending_deletion|pending_cleanup|deactivating|inactive)$/;
/** Certificates people bring themselves; Cloudflare can't renew those. */
const OWN = /^(mh_custom|sni_custom|legacy_custom|custom|keyless)$/;

const covers = (host: string, by: string[]) =>
  by.includes(host) || (!host.startsWith('*.') && by.includes(host.replace(/^[^.]+/, '*')));

/** Names people recognize first: the shortest, without a wildcard. */
const byName = (a: string, b: string) =>
  Number(a.startsWith('*')) - Number(b.startsWith('*')) || a.length - b.length || (a < b ? -1 : 1);

export function certificatesOf(zone: string, packs: Obj[], now = Date.now()): Certificate[] {
  const all = packs.flatMap((p): Certificate[] => {
    const status = str(p.status) ?? '';
    if (NOT_SERVED.test(status) || p.backup === true) return [];
    const certs = arr(p.certificates);
    const ends = certs.map((c) => date(c.expires_on)).filter((x) => x !== null);
    // An ECDSA and an RSA one go together: the pack is as good as the first to expire.
    const expiresAt = ends.sort()[0] ?? null;
    const failed = status.endsWith('_timed_out');
    // Being issued for the first time.
    if (!expiresAt && !failed) return [];
    // Long gone: that zone does without, or it would have been noticed.
    if (expiresAt && now - Date.parse(expiresAt) > 30 * DAY) return [];
    const why = arr(p.validation_errors)
      .map((e) => str(e.message))
      .find((m) => m !== null);
    const hosts = strs(p.hosts).sort(byName);
    return [
      {
        zone,
        hosts: hosts.length ? hosts : [zone],
        issuer: ISSUERS[str(p.certificate_authority) ?? ''] ?? null,
        managed: !OWN.test(str(p.type) ?? ''),
        expiresAt,
        lifetimeDays:
          typeof p.validity_days === 'number' && p.validity_days > 0 ? p.validity_days : 90,
        error: failed ? (why ?? 'Cloudflare could not validate the domain in time.') : null,
      },
    ];
  });
  // Replaced ones stay listed for a while: only what nothing newer covers counts.
  const end = (c: Certificate) => (c.expiresAt ? Date.parse(c.expiresAt) : 0);
  return all.filter(
    (c, n) =>
      !all.some(
        (o, m) =>
          o !== c &&
          end(o) > now &&
          (end(o) > end(c) || (end(o) === end(c) && m < n)) &&
          c.hosts.every((h) => covers(h, o.hosts)),
      ),
  );
}

export function readCertificates(sdk: Sdk, conn: Conn): Promise<Part<Certificate>> {
  return keep(
    keyOf(conn, 'certificates'),
    async () => {
      const { zones } = await placesOf(sdk, conn);
      if (!zones.length)
        return {
          items: [],
          missing: 'No certificates: the API token sees no domains. It needs Zone › Zone › Read.',
        };
      const packs = await Promise.all(
        zones
          .slice(0, MAX_ZONES)
          .map((z) =>
            allowed(
              list(
                sdk,
                conn,
                `/zones/${encodeURIComponent(z.id)}/ssl/certificate_packs?status=all`,
                50,
                200,
              ),
            ).then((got) => (got === 'refused' ? got : certificatesOf(z.name, got))),
          ),
      );
      if (packs.every((p) => p === 'refused'))
        return { items: [], missing: lacks('certificates', 'Zone › SSL and Certificates') };
      return {
        items: packs.flatMap((p) => (p === 'refused' ? [] : p)),
        missing:
          zones.length > MAX_ZONES
            ? `Shows the certificates of the first ${MAX_ZONES} domains.`
            : null,
      };
    },
    ttlOf,
    FALLBACK_MS,
  );
}

/** Slow things are asked for once an hour; sooner while something is wrong or missing. */
const ttlOf = (p: Part<Certificate> | Part<Domain>) =>
  p.missing && !p.items.length
    ? MINUTE
    : p.items.some((x) => x.expiresAt && Date.parse(x.expiresAt) - Date.now() < 30 * DAY)
      ? 10 * MINUTE
      : HOUR;

// ── Domains ────────────────────────────────────────────────────────────────────────────────

async function registrations(sdk: Sdk, conn: Conn, account: string): Promise<Domain[]> {
  const out: Domain[] = [];
  let cursor = '';
  for (let page = 0; page < 10; page++) {
    const body: Obj = await get(
      sdk,
      conn,
      `/accounts/${encodeURIComponent(account)}/registrar/registrations?per_page=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    );
    for (const r of arr(body.result)) {
      const name = str(r.domain_name);
      if (!name) continue;
      out.push({
        name,
        expiresAt: date(r.expires_at),
        autoRenew: r.auto_renew === true,
        status: str(r.status) ?? 'active',
        elsewhere: false,
      });
    }
    cursor = str(obj(body.result_info).cursor) ?? '';
    if (!cursor) break;
  }
  return out;
}

export function readDomains(sdk: Sdk, conn: Conn): Promise<Part<Domain>> {
  return keep(
    keyOf(conn, 'domains'),
    async () => {
      const { accounts, zones } = await placesOf(sdk, conn);
      if (!accounts.length) return { items: [], missing: NO_ACCOUNT };
      const lists = await Promise.all(accounts.map((a) => allowed(registrations(sdk, conn, a))));
      if (lists.every((l) => l === 'refused'))
        return { items: [], missing: lacks('domains', 'Account › Registrar Domains') };
      const own = lists.flatMap((l) => (l === 'refused' ? [] : l));
      const names = new Set(own.map((d) => d.name.toLowerCase()));
      // With an account that couldn't be read, "elsewhere" would be a guess.
      const others = lists.includes('refused')
        ? []
        : zones
            // A subdomain can be a zone of its own; it has no registration.
            .filter((z) => ![...names].some((n) => z.name === n || z.name.endsWith(`.${n}`)))
            .map((z) => ({
              name: z.name,
              expiresAt: null,
              autoRenew: false,
              status: 'active',
              elsewhere: true,
            }));
      return { items: [...own, ...others], missing: null };
    },
    ttlOf,
    FALLBACK_MS,
  );
}

export interface Everything {
  tunnels: Part<Tunnel>;
  certificates: Part<Certificate>;
  domains: Part<Domain>;
}

export async function readAll(sdk: Sdk, conn: Conn): Promise<Everything> {
  if ((await placesOf(sdk, conn)).refused && !conn.accountId)
    throw new CloudflareError(
      'Cloudflare refused the API token. Check that it is copied whole, has not expired, and may read Zone › Zone.',
      true,
    );
  const [tunnels, certificates, domains] = await Promise.all([
    readTunnels(sdk, conn),
    readCertificates(sdk, conn),
    readDomains(sdk, conn),
  ]);
  return { tunnels, certificates, domains };
}
