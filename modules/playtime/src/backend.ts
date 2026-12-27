import { defineModule, type Json, type Sdk } from '@colony/sdk';
import { addDays, dayOf, weekOf } from './days.ts';
import {
  accounts,
  allTime,
  playedSince,
  record,
  type PlayedRow,
  type Reading,
  type Source,
} from './store.ts';
import { gamesView, rangeOf, weeksView, type Common, type Period } from './views.ts';

/**
 * Playtime: the Steam and Xbox modules say how long each game was played in all; this module
 * looks every 15 minutes and keeps what was added, per day. It has no connection of its own.
 */

const NAMES: Record<Source, string> = { steam: 'Steam', xbox: 'Xbox' };
const SOURCES = Object.keys(NAMES) as Source[];
/** The other modules may still be starting. */
const FIRST_MS = 10_000;
/** With nothing connected yet, how often an open board looks again. */
const RETRY_MS = 60_000;

/** How the last look went, per source. `missing`: no module provides it. */
type Look = { state: 'missing' | 'none' | 'ok' } | { state: 'problem'; problems: string[] };
let looks: Partial<Record<Source, Look>> = {};
let lookedAt = 0;
let looking: Promise<void> | null = null;
let first: ReturnType<typeof setTimeout> | undefined;

const zoneOf = (sdk: Sdk) => sdk.format.prefs?.timezone || 'UTC';
/** Weeks start on Sunday where dates start with the month. */
const weekStart = (sdk: Sdk) => (sdk.format.prefs?.dateFormat === 'MM/DD/YYYY' ? 0 : 1);

async function lookAt(sdk: Sdk, source: Source): Promise<Look> {
  let found: Reading[];
  try {
    found = (await sdk.services.call<{ accounts: Reading[] }>(`${source}-playtime@1`, 'read'))
      .accounts;
  } catch (err) {
    if ((err as { code?: string }).code === 'ERR_NO_PROVIDER') return { state: 'missing' };
    return { state: 'problem', problems: [`${NAMES[source]}: ${(err as Error).message}`] };
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const r of found) {
    if (r.id === null) {
      problems.push(`${NAMES[source]}: ${r.problem ?? 'no answer'}`);
      continue;
    }
    // Two integrations for the same account.
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    await record(sdk, source, { ...r, id: r.id }, Date.now(), zoneOf(sdk));
  }
  if (problems.length) return { state: 'problem', problems };
  return { state: found.length ? 'ok' : 'none' };
}

/** One look at a time: each builds on the last. */
function look(sdk: Sdk): Promise<void> {
  looking ??= Promise.all(
    SOURCES.map(async (source) => {
      try {
        looks[source] = await lookAt(sdk, source);
      } catch (err) {
        sdk.log.warn(`${NAMES[source]}: ${(err as Error).message}`);
        looks[source] = {
          state: 'problem',
          problems: [`${NAMES[source]}: the hours couldn’t be saved.`],
        };
      }
    }),
  )
    .then(() => void (lookedAt = Date.now()))
    .finally(() => (looking = null));
  return looking;
}

async function common(sdk: Sdk, sources: Source[]): Promise<Common> {
  const known = (await accounts(sdk)).filter((a) => sources.includes(a.source));
  if (!known.length && Date.now() - lookedAt > RETRY_MS) void look(sdk);
  const notes = sources.flatMap((s) => {
    const l = looks[s];
    if (l?.state === 'problem') return l.problems;
    // It gave hours before, and now nothing.
    if (l && l.state !== 'ok' && known.some((a) => a.source === s))
      return [`${NAMES[s]} isn’t connected, so its hours aren’t counted right now.`];
    return [];
  });
  return {
    state: known.length ? 'ok' : lookedAt ? 'setup' : 'reading',
    since: known.length ? dayOf(Math.min(...known.map((a) => a.since)), zoneOf(sdk)) : null,
    notes,
  };
}

const sourcesOf = (options: Record<string, Json>) =>
  SOURCES.filter((s) =>
    options.source !== 'steam' && options.source !== 'xbox' ? true : s === options.source,
  );
const periodOf = (v: Json | undefined): Period =>
  v === '7days' || v === 'month' || v === 'all' ? v : 'week';
const weeksOf = (v: Json | undefined) =>
  typeof v === 'number' ? Math.min(Math.max(Math.round(v), 4), 26) : 8;

export default defineModule({
  onEnable(sdk) {
    looks = {};
    lookedAt = 0;
    first = setTimeout(() => void look(sdk), FIRST_MS);
    sdk.schedule.every('15m', () => look(sdk), { name: 'Count playtime' });
  },
  onDisable() {
    clearTimeout(first);
  },

  widgets: {
    async games(options, { sdk }) {
      const sources = sourcesOf(options);
      const period = periodOf(options.period);
      const today = dayOf(Date.now(), zoneOf(sdk));
      const start = weekStart(sdk);
      const [c, rows, ever] = await Promise.all([
        common(sdk, sources),
        period === 'all' ? [] : playedSince(sdk, rangeOf(period, today, start).previous, sources),
        allTime(sdk, sources),
      ]);
      return gamesView(c, period, rows, ever, today, start);
    },
    async weeks(options, { sdk }) {
      const sources = sourcesOf(options);
      const count = weeksOf(options.weeks);
      const today = dayOf(Date.now(), zoneOf(sdk));
      const start = weekStart(sdk);
      const [c, rows] = await Promise.all([
        common(sdk, sources),
        playedSince(sdk, addDays(weekOf(today, start), -7 * (count - 1)), sources),
      ]);
      return weeksView(c, count, rows, today, start);
    },
  },

  mock: {
    widgets: {
      games: (options) => {
        const { rows, ever, today } = sample(sourcesOf(options ?? {}));
        return gamesView(SAMPLE, periodOf(options?.period), rows, ever, today, 1);
      },
      weeks: (options) => {
        const { rows, today } = sample(sourcesOf(options ?? {}));
        return weeksView(SAMPLE, weeksOf(options?.weeks), rows, today, 1);
      },
    },
  },
});

const SAMPLE: Common = { state: 'ok', since: '2020-01-01', notes: [] };

/** Sample data for mock mode (module development and screenshots). */
function sample(sources: Source[]) {
  const today = dayOf(Date.now(), 'UTC');
  const games: [string, Source, number, number][] = [
    ['Harbor Lights', 'steam', 95, 2],
    ['Deep Orchard', 'xbox', 70, 3],
    ['Rail & Rust', 'steam', 55, 4],
    ['Orbital Garden', 'xbox', 40, 5],
    ['Tidebreaker', 'steam', 35, 6],
    ['Paper Kingdoms', 'steam', 25, 9],
    ['Harbor Lights', 'xbox', 45, 7],
  ];
  const rows: PlayedRow[] = [];
  for (let d = 26 * 7; d >= 0; d--)
    for (const [name, source, minutes, every] of games)
      if ((d + name.length) % every === 0 && sources.includes(source))
        rows.push({
          day: addDays(today, -d),
          source,
          name,
          art: null,
          minutes: minutes + ((d * 37) % 60),
        });
  const ever = games
    .filter(([, source]) => sources.includes(source))
    .map(([name, source, minutes, every]) => ({
      name,
      source,
      art: null,
      minutes: Math.round((minutes * 900) / every),
    }));
  return { rows, ever, today };
}
