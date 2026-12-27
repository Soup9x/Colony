/** Days as `YYYY-MM-DD` on the clock of Colony's time zone, and minutes spread over them. */

const DAY_MS = 86_400_000;
const MINUTE = 60_000;

const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
export const addDays = (day: string, n: number) =>
  new Date((dayNumber(day) + n) * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);
/** 0 = Sunday. */
const weekday = (day: string) => (dayNumber(day) + 4) % 7;
/** The first day of its week; `start` 0 is Sunday, 1 Monday. */
export const weekOf = (day: string, start: number) =>
  addDays(day, -((weekday(day) - start + 7) % 7));

const formatters = new Map<string, Intl.DateTimeFormat>();
function wall(ms: number, zone: string) {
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
    });
    formatters.set(zone, f);
  }
  const p: Record<string, string> = {};
  for (const { type, value } of f.formatToParts(ms)) p[type] = value;
  return {
    day: `${p.year}-${p.month}-${p.day}`,
    minutes: Number(p.hour) * 60 + Number(p.minute),
  };
}
export const dayOf = (ms: number, zone: string) => wall(ms, zone).day;

/**
 * On which days `minutes` were played that were added to a game's counter between two looks.
 * They end when the game was last played and are taken as one stretch, so one past midnight falls
 * on both days. After a longer gap (Colony was off) nobody knows, and they are spread evenly.
 */
export function spread(
  minutes: number,
  lastPlayed: number | null,
  lookedAt: number,
  now: number,
  zone: string,
): Map<string, number> {
  const out = new Map<string, number>();
  const end = Math.min(Math.max(lastPlayed ?? now, lookedAt), now);
  if (end - lookedAt > DAY_MS) {
    const first = dayOf(lookedAt, zone);
    const days = daysBetween(first, dayOf(end, zone)) + 1;
    for (let i = 0; i < days; i++) {
      const part = Math.floor((minutes * (i + 1)) / days) - Math.floor((minutes * i) / days);
      if (part) out.set(addDays(first, i), part);
    }
    return out;
  }
  let at = end;
  let left = minutes;
  while (left > 0) {
    const { day, minutes: today } = wall(at, zone);
    const part = Math.min(left, today);
    if (part) out.set(day, (out.get(day) ?? 0) + part);
    left -= part;
    // To the last minute of the day before.
    at -= (part + 1) * MINUTE;
  }
  return out;
}
