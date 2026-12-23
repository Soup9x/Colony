import type { Brief, Task } from './backend.ts';

/** The day in words: pure, so that it can be tested without a browser. */

export interface Clock {
  /** "9:30 AM" */
  time(at: number): string;
  /** The hour of the day on Colony's clock, 0 to 23. */
  hour(at: number): number;
  /** The day on Colony's clock, `YYYY-MM-DD`. */
  day(at: number): string;
}

export function greeting(now: number, clock: Clock, name: string | null): string {
  const h = clock.hour(now);
  const hello =
    h >= 4 && h < 12 ? 'Good morning' : h >= 12 && h < 17 ? 'Good afternoon' : 'Good evening';
  if (!name) return hello;
  // User names are often all lower case; a name isn't.
  const nice = name === name.toLowerCase() ? name.charAt(0).toUpperCase() + name.slice(1) : name;
  return `${hello}, ${nice}`;
}

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const isOverdue = (t: Task, today: string, now: number) =>
  (!!t.day && t.day < today) || (!!t.time && t.due !== null && t.due < now);

const WET = new Set(['drizzle', 'rain', 'snow', 'storm']);
/** From when it will rain or snow today, if it doesn't already. */
export function wetFrom(b: Brief, clock: Clock): { at: number; what: string } | null {
  const w = b.weather;
  if (!w || WET.has(w.sky)) return null;
  const today = clock.day(b.now);
  const hour = w.hours.find(
    (h) => h.at > b.now && clock.day(h.at) === today && WET.has(h.sky) && (h.rain ?? 100) >= 50,
  );
  if (!hour) return null;
  const what = { snow: 'Snow', storm: 'Thunderstorms' }[hour.sky as string] ?? 'Rain';
  return { at: hour.at, what };
}

function calendar(b: Brief, clock: Clock): string | null {
  const d = b.day;
  if (!d) return null;
  const left = d.events.filter((e) => e.time && e.end > b.now);
  const first = left.find((e) => e.start > b.now) ?? left[0];
  if (first) {
    const more = left.filter((e) => e.start >= first.start && e !== first).length;
    const when =
      first.start <= b.now ? `until ${clock.time(first.end)}` : `at ${clock.time(first.start)}`;
    return `${first.title} ${when}${more ? `, then ${more} more` : ''}.`;
  }
  const next = d.tomorrow.find((e) => e.time);
  const rest = next ? ` Tomorrow starts with ${next.title} at ${clock.time(next.start)}.` : '';
  const whole = d.events.find((e) => !e.time);
  if (whole) return `Today: ${whole.title}.${rest}`;
  // Tomorrow is only worth a word when today is over.
  return d.events.length ? `Nothing more today.${rest}` : 'Nothing on your calendar today.';
}

/** The day in at most three sentences, what matters most first. */
export function summary(b: Brief, clock: Clock, show: { calendar: boolean; todos: boolean }) {
  const out: (string | null)[] = [];
  const fresh = b.night?.fresh ?? [];
  if (fresh.length === 1) out.push(`${fresh[0]!.title}.`);
  else if (fresh.length) out.push(`${fresh.length} things broke overnight.`);
  if (show.calendar) out.push(calendar(b, clock));
  const wet = wetFrom(b, clock);
  if (wet) out.push(`${wet.what} likely from ${clock.time(wet.at)}.`);
  if (b.car?.fuel?.low)
    out.push(
      `The car needs gas${b.car.range ? `: ${b.car.range.value} ${b.car.range.unit} left` : ''}.`,
    );
  if (show.todos && b.day?.tasks.length)
    out.push(`${count(b.day.tasks.length, 'to-do')} for today.`);
  if (b.night && !fresh.length && !b.night.unchecked.length) out.push('A quiet night.');
  return out
    .filter((s) => s !== null)
    .slice(0, 3)
    .join(' ');
}
