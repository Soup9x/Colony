import {
  addDays,
  dayNumber,
  daysInMonth,
  instantOf,
  isDay,
  wallOf,
  weekday,
  ymd,
} from './time.ts';

/**
 * Repeats, as the RRULE line calendars exchange (RFC 5545): what Colony's own form and Google
 * Calendar's can make. That's daily, weekly, monthly and yearly, with an interval, weekdays
 * (also "the 2nd Tuesday" and "the last Friday"), days of the month, and an end by date or
 * count. `parseRule` answers null for anything else, and the item then happens once.
 */

export type Freq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export interface Rule {
  freq: Freq;
  interval: number;
  /** Weekdays (0 = Sunday); `n` for the nth of the month, negative from its end. */
  byday: { wd: number; n: number }[];
  bymonthday: number[];
  count: number | null;
  /** Last day (inclusive), and for a time of day the last instant. */
  until: { day: string; ms: number | null } | null;
}

const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const FREQS = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];

export function parseRule(text: string): Rule | null {
  const parts = new Map<string, string>();
  for (const p of text.replace(/^RRULE:/i, '').split(';')) {
    const [k, v, more] = p.split('=');
    if (!k || !v || more !== undefined || parts.has(k.toUpperCase())) return null;
    parts.set(k.toUpperCase(), v.toUpperCase());
  }
  const take = (k: string) => {
    const v = parts.get(k);
    parts.delete(k);
    return v;
  };
  const freq = take('FREQ');
  if (!freq || !FREQS.includes(freq)) return null;
  const whole = (v: string | undefined) => (v && /^[1-9]\d{0,3}$/.test(v) ? Number(v) : null);
  const rawInterval = take('INTERVAL');
  const interval = rawInterval === undefined ? 1 : whole(rawInterval);
  const rawCount = take('COUNT');
  const count = rawCount === undefined ? null : whole(rawCount);
  if (interval === null || (rawCount !== undefined && count === null)) return null;

  let until: Rule['until'] = null;
  const u = take('UNTIL');
  if (u) {
    const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)Z?)?$/.exec(u);
    const day = m && `${m[1]}-${m[2]}-${m[3]}`;
    if (!isDay(day)) return null;
    until = { day, ms: m![4] ? Date.parse(`${day}T${m![4]}:${m![5]}:${m![6]}Z`) : null };
  }

  const byday: Rule['byday'] = [];
  for (const d of take('BYDAY')?.split(',') ?? []) {
    const m = /^([+-]?[1-5])?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d);
    if (!m) return null;
    byday.push({ wd: WD.indexOf(m[2]!), n: Number(m[1] ?? 0) });
  }
  const bymonthday: number[] = [];
  for (const d of take('BYMONTHDAY')?.split(',') ?? []) {
    const n = Number(d);
    if (!Number.isInteger(n) || n === 0 || Math.abs(n) > 31) return null;
    bymonthday.push(n);
  }
  // Weeks run from Monday unless it says otherwise, which only matters every other week.
  const wkst = take('WKST');
  if (wkst && wkst !== 'MO' && wkst !== 'SU') return null;
  if (wkst === 'SU' && interval > 1 && byday.some((b) => b.wd === 0) && byday.length > 1)
    return null;
  if (parts.size) return null;
  if (freq === 'YEARLY' && (byday.length || bymonthday.length)) return null;
  if (freq === 'WEEKLY' && (byday.some((b) => b.n) || bymonthday.length)) return null;
  if (freq === 'DAILY' && (byday.some((b) => b.n) || bymonthday.length)) return null;
  if (byday.length && bymonthday.length) return null;
  return { freq: freq as Freq, interval, byday, bymonthday, count, until };
}

export interface Repeating {
  day: string;
  time: string | null;
  tz: string;
  rrule: string | null;
}

/** No calendar needs more; it only stops a rule that never picks a day. */
const MAX_PERIODS = 20_000;
const LAST_DAY = '2200-01-01';

/** The days of one month a monthly rule picks, in order. */
function monthDays(rule: Rule, y: number, m: number, first: string): string[] {
  const len = daysInMonth(y, m);
  let days: number[];
  if (rule.byday.length) {
    const wd1 = weekday(ymd(y, m, 1));
    days = rule.byday.flatMap(({ wd, n }) => {
      const all: number[] = [];
      for (let d = 1 + ((wd - wd1 + 7) % 7); d <= len; d += 7) all.push(d);
      if (!n) return all;
      const one = n > 0 ? all[n - 1] : all[all.length + n];
      return one ? [one] : [];
    });
  } else {
    const wanted = rule.bymonthday.length ? rule.bymonthday : [Number(first.slice(8))];
    days = wanted.map((d) => (d < 0 ? len + 1 + d : d)).filter((d) => d >= 1 && d <= len);
  }
  return [...new Set(days)].sort((a, b) => a - b).map((d) => ymd(y, m, d));
}

/** The days a repeating item falls on from `from` on, in order. A single one is just its day. */
export function* daysFrom(item: Repeating, from: string): Generator<string> {
  const rule = item.rrule ? parseRule(item.rrule) : null;
  if (!rule) {
    if (item.day >= from) yield item.day;
    return;
  }
  const first = item.day;
  const y0 = Number(first.slice(0, 4));
  const m0 = Number(first.slice(5, 7));
  const d0 = Number(first.slice(8));
  const monday = addDays(first, -((weekday(first) + 6) % 7));
  // Without a count nothing before `from` matters: start close to it.
  let i = 0;
  if (rule.count === null && from > first) {
    const gap = dayNumber(from) - dayNumber(first);
    const per = { DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366 }[rule.freq];
    i = Math.max(0, Math.floor(gap / (per * rule.interval)) - 1);
  }
  let seen = 0;
  for (const end = i + MAX_PERIODS; i < end; i++) {
    const step = i * rule.interval;
    let days: string[];
    if (rule.freq === 'DAILY') {
      const day = addDays(first, step);
      days = !rule.byday.length || rule.byday.some((b) => b.wd === weekday(day)) ? [day] : [];
    } else if (rule.freq === 'WEEKLY') {
      const wds = rule.byday.length ? rule.byday.map((b) => b.wd) : [weekday(first)];
      days = [...new Set(wds.map((wd) => (wd + 6) % 7))]
        .sort((a, b) => a - b)
        .map((d) => addDays(monday, step * 7 + d));
    } else if (rule.freq === 'MONTHLY') {
      const m = m0 - 1 + step;
      days = monthDays(rule, y0 + Math.floor(m / 12), (m % 12) + 1, first);
    } else {
      // February 29 only happens in leap years, as in Google Calendar.
      days = d0 <= daysInMonth(y0 + step, m0) ? [ymd(y0 + step, m0, d0)] : [];
    }
    for (const day of days) {
      if (day < first) continue;
      if (day > LAST_DAY) return;
      if (rule.until) {
        if (rule.until.ms !== null && item.time) {
          if (instantOf(day, item.time, item.tz) > rule.until.ms) return;
        } else if (day > rule.until.day) return;
      }
      if (rule.count !== null && ++seen > rule.count) return;
      if (day >= from) yield day;
    }
  }
}

/** The end-by-date part of a rule: the whole of that day still counts. */
export function untilPart(day: string, time: string | null, tz: string): string {
  if (!time) return `UNTIL=${day.replaceAll('-', '')}`;
  const end = new Date(instantOf(day, '23:59', tz)).toISOString();
  return `UNTIL=${end.slice(0, 19).replace(/[-:]/g, '')}Z`;
}

/** The last day of a rule as the clock in `tz` has it, for the form. */
export function untilDay(rule: Rule, tz: string): string | null {
  if (!rule.until) return null;
  return rule.until.ms === null ? rule.until.day : wallOf(rule.until.ms, tz).day;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const NTH: Record<number, string> = {
  1: 'first',
  2: 'second',
  3: 'third',
  4: 'fourth',
  5: 'fifth',
  '-1': 'last',
};

/** "Every 2 weeks on Monday and Thursday". */
export function describeRule(text: string | null): string {
  if (!text) return '';
  const r = parseRule(text);
  if (!r) return 'Repeats in a way Colony can’t show';
  const unit = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' }[r.freq];
  const every = r.interval === 1 ? `Every ${unit}` : `Every ${r.interval} ${unit}s`;
  const list = (xs: string[]) =>
    xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
  const wds = r.byday.map((b) => b.wd).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  let out = every;
  if (r.freq === 'WEEKLY' || r.freq === 'DAILY') {
    if (wds.join() === '1,2,3,4,5' && r.interval === 1) out = 'Every weekday';
    else if (wds.length === 1 && r.interval === 1) out = `Every ${DAYS[wds[0]!]}`;
    else if (wds.length) out += ` on ${list(wds.map((d) => DAYS[d]!))}`;
  } else if (r.byday.length) {
    out += ` on ${list(r.byday.map((b) => (b.n ? `the ${NTH[b.n] ?? `${b.n}.`} ${DAYS[b.wd]}` : `every ${DAYS[b.wd]}`)))}`;
  } else if (r.bymonthday.length) {
    out += ` on ${list(r.bymonthday.map((d) => (d === -1 ? 'the last day' : `day ${d}`)))}`;
  }
  if (r.count) out += `, ${r.count} times`;
  return out;
}
