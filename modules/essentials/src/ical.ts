/**
 * Enough of iCalendar (RFC 5545) for an agenda: VEVENTs with DTSTART/DTEND/DURATION (UTC,
 * floating, TZID or all-day), SUMMARY, LOCATION, and the recurrences calendars commonly
 * export: RRULE FREQ=DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT, UNTIL, BYDAY (weekly,
 * and "2nd Tuesday"-style monthly), BYMONTHDAY; EXDATE; and moved/cancelled occurrences
 * (RECURRENCE-ID). Unknown parts are ignored rather than guessed at.
 */

export interface CalEvent {
  title: string;
  location: string | null;
  /** ISO instant; for all-day events, midnight UTC of the date. */
  start: string;
  end: string;
  allDay: boolean;
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

interface Stamp {
  /** Milliseconds since the epoch (all-day: midnight UTC of the date). */
  ms: number;
  allDay: boolean;
  /** For recurrences: the zone the wall-clock time is in (null = UTC or floating). */
  tz: string | null;
}

interface VEvent {
  uid: string;
  title: string;
  location: string | null;
  start: Stamp;
  durationMs: number;
  rrule: Record<string, string> | null;
  exdates: Set<number>;
  recurrenceId: number | null;
  cancelled: boolean;
}

const MAX_OCCURRENCES = 2000;
const DAY = 86_400_000;

function unfold(ics: string): string[] {
  return ics
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n');
}

function parseLine(line: string): Prop | null {
  // NAME;PARAM=a;PARAM="b:c":value
  // Each part can match in one way only (names have no "=", bare values no quote), so a
  // long malformed line can't make the match backtrack for seconds.
  const m = /^([A-Za-z0-9-]+)((?:;[^:;=]+=(?:"[^"]*"|[^":;]*))*):(.*)$/.exec(line);
  if (!m) return null;
  const params: Record<string, string> = {};
  for (const p of (m[2] ?? '').matchAll(/;([^=;]+)=("([^"]*)"|[^;]*)/g)) {
    params[p[1]!.toUpperCase()] = p[3] ?? p[2] ?? '';
  }
  return { name: m[1]!.toUpperCase(), params, value: m[3] ?? '' };
}

const unescape = (s: string) =>
  s.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));

/** One formatter per zone: making one costs far more than using it, and recurrences ask a lot. */
const formatters = new Map<string, Intl.DateTimeFormat | null>();
function formatterFor(zone: string): Intl.DateTimeFormat | null {
  let f = formatters.get(zone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      f = null; // unknown zone
    }
    if (formatters.size > 200) formatters.clear();
    formatters.set(zone, f);
  }
  return f;
}

/** UTC offset (ms) of `zone` at instant `ms`. */
function offsetOf(zone: string, ms: number): number {
  try {
    const f = formatterFor(zone);
    if (!f) return 0; // unknown zone: treat as UTC
    const parts = f.formatToParts(new Date(ms));
    const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const wall = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
    return wall - Math.floor(ms / 1000) * 1000;
  } catch {
    return 0; // unknown zone: treat as UTC
  }
}

/** Wall-clock time in `zone` → instant. */
function fromWall(wallMs: number, zone: string | null): number {
  if (!zone) return wallMs;
  const guess = wallMs - offsetOf(zone, wallMs);
  return wallMs - offsetOf(zone, guess);
}

function windowsZone(z: string): string | null {
  // Outlook sometimes sends Windows zone names; the common ones map to IANA.
  const map: Record<string, string> = {
    'W. Europe Standard Time': 'Europe/Berlin',
    'Romance Standard Time': 'Europe/Paris',
    'GMT Standard Time': 'Europe/London',
    'Central Europe Standard Time': 'Europe/Budapest',
    'Eastern Standard Time': 'America/New_York',
    'Central Standard Time': 'America/Chicago',
    'Mountain Standard Time': 'America/Denver',
    'Pacific Standard Time': 'America/Los_Angeles',
    'AUS Eastern Standard Time': 'Australia/Sydney',
    'Tokyo Standard Time': 'Asia/Tokyo',
  };
  return map[z] ?? null;
}

function zoneOf(tzid: string | undefined): string | null {
  if (!tzid) return null;
  const z = tzid.replace(/^\/[^/]*\//, ''); // "/mozilla.org/.../Europe/Oslo"
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: z });
    return z;
  } catch {
    return windowsZone(z);
  }
}

function parseStamp(p: Prop): Stamp | null {
  const v = p.value.trim();
  const d = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (d || p.params.VALUE === 'DATE') {
    if (!d) return null;
    return { ms: Date.UTC(+d[1]!, +d[2]! - 1, +d[3]!), allDay: true, tz: null };
  }
  const t = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!t) return null;
  const wall = Date.UTC(+t[1]!, +t[2]! - 1, +t[3]!, +t[4]!, +t[5]!, +t[6]!);
  if (t[7]) return { ms: wall, allDay: false, tz: null };
  const tz = zoneOf(p.params.TZID);
  return { ms: fromWall(wall, tz), allDay: false, tz };
}

function parseDuration(v: string): number {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    v.trim(),
  );
  if (!m) return 0;
  const [, sign, w, d, h, mi, s] = m;
  const ms =
    ((+(w ?? 0) * 7 + +(d ?? 0)) * 24 * 3600 + +(h ?? 0) * 3600 + +(mi ?? 0) * 60 + +(s ?? 0)) *
    1000;
  return sign === '-' ? -ms : ms;
}

function readEvents(lines: string[]): VEvent[] {
  const out: VEvent[] = [];
  let cur: Prop[] | null = null;
  let depth = 0;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      cur = [];
      depth = 0;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('BEGIN:'))
      depth++; // VALARM etc.
    else if (line.startsWith('END:') && line !== 'END:VEVENT') depth--;
    else if (line === 'END:VEVENT') {
      const ev = toEvent(cur);
      if (ev) out.push(ev);
      cur = null;
    } else if (depth === 0) {
      const p = parseLine(line);
      if (p) cur.push(p);
    }
  }
  return out;
}

function toEvent(props: Prop[]): VEvent | null {
  const get = (n: string) => props.find((p) => p.name === n);
  const startProp = get('DTSTART');
  const start = startProp && parseStamp(startProp);
  if (!start) return null;
  const endProp = get('DTEND');
  const end = endProp && parseStamp(endProp);
  const dur = get('DURATION');
  const durationMs = end
    ? Math.max(0, end.ms - start.ms)
    : dur
      ? parseDuration(dur.value)
      : start.allDay
        ? DAY
        : 0;
  const rr = get('RRULE');
  const rrule = rr
    ? Object.fromEntries(
        rr.value.split(';').map((kv) => {
          const [k = '', v = ''] = kv.split('=');
          return [k.toUpperCase(), v.toUpperCase()];
        }),
      )
    : null;
  const exdates = new Set<number>();
  for (const p of props.filter((x) => x.name === 'EXDATE')) {
    for (const v of p.value.split(',')) {
      const s = parseStamp({ ...p, value: v });
      if (s) exdates.add(s.ms);
    }
  }
  const rid = get('RECURRENCE-ID');
  return {
    uid: get('UID')?.value ?? '',
    title: unescape(get('SUMMARY')?.value ?? '').slice(0, 300) || '(no title)',
    location: get('LOCATION') ? unescape(get('LOCATION')!.value).slice(0, 300) || null : null,
    start,
    durationMs,
    rrule,
    exdates,
    recurrenceId: rid ? (parseStamp(rid)?.ms ?? null) : null,
    cancelled: get('STATUS')?.value.toUpperCase() === 'CANCELLED',
  };
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** Wall-clock parts of a stamp in its own zone (UTC for all-day/UTC/floating). */
function wallOf(s: Stamp): Date {
  return new Date(s.tz ? s.ms + offsetOf(s.tz, s.ms) : s.ms);
}

/**
 * Occurrence starts (instants) of a recurring event that end after `from` and start before
 * `until`. Earlier ones still count towards COUNT.
 */
function expand(ev: VEvent, from: number, until: number): number[] {
  const r = ev.rrule!;
  const freq = r.FREQ;
  const interval = Math.max(1, Number(r.INTERVAL) || 1);
  const count = r.COUNT ? Number(r.COUNT) : Infinity;
  const ruleUntil = r.UNTIL
    ? (parseStamp({ name: 'UNTIL', params: {}, value: r.UNTIL })?.ms ?? Infinity)
    : Infinity;
  const stop = Math.min(until, ruleUntil);
  const base = wallOf(ev.start);
  const [h, mi, s] = [base.getUTCHours(), base.getUTCMinutes(), base.getUTCSeconds()];
  const toInstant = (y: number, mo: number, d: number) =>
    ev.start.allDay ? Date.UTC(y, mo, d) : fromWall(Date.UTC(y, mo, d, h, mi, s), ev.start.tz);
  const byday = (r.BYDAY ?? '').split(',').filter(Boolean);
  const bymonthday = (r.BYMONTHDAY ?? '').split(',').filter(Boolean).map(Number);

  const out: number[] = [];
  let n = 0;
  const push = (t: number) => {
    if (t < ev.start.ms) return true;
    if (t > stop || n >= count) return false;
    n++;
    if (t + ev.durationMs >= from) out.push(t);
    return out.length < MAX_OCCURRENCES;
  };

  const y0 = base.getUTCFullYear();
  const m0 = base.getUTCMonth();
  const d0 = base.getUTCDate();
  // Without COUNT the occurrences before the window don't matter, so start a little before
  // it instead of walking every week since a ten-year-old event began. (With COUNT they do:
  // each one uses up the count.)
  let first = 0;
  if (count === Infinity) {
    const gap = from - ev.durationMs - ev.start.ms;
    const per = { DAILY: DAY, WEEKLY: 7 * DAY, MONTHLY: 31 * DAY, YEARLY: 366 * DAY }[freq ?? ''];
    if (per && gap > 0) first = Math.max(0, Math.floor(gap / (per * interval)) - 2);
  }
  for (let i = first; i < first + 50_000; i++) {
    let cont = true;
    if (freq === 'DAILY') {
      cont = push(toInstant(y0, m0, d0 + i * interval));
    } else if (freq === 'WEEKLY') {
      const days = byday.length
        ? byday.map((d) => WEEKDAYS.indexOf(d.slice(-2)))
        : [base.getUTCDay()];
      // The week (Sunday-based, close enough for agendas) of occurrence i.
      const weekStart = d0 - base.getUTCDay() + i * 7 * interval;
      for (const wd of [...new Set(days)].filter((x) => x >= 0).sort((a, b) => a - b)) {
        if (!(cont = push(toInstant(y0, m0, weekStart + wd)))) break;
      }
    } else if (freq === 'MONTHLY') {
      const y = y0 + Math.floor((m0 + i * interval) / 12);
      const mo = (m0 + i * interval) % 12;
      const daysIn = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
      let days: number[];
      if (byday.length) {
        days = byday.flatMap((spec) => {
          const m = /^([+-]?\d+)?([A-Z]{2})$/.exec(spec);
          if (!m) return [];
          const wd = WEEKDAYS.indexOf(m[2]!);
          const all: number[] = [];
          for (let d = 1; d <= daysIn; d++)
            if (new Date(Date.UTC(y, mo, d)).getUTCDay() === wd) all.push(d);
          if (!m[1]) return all;
          const k = Number(m[1]);
          const pick = k > 0 ? all[k - 1] : all[all.length + k];
          return pick ? [pick] : [];
        });
      } else {
        days = (bymonthday.length ? bymonthday : [d0]).map((d) => (d < 0 ? daysIn + d + 1 : d));
      }
      for (const d of [...new Set(days)]
        .filter((x) => x >= 1 && x <= daysIn)
        .sort((a, b) => a - b)) {
        if (!(cont = push(toInstant(y, mo, d)))) break;
      }
    } else if (freq === 'YEARLY') {
      const y = y0 + i * interval;
      // Feb 29 only in leap years.
      if (new Date(Date.UTC(y, m0, d0)).getUTCMonth() === m0) cont = push(toInstant(y, m0, d0));
    } else {
      return [ev.start.ms]; // HOURLY etc.: show the first one only
    }
    if (!cont) break;
  }
  return out;
}

/**
 * Events overlapping [from, to), sorted by start. `max` caps the result.
 */
export function parseCalendar(ics: string, from: number, to: number, max = 100): CalEvent[] {
  if (!/BEGIN:VCALENDAR/i.test(ics))
    throw new Error("That address didn't return an iCalendar file.");
  const events = readEvents(unfold(ics));
  const overrides = new Map<string, Map<number, VEvent>>();
  for (const e of events) {
    if (e.recurrenceId === null) continue;
    let m = overrides.get(e.uid);
    if (!m) overrides.set(e.uid, (m = new Map()));
    m.set(e.recurrenceId, e);
  }
  const out: CalEvent[] = [];
  const add = (e: VEvent, start: number) => {
    if (e.cancelled) return;
    const end = start + e.durationMs;
    if (end <= from && !(e.durationMs === 0 && start >= from)) return;
    if (start >= to) return;
    out.push({
      title: e.title,
      location: e.location,
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      allDay: e.start.allDay,
    });
  };
  for (const e of events) {
    if (e.recurrenceId !== null) {
      add(e, e.start.ms);
      continue;
    }
    if (!e.rrule) {
      add(e, e.start.ms);
      continue;
    }
    const moved = overrides.get(e.uid);
    for (const t of expand(e, from, to)) {
      if (e.exdates.has(t) || moved?.has(t)) continue;
      add(e, t);
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start)).slice(0, max);
}
