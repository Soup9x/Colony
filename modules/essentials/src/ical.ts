/**
 * Enough of iCalendar (RFC 5545) for an agenda: VEVENTs with DTSTART/DTEND/DURATION (UTC,
 * floating, TZID or all-day), SUMMARY, LOCATION, and the recurrences calendars commonly
 * export: RRULE FREQ=DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT, UNTIL, WKST, BYDAY
 * (also "2nd Tuesday" and "last Friday"), BYMONTHDAY, BYMONTH and BYSETPOS; EXDATE; and
 * moved/cancelled occurrences (RECURRENCE-ID). A rule with a part this doesn't know (BYWEEKNO,
 * BYYEARDAY, BYHOUR, FREQ=HOURLY, …) shows its first occurrence only: one right date rather
 * than many wrong ones.
 *
 * Times without a zone ("floating") and times in a zone this can't place are read in the
 * zone the caller gives (Colony's configured one), or UTC without it.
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
  /** For recurrences: the zone the wall-clock time is in (null = UTC). */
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

/**
 * Outlook and Exchange send Windows zone names; the common ones, with the IANA zone that
 * CLDR's windowsZones list gives as each one's default (under names every ICU knows).
 */
const WINDOWS_ZONES: Record<string, string> = {
  'dateline standard time': 'Etc/GMT+12',
  'hawaiian standard time': 'Pacific/Honolulu',
  'alaskan standard time': 'America/Anchorage',
  'pacific standard time': 'America/Los_Angeles',
  'pacific standard time (mexico)': 'America/Tijuana',
  'us mountain standard time': 'America/Phoenix',
  'mountain standard time': 'America/Denver',
  'mountain standard time (mexico)': 'America/Mazatlan',
  'central standard time': 'America/Chicago',
  'central standard time (mexico)': 'America/Mexico_City',
  'canada central standard time': 'America/Regina',
  'central america standard time': 'America/Guatemala',
  'eastern standard time': 'America/New_York',
  'us eastern standard time': 'America/Indiana/Indianapolis',
  'sa pacific standard time': 'America/Bogota',
  'venezuela standard time': 'America/Caracas',
  'atlantic standard time': 'America/Halifax',
  'sa western standard time': 'America/La_Paz',
  'pacific sa standard time': 'America/Santiago',
  'newfoundland standard time': 'America/St_Johns',
  'e. south america standard time': 'America/Sao_Paulo',
  'argentina standard time': 'America/Argentina/Buenos_Aires',
  'sa eastern standard time': 'America/Cayenne',
  'greenland standard time': 'America/Godthab',
  'montevideo standard time': 'America/Montevideo',
  'azores standard time': 'Atlantic/Azores',
  'cape verde standard time': 'Atlantic/Cape_Verde',
  utc: 'UTC',
  'coordinated universal time': 'UTC',
  'gmt standard time': 'Europe/London',
  'greenwich standard time': 'Atlantic/Reykjavik',
  'morocco standard time': 'Africa/Casablanca',
  'w. europe standard time': 'Europe/Berlin',
  'central europe standard time': 'Europe/Budapest',
  'central european standard time': 'Europe/Warsaw',
  'romance standard time': 'Europe/Paris',
  'w. central africa standard time': 'Africa/Lagos',
  'gtb standard time': 'Europe/Bucharest',
  'fle standard time': 'Europe/Kiev',
  'e. europe standard time': 'Europe/Chisinau',
  'egypt standard time': 'Africa/Cairo',
  'south africa standard time': 'Africa/Johannesburg',
  'israel standard time': 'Asia/Jerusalem',
  'jordan standard time': 'Asia/Amman',
  'middle east standard time': 'Asia/Beirut',
  'turkey standard time': 'Europe/Istanbul',
  'arabic standard time': 'Asia/Baghdad',
  'arab standard time': 'Asia/Riyadh',
  'e. africa standard time': 'Africa/Nairobi',
  'belarus standard time': 'Europe/Minsk',
  'russian standard time': 'Europe/Moscow',
  'iran standard time': 'Asia/Tehran',
  'arabian standard time': 'Asia/Dubai',
  'azerbaijan standard time': 'Asia/Baku',
  'georgian standard time': 'Asia/Tbilisi',
  'caucasus standard time': 'Asia/Yerevan',
  'afghanistan standard time': 'Asia/Kabul',
  'west asia standard time': 'Asia/Tashkent',
  'pakistan standard time': 'Asia/Karachi',
  'ekaterinburg standard time': 'Asia/Yekaterinburg',
  'india standard time': 'Asia/Kolkata',
  'sri lanka standard time': 'Asia/Colombo',
  'nepal standard time': 'Asia/Kathmandu',
  'central asia standard time': 'Asia/Almaty',
  'bangladesh standard time': 'Asia/Dhaka',
  'myanmar standard time': 'Asia/Yangon',
  'se asia standard time': 'Asia/Bangkok',
  'n. central asia standard time': 'Asia/Novosibirsk',
  'china standard time': 'Asia/Shanghai',
  'singapore standard time': 'Asia/Singapore',
  'w. australia standard time': 'Australia/Perth',
  'taipei standard time': 'Asia/Taipei',
  'tokyo standard time': 'Asia/Tokyo',
  'korea standard time': 'Asia/Seoul',
  'cen. australia standard time': 'Australia/Adelaide',
  'aus central standard time': 'Australia/Darwin',
  'e. australia standard time': 'Australia/Brisbane',
  'aus eastern standard time': 'Australia/Sydney',
  'tasmania standard time': 'Australia/Hobart',
  'west pacific standard time': 'Pacific/Port_Moresby',
  'vladivostok standard time': 'Asia/Vladivostok',
  'central pacific standard time': 'Pacific/Guadalcanal',
  'new zealand standard time': 'Pacific/Auckland',
  'fiji standard time': 'Pacific/Fiji',
  'tonga standard time': 'Pacific/Tongatapu',
  'samoa standard time': 'Pacific/Apia',
};

/** The IANA zone a TZID names, or undefined when it can't be placed. */
function zoneOf(tzid: string): string | undefined {
  const z = tzid.trim().replace(/^\/[^/]*\//, ''); // "/mozilla.org/.../Europe/Oslo"
  if (formatterFor(z)) return z;
  const win = WINDOWS_ZONES[z.toLowerCase()];
  return win && formatterFor(win) ? win : undefined;
}

/**
 * `floating` is the zone for times that name none (or one this can't place); null = UTC.
 */
function parseStamp(p: Prop, floating: string | null): Stamp | null {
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
  const tz = (p.params.TZID ? zoneOf(p.params.TZID) : undefined) ?? floating;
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

function readEvents(lines: string[], floating: string | null): VEvent[] {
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
      const ev = toEvent(cur, floating);
      if (ev) out.push(ev);
      cur = null;
    } else if (depth === 0) {
      const p = parseLine(line);
      if (p) cur.push(p);
    }
  }
  return out;
}

function toEvent(props: Prop[], floating: string | null): VEvent | null {
  const get = (n: string) => props.find((p) => p.name === n);
  const startProp = get('DTSTART');
  const start = startProp && parseStamp(startProp, floating);
  if (!start) return null;
  const endProp = get('DTEND');
  const end = endProp && parseStamp(endProp, floating);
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
      const s = parseStamp({ ...p, value: v }, floating);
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
    recurrenceId: rid ? (parseStamp(rid, floating)?.ms ?? null) : null,
    cancelled: get('STATUS')?.value.toUpperCase() === 'CANCELLED',
  };
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** Wall-clock parts of a stamp in its own zone (UTC for all-day and UTC times). */
function wallOf(s: Stamp): Date {
  return new Date(s.tz ? s.ms + offsetOf(s.tz, s.ms) : s.ms);
}

/** The rule parts `expand` reads. A rule with any other shows its first occurrence only. */
const RULE_PARTS = new Set([
  'FREQ',
  'INTERVAL',
  'COUNT',
  'UNTIL',
  'WKST',
  'BYDAY',
  'BYMONTHDAY',
  'BYMONTH',
  'BYSETPOS',
]);

type Ymd = [y: number, mo: number, d: number];

const ints = (v: string | undefined) => (v ?? '').split(',').filter(Boolean).map(Number);
const daysInMonth = (y: number, mo: number) => new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
const weekdayOf = (y: number, mo: number, d: number) => new Date(Date.UTC(y, mo, d)).getUTCDay();
/** The k-th (1 = first, -1 = last) of a list, or all of it without k. */
const nth = <T>(all: T[], k: number | null): T[] => {
  if (k === null) return all;
  const pick = k > 0 ? all[k - 1] : all[all.length + k];
  return pick === undefined ? [] : [pick];
};

interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count: number;
  /** Raw UNTIL value. */
  until: string | undefined;
  wkst: number;
  byday: { wd: number; k: number | null }[];
  bymonthday: number[];
  /** 0-based. */
  bymonth: number[];
  bysetpos: number[];
}

/** The rule, or null when it has a part (or a value) this can't expand faithfully. */
function readRule(r: Record<string, string>): Rule | null {
  const freq = r.FREQ;
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;
  for (const k of Object.keys(r)) if (k && !RULE_PARTS.has(k) && !k.startsWith('X-')) return null;
  const byday: Rule['byday'] = [];
  for (const spec of (r.BYDAY ?? '').split(',').filter(Boolean)) {
    const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(spec.trim());
    if (!m) return null;
    const k = m[1] ? Number(m[1]) : null;
    // "2nd Tuesday" means something only within a month or a year.
    if (k !== null && (k === 0 || freq === 'DAILY' || freq === 'WEEKLY')) return null;
    byday.push({ wd: WEEKDAYS.indexOf(m[2]!), k });
  }
  const bymonthday = ints(r.BYMONTHDAY);
  const months = ints(r.BYMONTH);
  const bysetpos = ints(r.BYSETPOS);
  const whole = (xs: number[], max: number, negative: boolean) =>
    xs.every((x) => Number.isInteger(x) && x !== 0 && Math.abs(x) <= max && (negative || x > 0));
  if (!whole(bymonthday, 31, true) || !whole(months, 12, false) || !whole(bysetpos, 366, true))
    return null;
  // A position within a day's one occurrence would mean nothing.
  if (bysetpos.length && freq === 'DAILY') return null;
  const interval = r.INTERVAL === undefined ? 1 : Number(r.INTERVAL);
  const count = r.COUNT === undefined ? Infinity : Number(r.COUNT);
  if (!Number.isInteger(interval) || interval < 1) return null;
  if (count !== Infinity && (!Number.isInteger(count) || count < 1)) return null;
  const wkst = r.WKST === undefined ? 1 : WEEKDAYS.indexOf(r.WKST);
  if (wkst < 0) return null;
  return {
    freq,
    interval,
    count,
    until: r.UNTIL,
    wkst,
    byday,
    bymonthday,
    bymonth: months.map((m) => m - 1),
    bysetpos,
  };
}

/**
 * Occurrence starts (instants) of a recurring event that end after `from` and start before
 * `until`. Earlier ones still count towards COUNT.
 */
function expand(ev: VEvent, from: number, until: number): number[] {
  const rule = readRule(ev.rrule!);
  if (!rule) return [ev.start.ms];
  const { freq, interval, count, byday, bymonthday, bymonth, bysetpos } = rule;
  const base = wallOf(ev.start);
  const [h, mi, s] = [base.getUTCHours(), base.getUTCMinutes(), base.getUTCSeconds()];
  const toInstant = (y: number, mo: number, d: number) =>
    ev.start.allDay ? Date.UTC(y, mo, d) : fromWall(Date.UTC(y, mo, d, h, mi, s), ev.start.tz);

  let ruleUntil = Infinity;
  if (rule.until !== undefined) {
    const u = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(rule.until.trim());
    if (!u) return [ev.start.ms];
    const [y, mo, d] = [+u[1]!, +u[2]! - 1, +u[3]!];
    if (u[4] === undefined)
      // A date: that whole day, in the event's zone.
      ruleUntil = ev.start.allDay
        ? Date.UTC(y, mo, d)
        : fromWall(Date.UTC(y, mo, d, 23, 59, 59), ev.start.tz);
    else {
      const wall = Date.UTC(y, mo, d, +u[4], +u[5]!, +u[6]!);
      ruleUntil = u[7] || ev.start.allDay ? wall : fromWall(wall, ev.start.tz);
    }
  }
  const stop = Math.min(until, ruleUntil);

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

  const monthOk = (mo: number) => !bymonth.length || bymonth.includes(mo);
  const monthDayOk = (y: number, mo: number, d: number) => {
    if (!bymonthday.length) return true;
    const len = daysInMonth(y, mo);
    return bymonthday.some((x) => (x < 0 ? len + x + 1 : x) === d);
  };
  const weekdayOk = (wd: number) => !byday.length || byday.some((b) => b.wd === wd);
  /** The days of a month the rule picks (`fallback`: the day when it names none). */
  const daysOfMonth = (y: number, mo: number, fallback: number): number[] => {
    const len = daysInMonth(y, mo);
    if (byday.length) {
      const first = weekdayOf(y, mo, 1);
      return byday
        .flatMap(({ wd, k }) => {
          const all: number[] = [];
          for (let d = 1 + ((wd - first + 7) % 7); d <= len; d += 7) all.push(d);
          return nth(all, k);
        })
        .filter((d) => monthDayOk(y, mo, d));
    }
    if (bymonthday.length) return bymonthday.map((d) => (d < 0 ? len + d + 1 : d));
    return [fallback];
  };
  /** Real dates only (no Feb 30), each once, in order. */
  const tidy = (dates: Ymd[]): Ymd[] => {
    const seen = new Set<number>();
    return dates
      .filter(([y, mo, d]) => d >= 1 && d <= daysInMonth(y, mo))
      .map((x) => [Date.UTC(...x), x] as const)
      .filter(([t]) => !seen.has(t) && !!seen.add(t))
      .sort((a, b) => a[0] - b[0])
      .map(([, x]) => x);
  };

  // Without COUNT the occurrences before the window don't matter, so start a little before
  // it instead of walking every week since a ten-year-old event began. (With COUNT they do:
  // each one uses up the count.)
  let first = 0;
  if (count === Infinity) {
    const gap = from - ev.durationMs - ev.start.ms;
    const per = { DAILY: DAY, WEEKLY: 7 * DAY, MONTHLY: 31 * DAY, YEARLY: 366 * DAY }[freq];
    if (gap > 0) first = Math.max(0, Math.floor(gap / (per * interval)) - 2);
  }
  for (let i = first; i < first + 50_000; i++) {
    /** The first day of period i, and the dates the rule picks in it. */
    let period: Ymd;
    let dates: Ymd[];
    if (freq === 'DAILY') {
      const day = new Date(Date.UTC(y0, m0, d0 + i * interval));
      period = [day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()];
      dates =
        monthOk(period[1]) && monthDayOk(...period) && weekdayOk(day.getUTCDay()) ? [period] : [];
    } else if (freq === 'WEEKLY') {
      // The week of occurrence i, starting on WKST (Monday unless the rule says otherwise).
      const weekStart = d0 - ((base.getUTCDay() - rule.wkst + 7) % 7) + i * 7 * interval;
      const start = new Date(Date.UTC(y0, m0, weekStart));
      period = [start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()];
      const days = byday.length ? byday.map((b) => b.wd) : [base.getUTCDay()];
      dates = days
        .map((wd) => {
          const day = new Date(Date.UTC(y0, m0, weekStart + ((wd - rule.wkst + 7) % 7)));
          return [day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()] as Ymd;
        })
        .filter(([y, mo, d]) => monthOk(mo) && monthDayOk(y, mo, d));
    } else if (freq === 'MONTHLY') {
      const y = y0 + Math.floor((m0 + i * interval) / 12);
      const mo = (m0 + i * interval) % 12;
      period = [y, mo, 1];
      dates = monthOk(mo) ? daysOfMonth(y, mo, d0).map((d): Ymd => [y, mo, d]) : [];
    } else {
      const y = y0 + i * interval;
      period = [y, 0, 1];
      if (byday.length && !bymonth.length) {
        // "The 20th Monday of the year", or every Monday of it.
        const jan1 = weekdayOf(y, 0, 1);
        const len = 337 + daysInMonth(y, 1); // 365 or 366
        dates = byday.flatMap(({ wd, k }) => {
          const all: Ymd[] = [];
          for (let d = 1 + ((wd - jan1 + 7) % 7); d <= len; d += 7) {
            const day = new Date(Date.UTC(y, 0, d));
            all.push([y, day.getUTCMonth(), day.getUTCDate()]);
          }
          return nth(all, k).filter((x) => monthDayOk(...x));
        });
      } else {
        const months = bymonth.length
          ? bymonth
          : bymonthday.length
            ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
            : [m0];
        dates = months.flatMap((mo) => daysOfMonth(y, mo, d0).map((d): Ymd => [y, mo, d]));
      }
    }
    dates = tidy(dates);
    if (bysetpos.length) dates = tidy(bysetpos.flatMap((k) => nth(dates, k)));
    let cont = true;
    for (const x of dates) if (!(cont = push(toInstant(...x)))) break;
    // A period that picks nothing (BYMONTH=6 in winter) still has to end the walk.
    if (!cont || toInstant(...period) > stop) break;
  }
  return out;
}

export interface CalendarOptions {
  /** How many events to return at most. Default 100. */
  max?: number;
  /**
   * IANA zone for times that name none ("floating" ones, meant as wall-clock time wherever
   * the reader is) or one this can't place. Default UTC.
   */
  zone?: string | null;
}

/**
 * Events overlapping [from, to), sorted by start. The fourth argument is the options, or
 * just `max`.
 */
export function parseCalendar(
  ics: string,
  from: number,
  to: number,
  options: number | CalendarOptions = {},
): CalEvent[] {
  const { max = 100, zone = null } = typeof options === 'number' ? { max: options } : options;
  const floating = zone && formatterFor(zone) ? zone : null;
  if (!/BEGIN:VCALENDAR/i.test(ics))
    throw new Error("That address didn't return an iCalendar file.");
  const events = readEvents(unfold(ics), floating);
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
