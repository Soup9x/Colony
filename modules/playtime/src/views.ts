import type { PlayedRow, Source } from './store.ts';
import { addDays, daysBetween, weekOf } from './days.ts';

/** What the widgets show, from minutes per day and game. */

export type Period = 'week' | '7days' | 'month' | 'all';

export interface Game {
  name: string;
  art: string | null;
  sources: Source[];
  minutes: number;
  /** All the time, also from before Colony counted. */
  ever: number | null;
}

export interface Common {
  /** `reading`: the first look is still going on. */
  state: 'setup' | 'reading' | 'ok';
  /** The first day Colony counted; null before that. */
  since: string | null;
  /** What to tell the reader: an account that can't be read, a module that is missing. */
  notes: string[];
}

export interface GamesData extends Common {
  period: Period;
  minutes: number;
  /** The same stretch of the period before; null when that wasn't counted from its start. */
  before: number | null;
  days: {
    day: string;
    minutes: number;
    ahead: boolean;
    top: { name: string; minutes: number }[];
  }[];
  games: Game[];
  /** Games left out of `games`. */
  more: number;
  /** Nothing was played in this period: `games` are the most played of all time. */
  fallback: boolean;
}

export interface WeeksData extends Common {
  /** The games with a color of their own, most played first. */
  series: string[];
  /** `parts`: minutes per series, then those of all other games. */
  weeks: { from: string; to: string; minutes: number; parts: number[]; counted: boolean }[];
  /** Over the weeks that were counted from start to end; null when there are none. */
  average: number | null;
}

const MAX_GAMES = 12;
export const SERIES = 5;

/** The same game has other names and ids elsewhere: "Halo™ Infinite" and "Halo Infinite". */
const clean = (name: string) => name.replace(/[™®©]/g, '').replace(/\s+/g, ' ').trim();
export const keyOf = (name: string) => clean(name).toLowerCase();

function byGame(rows: Omit<PlayedRow, 'day'>[]): Map<string, Game> {
  const games = new Map<string, Game>();
  for (const r of rows) {
    const key = keyOf(r.name);
    const g = games.get(key);
    if (!g)
      games.set(key, {
        name: clean(r.name),
        art: r.art,
        sources: [r.source],
        minutes: r.minutes,
        ever: null,
      });
    else {
      g.minutes += r.minutes;
      g.art ??= r.art;
      if (!g.sources.includes(r.source)) g.sources.push(r.source);
    }
  }
  return games;
}
const most = (a: { minutes: number; name: string }, b: { minutes: number; name: string }) =>
  b.minutes - a.minutes || a.name.localeCompare(b.name);
const sum = (rows: { minutes: number }[]) => rows.reduce((n, r) => n + r.minutes, 0);

/** The first day a view needs, with the period before it to compare with. */
export function rangeOf(period: Period, today: string, weekStart: number) {
  const from =
    period === 'week'
      ? weekOf(today, weekStart)
      : period === 'month'
        ? `${today.slice(0, 7)}-01`
        : addDays(today, -6);
  const previous = period === 'month' ? `${addDays(from, -1).slice(0, 7)}-01` : addDays(from, -7);
  const to =
    period === 'week'
      ? addDays(from, 6)
      : period === 'month'
        ? addDays(`${addDays(from, 31).slice(0, 7)}-01`, -1)
        : today;
  return { from, to, previous };
}

export function gamesView(
  common: Common,
  period: Period,
  rows: PlayedRow[],
  ever: Omit<PlayedRow, 'day'>[],
  today: string,
  weekStart: number,
): GamesData {
  const all = byGame(ever);
  const top = [...all.values()].sort(most);
  const lifetime = (fallback: boolean): GamesData => ({
    ...common,
    period,
    minutes: fallback ? 0 : sum(ever),
    before: null,
    days: [],
    games: top.slice(0, MAX_GAMES),
    more: Math.max(0, top.length - MAX_GAMES),
    fallback,
  });
  if (period === 'all') return lifetime(false);

  const { from, to, previous } = rangeOf(period, today, weekStart);
  const now = rows.filter((r) => r.day >= from);
  const days = Array.from({ length: daysBetween(from, to) + 1 }, (_, i) => {
    const day = addDays(from, i);
    const mine = now.filter((r) => r.day === day);
    return {
      day,
      minutes: sum(mine),
      ahead: day > today,
      top: [...byGame(mine).values()]
        .sort(most)
        .slice(0, 4)
        .map(({ name, minutes }) => ({ name, minutes })),
    };
  });
  // As far into the period before as this one is now, but not beyond its end.
  const until = addDays(previous, daysBetween(from, today));
  const before =
    common.since && common.since < previous
      ? sum(rows.filter((r) => r.day >= previous && r.day <= until && r.day < from))
      : null;
  if (!now.length) return { ...lifetime(true), before, days };
  const games = [...byGame(now)]
    .map(([key, g]) => ({ ...g, ever: all.get(key)?.minutes ?? null }))
    .sort(most);
  return {
    ...common,
    period,
    minutes: sum(now),
    before,
    days,
    games: games.slice(0, MAX_GAMES),
    more: Math.max(0, games.length - MAX_GAMES),
    fallback: false,
  };
}

export function weeksView(
  common: Common,
  count: number,
  rows: PlayedRow[],
  today: string,
  weekStart: number,
): WeeksData {
  const first = addDays(weekOf(today, weekStart), -7 * (count - 1));
  const shown = rows.filter((r) => r.day >= first);
  const top = [...byGame(shown)].sort(([, a], [, b]) => most(a, b)).slice(0, SERIES);
  const index = new Map(top.map(([key], i) => [key, i]));
  const weeks = Array.from({ length: count }, (_, i) => {
    const from = addDays(first, 7 * i);
    const to = addDays(from, 6);
    const mine = shown.filter((r) => r.day >= from && r.day <= to);
    const parts = Array.from({ length: top.length + 1 }, () => 0);
    for (const r of mine) parts[index.get(keyOf(r.name)) ?? top.length]! += r.minutes;
    return { from, to, minutes: sum(mine), parts, counted: !!common.since && common.since <= to };
  });
  const whole = weeks.filter((w) => common.since && common.since < w.from && w.to < today);
  return {
    ...common,
    series: top.map(([, g]) => g.name),
    weeks,
    average: whole.length ? Math.round(sum(whole) / whole.length) : null,
  };
}
