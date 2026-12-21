import type { CheckResult } from '@colony/sdk';

/** Pulse's pure parts: what a monitor is, and how check results become up, down and uptime. */

export interface Monitor {
  /** Stable, from the first name: names the status subject (`pulse:<id>`) and the metrics. */
  id: string;
  name: string;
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
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `http://${typed}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return { error: 'That is not an address Pulse can check.' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:')
    return { error: 'Pulse checks http and https addresses only.' };
  if (u.username || u.password)
    return { error: "The address can't carry a user name or password." };
  if (!u.hostname) return { error: 'That is not an address Pulse can check.' };
  return { url: u.toString() };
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
  return { health: { ...prev, ...base, fails, failingSince }, transition: null };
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
