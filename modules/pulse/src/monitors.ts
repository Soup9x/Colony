import { parseCheckUrl, type CheckResult, type CheckTarget } from '@colony/sdk';

/** Pulse's pure parts: what a monitor is, and how check results become up, down and uptime. */

export interface Monitor {
  /** Stable, from the first name: names the status subject (`pulse:<id>`) and the metrics. */
  id: string;
  name: string;
  /** http(s)://, ping://, tcp:// or dns:// (`parseCheckUrl` in the SDK). */
  url: string;
  intervalSec: number;
  createdAt: string;
}

export type MonitorState = 'up' | 'down' | 'unknown';

/** What Pulse concluded about a monitor, kept between restarts. */
export interface Health {
  state: MonitorState;
  /** When it entered this state. */
  since: string | null;
  /** Failed checks in a row, and when the first of them was. */
  fails: number;
  failingSince?: string | null;
  reason: string | null;
  /** Why the last check failed, while that isn't enough yet to call it down. */
  failure?: string | null;
  httpStatus: number | null;
  responseMs: number | null;
  /** The check result this was last updated from. */
  checkedAt: string | null;
}

export interface Incident {
  monitorId: string;
  name: string;
  from: string;
  /** null while it's still down. */
  to: string | null;
  reason: string | null;
}

export const LIMITS = { monitors: 100, incidents: 200, defaultIntervalSec: 60 };

export const NEW_HEALTH: Health = {
  state: 'unknown',
  since: null,
  fails: 0,
  reason: null,
  httpStatus: null,
  responseMs: null,
  checkedAt: null,
};

export function slugify(name: string): string {
  const s = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return s || 'monitor';
}

/** An id for a new monitor that none of `taken` has. */
export function newId(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = slugify(name);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

/**
 * The address to check, as typed: `nas.lan:5000` means http://nas.lan:5000. Returns the
 * reason when it can't be checked (the core refuses the same things).
 */
export function parseUrl(input: string): { url: string } | { error: string } {
  const typed = input.trim();
  const target = parseCheckUrl(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `http://${typed}`);
  return 'error' in target ? target : { url: target.url };
}

export type Kind = CheckTarget['kind'];

/** What the Pulse page's form asks for; which fields count depends on the kind. */
export interface Fields {
  kind: Kind;
  /** Web: the address. Ping and port: the host. DNS: the name to look up. */
  address: string;
  port: string;
  record: string;
  server: string;
}

/** An IPv6 address goes in brackets in a URL. */
const hostPart = (typed: string) => {
  const h = typed.trim();
  return h.split(':').length > 2 && !h.startsWith('[') ? `[${h}]` : h;
};

/** The address of a monitor from the form. Pulse's backend still checks it. */
export function urlOf(f: Fields): string {
  const address = f.address.trim();
  switch (f.kind) {
    case 'http':
      return address;
    case 'ping':
      return `ping://${hostPart(address)}`;
    case 'tcp':
      return `tcp://${hostPart(address)}:${f.port.trim()}`;
    case 'dns':
      return `dns://${hostPart(f.server)}/${address}?type=${f.record}`;
  }
}

/** The other way around, to edit a monitor. */
export function fieldsOf(url: string): Fields {
  const none = { port: '', record: 'A', server: '' };
  const t = parseCheckUrl(url);
  if ('error' in t || t.kind === 'http') return { ...none, kind: 'http', address: url };
  if (t.kind === 'ping') return { ...none, kind: 'ping', address: t.host };
  if (t.kind === 'tcp') return { ...none, kind: 'tcp', address: t.host, port: String(t.port) };
  return { ...none, kind: 'dns', address: t.name, record: t.type, server: serverText(t.server) };
}

const serverText = (s: { host: string; port: number } | null) => {
  if (!s) return '';
  if (s.port === 53) return s.host;
  return `${s.host.includes(':') ? `[${s.host}]` : s.host}:${s.port}`;
};

/** What a monitor checks, in words: for the page, lookups and notifications. */
export function describeUrl(url: string): string {
  const t = parseCheckUrl(url);
  if ('error' in t || t.kind === 'http') return url;
  if (t.kind === 'ping') return `Ping ${t.host}`;
  if (t.kind === 'tcp') return `Port ${t.port} on ${t.host}`;
  return `DNS ${t.type} record of ${t.name}${t.server ? `, asking ${serverText(t.server)}` : ''}`;
}

export type Transition = 'down' | 'recovered' | null;

/**
 * Fold a new check result into a monitor's health. A monitor goes down after `failures`
 * failed checks in a row (so one missed check isn't an outage), and is up again at the first
 * good one.
 */
export function step(
  prev: Health,
  r: Pick<CheckResult, 'state' | 'httpStatus' | 'responseMs' | 'reason' | 'checkedAt'>,
  failures: number,
): { health: Health; transition: Transition } {
  if (r.state === 'unknown') {
    // Colony couldn't check, which says nothing about the service: an outage stays open, and
    // nothing else is claimed.
    const state = prev.state === 'down' ? 'down' : 'unknown';
    const health: Health = {
      ...prev,
      state,
      since: state === 'down' ? prev.since : null,
      reason: r.reason,
      failure: null,
      httpStatus: null,
      responseMs: null,
      checkedAt: r.checkedAt,
    };
    return { health, transition: null };
  }
  const at = r.checkedAt ?? new Date().toISOString();
  const base = { httpStatus: r.httpStatus, responseMs: r.responseMs, checkedAt: r.checkedAt };
  if (r.state === 'up') {
    const health: Health = {
      ...base,
      state: 'up',
      since: prev.state === 'up' ? prev.since : at,
      fails: 0,
      failingSince: null,
      reason: null,
    };
    return { health, transition: prev.state === 'down' ? 'recovered' : null };
  }
  const fails = prev.fails + 1;
  const reason = r.reason ?? 'No answer';
  const failingSince = prev.fails > 0 ? (prev.failingSince ?? at) : at;
  if (prev.state === 'down') {
    return { health: { ...prev, ...base, fails, reason }, transition: null };
  }
  if (fails >= failures) {
    // The outage began at the first failed check, not when Pulse made up its mind.
    return {
      health: { ...base, state: 'down', since: failingSince, fails, failingSince, reason },
      transition: 'down',
    };
  }
  // Not down yet: keep the state, remember the miss.
  return {
    health: { ...prev, ...base, fails, failingSince, reason: null, failure: reason },
    transition: null,
  };
}

export interface Uptime {
  /** Fractions 0..1, null when nothing was measured in the period. */
  d1: number | null;
  d7: number | null;
  d30: number | null;
  /** The last 24 hours, oldest first: the share of good checks in each hour, or null. */
  bars: (number | null)[];
}

type Point = { time: string; value: number };

export const mean = (values: number[]): number | null =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

const since = (points: Point[], from: number) =>
  points.filter((p) => Date.parse(p.time) >= from).map((p) => p.value);

/** Uptime from `pulse.up` points (1 = a good check, 0 = a failed one; averages in between). */
export function uptimeOf(day: Point[], month: Point[], now: number): Uptime {
  const HOUR = 3600_000;
  const start = now - 24 * HOUR;
  const buckets: number[][] = Array.from({ length: 24 }, () => []);
  for (const p of day) {
    const i = Math.floor((Date.parse(p.time) - start) / HOUR);
    if (i >= 0 && i < 24) buckets[i]!.push(p.value);
  }
  return {
    d1: mean(since(day, start)),
    d7: mean(since(month, now - 7 * 24 * HOUR)),
    d30: mean(since(month, now - 30 * 24 * HOUR)),
    bars: buckets.map(mean),
  };
}

/** "99.95%", with no more digits than the number deserves. */
export function percent(fraction: number | null): string {
  if (fraction === null) return '—';
  const p = fraction * 100;
  if (p >= 100) return '100%';
  // Never round an outage away: 99.996% is shown as 99.99%.
  const digits = p >= 99 ? 2 : 1;
  const f = 10 ** digits;
  return `${(Math.floor(p * f) / f).toFixed(digits)}%`;
}
