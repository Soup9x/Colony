import type { Json, Sdk } from '@colony/sdk';

/**
 * Stratum's read-only API (`/api/v1`, Stratum's docs/read-api.md): a bearer token scoped to
 * one organization or site, GET only. An integration may hold several tokens (one per
 * organization): each is a Conn of its own. Fields may be added within v1, never renamed, so
 * anything unknown is ignored and anything missing is read as unknown.
 */

export interface Conn {
  base: string;
  token: string;
  caCert?: string;
}

export type DeviceStatus = 'online' | 'partial' | 'error' | 'pending';

export interface Ports {
  total: number;
  up: number;
  down: number;
  disabled: number;
}

/** One device as the widgets get it: times as ISO strings, problems spelled out. */
export interface NetDevice {
  id: string;
  /** The Stratum organization (its id, as the API names it). */
  organization: string;
  name: string;
  site: string;
  platform: string;
  role: string;
  status: DeviceStatus;
  stale: boolean;
  /** `down` (error), `overdue` (stale), `partial`, `pending`, or null when all is well. */
  problem: 'down' | 'overdue' | 'partial' | 'pending' | null;
  reason: string | null;
  lastOk: string | null;
  bootedAt: string | null;
  uptimeSec: number | null;
  model: string | null;
  release: string | null;
  ports: Ports | null;
  accessPoints: { joined: number | null; total: number | null } | null;
  clients: number | null;
}

export interface Totals {
  devices: number;
  online: number;
  partial: number;
  error: number;
  pending: number;
  stale: number;
}

/** Devices by what the widgets show: each device is counted once, by its worst problem. */
export interface Counts {
  devices: number;
  /** Answering: online, or partial (some data missing). */
  up: number;
  down: number;
  overdue: number;
  waiting: number;
}

export function countsOf(devices: NetDevice[]): Counts {
  const n = (p: NetDevice['problem']) => devices.filter((d) => d.problem === p).length;
  return {
    devices: devices.length,
    up: n(null) + n('partial'),
    down: n('down'),
    overdue: n('overdue'),
    waiting: n('pending'),
  };
}

export interface Summary {
  organization: string;
  site: string | null;
  totals: Totals;
  devices: NetDevice[];
}

export interface Site {
  organization: string;
  name: string;
  location: string | null;
  totals: Totals;
}

export class StratumError extends Error {}

/** At most this many tokens in one integration. */
export const MAX_TOKENS = 20;

/**
 * One Conn per token. The token field holds one or more tokens, separated by spaces, commas
 * or new lines, so one integration can read several organizations.
 */
export function connsOf(config: Record<string, Json>, secrets: Record<string, string>): Conn[] {
  const url = typeof config.url === 'string' ? config.url.trim() : '';
  if (!/^https?:\/\//i.test(url)) throw new StratumError('Set the address of Stratum.');
  const tokens = [...new Set((secrets.token ?? '').split(/[\s,;]+/).filter(Boolean))];
  if (!tokens.length) throw new StratumError('Set an API token.');
  const bad = tokens.find((t) => !t.startsWith('stm_'));
  if (bad) {
    throw new StratumError(
      `Stratum's tokens start with stm_; one starts with ${JSON.stringify(bad.slice(0, 4))}. Separate tokens with spaces or commas.`,
    );
  }
  if (tokens.length > MAX_TOKENS) {
    throw new StratumError(`One integration takes at most ${MAX_TOKENS} tokens.`);
  }
  const caCert = typeof config.caCert === 'string' && config.caCert.trim() ? config.caCert : '';
  const base = url.replace(/\/+$/, '');
  return tokens.map((token) => ({ base, token, ...(caCert ? { caCert } : {}) }));
}

/** "…a1b2": how a token is named in messages (its last four characters, like Stratum). */
export const tokenHint = (c: Conn) => `…${c.token.slice(-4)}`;

/** What went wrong, in words someone can act on. */
function explain(err: unknown, conn: Conn): StratumError {
  const msg = err instanceof Error ? err.message : String(err);
  if (/SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|CERT_UNTRUSTED/.test(msg)) {
    return new StratumError(
      conn.caCert
        ? "Stratum's certificate isn't signed by the certificate you gave. Paste its CA certificate (or Stratum's own certificate) again."
        : "Colony doesn't trust Stratum's certificate. Paste its CA certificate (or Stratum's own certificate) under Certificate to trust.",
    );
  }
  if (/ALTNAME|Hostname\/IP does not match/i.test(msg)) {
    return new StratumError(
      "Stratum's certificate is for another name. Use the address the certificate was made for.",
    );
  }
  if (/CERT_HAS_EXPIRED|CERT_NOT_YET_VALID/.test(msg)) {
    return new StratumError("Stratum's certificate has expired (or isn't valid yet).");
  }
  if (/ECONNREFUSED/.test(msg)) {
    return new StratumError(
      'Nothing answers at that address. Stratum only listens on its own machine unless a reverse proxy publishes it (see the module README).',
    );
  }
  return new StratumError(msg);
}

async function get<T>(sdk: Sdk, conn: Conn, path: string): Promise<T> {
  let res;
  try {
    res = await sdk.http.fetch(`${conn.base}${path}`, {
      headers: { authorization: `Bearer ${conn.token}`, accept: 'application/json' },
      timeoutMs: 15_000,
      ...(conn.caCert ? { caCert: conn.caCert } : {}),
    });
  } catch (err) {
    throw explain(err, conn);
  }
  if (res.status === 401) {
    throw new StratumError('Stratum refused the token: it may be revoked or expired.');
  }
  if (res.status === 429) {
    throw new StratumError(
      'Stratum is turning Colony away for a minute after wrong tokens. Check the token, then wait a minute.',
    );
  }
  if (res.status === 404) {
    throw new StratumError(
      'That address has no Stratum read API (/api/v1). Check the address, and that Stratum is up to date.',
    );
  }
  if (!res.ok) throw new StratumError(`Stratum answered HTTP ${res.status}.`);
  try {
    return res.json<T>();
  } catch {
    throw new StratumError("Stratum's answer isn't JSON. Is the address Stratum's?");
  }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const iso = (unix: unknown) => {
  const n = num(unix);
  return n === null ? null : new Date(n * 1000).toISOString();
};
const STATUSES: DeviceStatus[] = ['online', 'partial', 'error', 'pending'];

function totalsOf(v: unknown): Totals {
  const t = (v ?? {}) as Record<string, unknown>;
  return {
    devices: num(t.devices) ?? 0,
    online: num(t.online) ?? 0,
    partial: num(t.partial) ?? 0,
    error: num(t.error) ?? 0,
    pending: num(t.pending) ?? 0,
    stale: num(t.stale) ?? 0,
  };
}

function portsOf(v: unknown): Ports | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  return {
    total: num(p.total) ?? 0,
    up: num(p.up) ?? 0,
    down: num(p.down) ?? 0,
    disabled: num(p.disabled) ?? 0,
  };
}

export function deviceOf(raw: Record<string, unknown>, organization = ''): NetDevice {
  const status = STATUSES.includes(raw.status as DeviceStatus)
    ? (raw.status as DeviceStatus)
    : 'pending';
  const stale = raw.stale === true;
  const ap = raw.access_points as Record<string, unknown> | null | undefined;
  return {
    id: String(raw.id ?? ''),
    organization,
    name: str(raw.name) ?? String(raw.id ?? '?'),
    site: str(raw.site) ?? '',
    platform: str(raw.platform) ?? '',
    role: str(raw.role) ?? 'switch',
    status,
    stale,
    // A failed poll outranks an overdue one: it says more.
    problem:
      status === 'error'
        ? 'down'
        : stale
          ? 'overdue'
          : status === 'partial'
            ? 'partial'
            : status === 'pending'
              ? 'pending'
              : null,
    reason: str(raw.reason),
    lastOk: iso(raw.last_ok),
    bootedAt: iso(raw.booted_at),
    uptimeSec: num(raw.uptime_seconds),
    model: str(raw.model),
    release: str(raw.release),
    ports: portsOf(raw.ports),
    accessPoints:
      ap && typeof ap === 'object' ? { joined: num(ap.joined), total: num(ap.total) } : null,
    clients: num(raw.clients),
  };
}

export async function summary(sdk: Sdk, conn: Conn, site?: string): Promise<Summary> {
  const q = site ? `?site=${encodeURIComponent(site)}` : '';
  const raw = await get<Record<string, unknown>>(sdk, conn, `/api/v1/summary${q}`);
  const devices = Array.isArray(raw.devices) ? raw.devices : [];
  const organization = str(raw.organization) ?? '';
  return {
    organization,
    site: str(raw.site),
    totals: totalsOf(raw.totals),
    devices: devices
      .filter((d): d is Record<string, unknown> => !!d && typeof d === 'object')
      .map((d) => deviceOf(d, organization)),
  };
}

export async function sites(
  sdk: Sdk,
  conn: Conn,
): Promise<{ organization: string; sites: Site[] }> {
  const raw = await get<Record<string, unknown>>(sdk, conn, '/api/v1/sites');
  const list = Array.isArray(raw.sites) ? raw.sites : [];
  const organization = str(raw.organization) ?? '';
  return {
    organization,
    sites: list
      .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
      .map((s) => ({
        organization,
        name: str(s.name) ?? '?',
        location: str(s.location),
        totals: totalsOf(s.totals),
      })),
  };
}

/** What a token reads (GET /api/v1/token). */
export interface Scope {
  organization: string;
  site: string | null;
  name: string | null;
  /** ISO date, or null for no expiry. */
  expires: string | null;
}

export async function scopeOf(sdk: Sdk, conn: Conn): Promise<Scope> {
  const raw = await get<Record<string, unknown>>(sdk, conn, '/api/v1/token');
  const expires = num(raw.expires);
  return {
    organization: str(raw.organization) ?? '?',
    site: str(raw.site),
    name: str(raw.name),
    expires: expires === null ? null : new Date(expires * 1000).toISOString(),
  };
}

/** "organization home", "site HQ of home". */
export const scopeText = (s: Scope) =>
  s.site ? `site ${s.site} of ${s.organization}` : `organization ${s.organization}`;
