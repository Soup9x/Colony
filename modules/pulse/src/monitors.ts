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
  /** Its alerts are paused until then; `until: null` is until someone resumes them. */
  pause?: Pause | null;
  /** Minutes between notifications while it stays down, 0 for one only; unset: the setting. */
  repeatMin?: number;
}

export interface Pause {
  until: string | null;
}

/** The pause, unless it is over. */
export const pauseOf = (m: Pick<Monitor, 'pause'>, now: number): Pause | null =>
  m.pause && (m.pause.until === null || Date.parse(m.pause.until) > now) ? m.pause : null;

/** How long alerts can be paused, in minutes; 0 is until resumed. The manifest has the same list. */
export const PAUSES: [number, string][] = [
  [60, '1 hour'],
  [240, '4 hours'],
  [1440, '1 day'],
  [10080, '1 week'],
  [0, 'Until I resume'],
];

/** How often a monitor that stays down is notified about, in minutes. The manifest has the same. */
export const REPEATS: [number, string][] = [
  [0, 'Once'],
  [15, 'Every 15 minutes'],
  [30, 'Every 30 minutes'],
  [60, 'Every hour'],
  [180, 'Every 3 hours'],
  [360, 'Every 6 hours'],
  [720, 'Every 12 hours'],
  [1440, 'Every day'],
];
/** In place of the minutes: what Pulse's settings say. */
export const REPEAT_AS_SET = -1;

/**
 * Whether to notify about a monitor now: once per outage, and again every `repeatMin` minutes.
 * An outage nobody was told about, because alerts were paused, is still told when they resume.
 */
export function dueNotice(
  h: Pick<Health, 'state' | 'since' | 'toldAt'>,
  repeatMin: number,
  now: number,
): 'first' | 'again' | null {
  if (h.state !== 'down') return null;
  if (h.toldAt === null) return 'first';
  // Outages from before Pulse kept this were told about when they began.
  const last = Date.parse(h.toldAt ?? h.since ?? '');
  return repeatMin > 0 && now - last >= repeatMin * 60_000 ? 'again' : null;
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
  /** When the last notification about this outage went out; null when none has. */
  toldAt?: string | null;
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

/** The form tells HTTPS and HTTP apart; to the core both are a web check. */
export type Kind = 'https' | CheckTarget['kind'];

/** What the Pulse page's form asks for; which fields count depends on the kind. */
export interface Fields {
  kind: Kind;
  /** HTTPS and HTTP: the address. Ping and port: the host. DNS: the name to look up. */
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

/** The kind a web address says it is, if it says so. */
export function schemeOf(typed: string): 'https' | 'http' | null {
  const m = /^\s*(https?):\/\//i.exec(typed);
  return m ? (m[1]!.toLowerCase() as 'https' | 'http') : null;
}

/** The address of a monitor from the form. Pulse's backend still checks it. */
export function urlOf(f: Fields): string {
  const address = f.address.trim();
  switch (f.kind) {
    case 'https':
    case 'http':
      // One that names its scheme is left as it is.
      return !address || /^[a-z][a-z0-9+.-]*:\/\//i.test(address)
        ? address
        : `${f.kind}://${address}`;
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
  if ('error' in t || t.kind === 'http')
    return { ...none, kind: schemeOf(url) ?? 'https', address: url };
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
      health: {
        ...base,
        state: 'down',
        since: failingSince,
        fails,
        failingSince,
        reason,
        toldAt: null,
      },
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
}

type Point = { time: string; value: number };

export const mean = (values: number[]): number | null =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

const since = (points: Point[], from: number) =>
  points.filter((p) => Date.parse(p.time) >= from).map((p) => p.value);

/** Uptime from `pulse.up` points (1 = a good check, 0 = a failed one; averages in between). */
export function uptimeOf(day: Point[], month: Point[], now: number): Uptime {
  return {
    d1: mean(since(day, now - 24 * HOUR)),
    d7: mean(since(month, now - 7 * 24 * HOUR)),
    d30: mean(since(month, now - 30 * 24 * HOUR)),
  };
}

const HOUR = 3600_000;

/** The periods a status bar can show, and how it is cut into blocks. */
export const PERIODS = {
  '24h': { label: '24 hours', blocks: 24, hours: 1 },
  '7d': { label: '7 days', blocks: 28, hours: 6 },
  '30d': { label: '30 days', blocks: 30, hours: 24 },
} as const;
export type Period = keyof typeof PERIODS;

/** One period of a monitor in blocks, oldest first; null where nothing was measured. */
export interface Bar {
  /** When the first block starts (ms). */
  from: number;
  /** The share of checks that passed. */
  up: (number | null)[];
  /** The average response time. */
  ms: (number | null)[];
}

/** Cut hourly points into the blocks of a period. The last block is the one with `now` in it. */
export function barOf(period: Period, up: Point[], ms: Point[], now: number): Bar {
  const { blocks, hours } = PERIODS[period];
  const from = (Math.floor(now / HOUR) + 1 - blocks * hours) * HOUR;
  const cut = (points: Point[]) => {
    const out: number[][] = Array.from({ length: blocks }, () => []);
    for (const p of points)
      out[Math.floor((Date.parse(p.time) - from) / (hours * HOUR))]?.push(p.value);
    return out.map(mean);
  };
  return {
    from,
    // Rounded down, so that a failed check never disappears.
    up: cut(up).map((v) => (v === null ? null : Math.floor(v * 10_000) / 10_000)),
    ms: cut(ms).map((v) => (v === null ? null : Math.round(v))),
  };
}

export interface Block {
  from: number;
  to: number;
  up: number | null;
  ms: number | null;
  /** The outages that were going on in it. */
  outages: Incident[];
  state: 'up' | 'degraded' | 'down' | 'none';
}

/** The blocks of a bar, each with this monitor's outages. */
export function blocksOf(period: Period, bar: Bar, outages: Incident[]): Block[] {
  const size = PERIODS[period].hours * HOUR;
  return bar.up.map((up, i) => {
    const from = bar.from + i * size;
    const to = from + size;
    const during = outages.filter(
      (o) => Date.parse(o.from) < to && (o.to === null || Date.parse(o.to) > from),
    );
    const state = during.length ? 'down' : up === null ? 'none' : up < 1 ? 'degraded' : 'up';
    return { from, to, up, ms: bar.ms[i] ?? null, outages: during, state };
  });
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
