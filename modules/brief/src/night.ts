import type { AttentionEntry, AttentionList } from '@colony/sdk';

/**
 * What broke and was fixed while nobody looked. Colony only knows what is wrong now, so the
 * brief keeps a log of when each problem came and went.
 */

export interface Logged {
  key: string;
  title: string;
  source: string;
  severity: 'warning' | 'critical';
  href?: string;
  /** Null: it was there before the log began. */
  from: number | null;
  /** Null: still wrong. */
  to: number | null;
}

/** Back within this time, it wasn't fixed. */
export const AGAIN_MS = 10 * 60_000;
/** Fixed faster than this isn't news: restarts look like that. */
export const BLIP_MS = 3 * 60_000;
const KEEP_MS = 36 * 3_600_000;
const MAX = 300;

const sinceOf = (i: AttentionEntry) => {
  const at = i.since ? Date.parse(i.since) : NaN;
  return Number.isNaN(at) ? null : at;
};

/** The log after a look at the list. `first`: there was no log yet. */
export function follow(log: Logged[], list: AttentionList, now: number, first: boolean): Logged[] {
  const there = new Map(list.items.map((i) => [i.key, i]));
  const unsure = new Set(list.unchecked);
  const out: Logged[] = [];
  for (const l of log) {
    const i = there.get(l.key);
    const same = i && (l.to === null || now - l.to < AGAIN_MS);
    if (same) {
      there.delete(l.key);
      out.push({ ...l, title: i.title, severity: i.severity, to: null });
    } else if (l.to === null) {
      // Gone, unless whoever reports it didn't answer or the list was cut.
      const known = !list.more && !unsure.has(l.source);
      out.push(known ? { ...l, to: now } : l);
    } else if (now - l.to < KEEP_MS) out.push(l);
  }
  for (const i of there.values())
    out.push({
      key: i.key,
      title: i.title,
      source: i.source,
      severity: i.severity,
      ...(i.href ? { href: i.href } : {}),
      from: sinceOf(i) ?? (first ? null : now),
      to: null,
    });
  // The newest are at the end.
  return out.slice(-MAX);
}

export interface Problem {
  key: string;
  title: string;
  source: string;
  severity: 'warning' | 'critical';
  href?: string;
  from: number | null;
}
export interface Fixed {
  key: string;
  title: string;
  source: string;
  from: number;
  to: number;
  times: number;
}
export interface Night {
  /** When the night began. */
  since: number;
  /** Still wrong, since the night began. */
  fresh: Problem[];
  fixed: Fixed[];
  /** Still wrong, from before. */
  older: Problem[];
  unchecked: string[];
}

export function nightOf(
  log: Logged[],
  list: AttentionList,
  since: number,
  hidden: ReadonlySet<string>,
): Night {
  const from = new Map(log.filter((l) => l.to === null).map((l) => [l.key, l.from]));
  const now: Problem[] = list.items
    .filter((i) => !hidden.has(i.key))
    .map(({ key, title, source, severity, href }) => ({
      key,
      title,
      source,
      severity,
      ...(href ? { href } : {}),
      from: from.get(key) ?? null,
    }));
  const fresh = now.filter((p) => p.from !== null && p.from >= since);

  const fixed = new Map<string, Fixed>();
  for (const l of log) {
    if (l.to === null || l.to < since || hidden.has(l.key)) continue;
    // Wrong again: that says it.
    if (now.some((p) => p.key === l.key)) continue;
    const start = l.from ?? since;
    if (l.to - start < BLIP_MS) continue;
    const had = fixed.get(l.key);
    fixed.set(l.key, {
      key: l.key,
      title: l.title,
      source: l.source,
      from: Math.min(start, had?.from ?? start),
      to: Math.max(l.to, had?.to ?? l.to),
      times: (had?.times ?? 0) + 1,
    });
  }
  return {
    since,
    fresh,
    fixed: [...fixed.values()].sort((a, b) => b.to - a.to),
    older: now.filter((p) => !fresh.includes(p)),
    unchecked: list.unchecked,
  };
}

/** The latest moment a clock in `zone` showed `start` ("22:00"). */
export function nightStart(now: number, start: string, zone: string): number {
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const at = minutes(start);
  const minute = Math.floor(now / 60_000) * 60_000;
  const back = (((minutes(clock.format(minute)) - at) % 1440) + 1440) % 1440;
  const guess = minute - back * 60_000;
  // When the clocks changed in between, it's an hour off.
  const off = minutes(clock.format(guess)) - at;
  const shift = off > 720 ? off - 1440 : off < -720 ? off + 1440 : off;
  return Math.min(now, guess - shift * 60_000);
}
