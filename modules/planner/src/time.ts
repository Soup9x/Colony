/**
 * Dates as people write them. A day is `YYYY-MM-DD` and a time `HH:MM`, on the clock of a time
 * zone: "9:00 every day" has to stay 9:00 when the clocks change, so only the very last step
 * (when does this fire, where does it go on the page) turns them into an instant.
 */

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');

export const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A day as a number, for arithmetic without time zones. */
export const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
export const dayOf = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
export const addDays = (day: string, n: number) => dayOf(dayNumber(day) + n);
/** 0 = Sunday. */
export const weekday = (day: string) => (((dayNumber(day) + 4) % 7) + 7) % 7;
export const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
/** A real day: not February 30. */
export const isDay = (s: unknown): s is string =>
  typeof s === 'string' && DAY_RE.test(s) && dayOf(dayNumber(s)) === s;
export const isTime = (s: unknown): s is string => typeof s === 'string' && TIME_RE.test(s);
export const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
export const timeOf = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/** Making a formatter costs far more than using it. */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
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
    formatters.set(zone, f);
  }
  return f;
}

export function isZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !zone) return false;
  try {
    formatter(zone);
    return true;
  } catch {
    return false;
  }
}

/** What the clock in `zone` shows at an instant. */
export function wallOf(ms: number, zone: string): { day: string; time: string } {
  const p: Record<string, string> = {};
  for (const { type, value } of formatter(zone).formatToParts(ms)) p[type] = value;
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

function offset(ms: number, zone: string): number {
  const p: Record<string, number> = {};
  for (const { type, value } of formatter(zone).formatToParts(ms)) p[type] = Number(value);
  const wall = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  return wall - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant a clock in `zone` shows this. A time that is skipped when the clocks go forward
 * moves by as much as they do (2:30 becomes 3:30); one that happens twice is the first.
 */
export function instantOf(day: string, time: string, zone: string): number {
  const wall = Date.parse(`${day}T${time}:00Z`);
  // The offsets on either side of any change near this time.
  const before = offset(wall - DAY_MS, zone);
  const after = offset(wall + DAY_MS, zone);
  for (const o of [before, after]) if (offset(wall - o, zone) === o) return wall - o;
  return wall - before;
}

/** `2026-12-25` or `2026-12-25T09:00`: which one of a repeating item is meant. */
export const occurrenceKey = (day: string, time: string | null) => (time ? `${day}T${time}` : day);
