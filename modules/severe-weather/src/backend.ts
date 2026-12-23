import { defineModule, type AttentionItem, type Json, type Sdk } from '@colony/sdk';
import { activeAlerts, locate, searchPlaces, type Alert, type Kind, type Point } from './nws.ts';

/**
 * Severe weather: once a minute, what the National Weather Service has in force for one place.
 * Boards, Needs attention and notifications all go by that one reading.
 */

type Level = 'warnings' | 'watches' | 'all' | 'none';
// Colony lists settings by the length of their names, hence these.
interface Settings {
  place?: string;
  latitude?: number;
  longitude?: number;
  attentionFor?: Level;
  notificationFor?: Level;
}

interface Reading {
  /** The settings it was read for. */
  spot: string;
  readAt: number;
  alerts: Alert[];
}

export interface AlertsData {
  /** Null: no place is set yet. */
  place: string | null;
  readAt: string | null;
  /** Why there is no (recent) reading. */
  problem: string | null;
  /** The reading is too old to say that all is quiet. */
  old: boolean;
  alerts: Omit<Alert, 'key' | 'rank'>[];
}

/** Warnings can be out for half an hour in all, so a reading soon says nothing. */
const OLD_MS = 10 * 60_000;
/** How long a sent notification is remembered after its warning's last message. */
const TOLD_SEC = 3 * 86_400;

let settings: Settings = {};
let reading: Reading | null = null;
let problem: string | null = null;
/** When the first of the failures in a row was. */
let failingSince: number | null = null;
let state: string | null = null;

const hasPoint = (s: Settings): s is Settings & Point =>
  typeof s.latitude === 'number' && typeof s.longitude === 'number';
/** What a reading belongs to; null when no place is set. */
const spotOf = (s: Settings) =>
  hasPoint(s) ? `${s.latitude},${s.longitude}` : s.place?.trim().toLowerCase() || null;

const LEVELS: Record<Level, Kind[]> = {
  none: [],
  warnings: ['warning'],
  watches: ['warning', 'watch'],
  all: ['warning', 'watch', 'advisory'],
};
const wants = (level: Level | undefined, fallback: Level, a: Alert) =>
  (LEVELS[level ?? fallback] ?? LEVELS[fallback]).includes(a.kind);

const current = () => (reading && reading.spot === spotOf(settings) ? reading : null);
const inForce = () =>
  (current()?.alerts ?? []).filter((a) => !a.ends || Date.parse(a.ends) > Date.now());
const isOld = () => Date.now() - (current()?.readAt ?? failingSince ?? Date.now()) > OLD_MS;

async function setState(sdk: Sdk, next: 'up' | 'degraded' | 'unknown', reason?: string) {
  if (state === `${next} ${reason}`) return;
  await sdk.status.set({ state: next, ...(reason ? { reason } : {}) });
  state = `${next} ${reason}`;
}

/** "until 6:45 PM", with the day when it isn't today; "from … until …" when it's still to come. */
function when(sdk: Sdk, a: Alert): string {
  const at = (t: string) =>
    sdk.format.date(t) === sdk.format.date(Date.now())
      ? sdk.format.time(t)
      : sdk.format.dateTime(t);
  const from = a.starts && Date.parse(a.starts) > Date.now() ? `from ${at(a.starts)} ` : '';
  return `${from}${a.ends ? `until ${at(a.ends)}` : 'until further notice'}`;
}

/** Each warning once, and again only when it got worse. */
async function tell(sdk: Sdk, alerts: Alert[]) {
  for (const a of alerts) {
    if (!wants(settings.notificationFor, 'warnings', a)) continue;
    const key = `told:${a.key}`;
    const before = await sdk.kv.get<number>(key);
    if (before === undefined || a.rank > before) {
      await sdk.notify({
        title: `${a.event} ${when(sdk, a)}`,
        body: [a.summary, a.instruction.split('\n\n')[0]].filter(Boolean).join('\n\n'),
        severity: a.severity,
        dedupKey: `${a.key}:${a.rank}`,
        link: '/m/severe-weather/alerts',
      });
    }
    // Written again each time, so that it outlives a flood warning of three weeks.
    await sdk.kv.set(key, Math.max(before ?? 0, a.rank), { ttlSec: TOLD_SEC });
  }
}

async function read(sdk: Sdk) {
  const s = settings;
  const spot = spotOf(s);
  if (!spot) {
    problem = null;
    failingSince = null;
    return setState(sdk, 'unknown', 'No place is set yet.');
  }
  try {
    const at = hasPoint(s) ? s : await locate(sdk, s.place!.trim());
    const alerts = await activeAlerts(sdk, at, Date.now());
    // Another place was chosen meanwhile: it has a reading of its own under way.
    if (spotOf(settings) !== spot) return;
    reading = { spot, readAt: Date.now(), alerts };
    problem = null;
    failingSince = null;
  } catch (err) {
    if (spotOf(settings) !== spot) return;
    problem = (err as Error).message;
    failingSince ??= Date.now();
    sdk.log.warn(`Couldn't read the warnings: ${problem}`);
    if (isOld()) await setState(sdk, 'degraded', `Can't check for weather warnings: ${problem}`);
    return;
  }
  await setState(sdk, 'up');
  await sdk.kv.set('reading', reading as unknown as Json);
  await tell(sdk, reading.alerts);
}

function data(): AlertsData {
  const r = current();
  const place = spotOf(settings);
  return {
    place: place && (settings.place?.trim() || 'Your area'),
    readAt: r ? new Date(r.readAt).toISOString() : null,
    problem,
    old: !!place && (!r || isOld()),
    alerts: inForce().map(({ key: _key, rank: _rank, ...a }) => a),
  };
}

function attention(sdk: Sdk): AttentionItem[] {
  if (!spotOf(settings)) return [];
  // Nothing was read yet: don't let that pass for "all good". Once it's been so for a while, the
  // module's status says it.
  if (!current() && !isOld()) throw new Error(problem ?? 'The first reading is under way.');
  return inForce()
    .filter((a) => wants(settings.attentionFor, 'watches', a))
    .map((a) => ({
      key: a.key,
      title: `${a.event} ${when(sdk, a)}`,
      severity: a.severity,
      ...(a.summary ? { detail: a.summary } : {}),
      ...(a.starts && Date.parse(a.starts) <= Date.now() ? { since: a.starts } : {}),
      href: '/m/severe-weather/alerts',
    }));
}

const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const mock = (): AlertsData => ({
  place: 'Springfield, Illinois',
  readAt: inMinutes(0),
  problem: null,
  old: false,
  alerts: [
    {
      event: 'Severe Thunderstorm Warning',
      kind: 'warning',
      hazard: 'storm',
      severity: 'critical',
      starts: inMinutes(-12),
      ends: inMinutes(33),
      area: 'Sangamon, IL',
      office: 'NWS Lincoln IL',
      summary:
        '60 mph wind gusts and quarter size hail. Hail damage to vehicles is expected. Expect wind damage to roofs, siding, and trees.',
      description:
        'At 512 PM CDT, a severe thunderstorm was located near Springfield, moving east at 35 mph.\n\nHAZARD...60 mph wind gusts and quarter size hail.',
      instruction:
        'For your protection move to an interior room on the lowest floor of a building.',
    },
    {
      event: 'Flood Watch',
      kind: 'watch',
      hazard: 'flood',
      severity: 'warning',
      starts: inMinutes(180),
      ends: inMinutes(900),
      area: 'Sangamon, IL; Logan, IL',
      office: 'NWS Lincoln IL',
      summary: 'Flooding caused by excessive rainfall is possible.',
      description: '* WHAT...Flooding caused by excessive rainfall is possible.',
      instruction: 'You should monitor later forecasts and be alert for possible Flood Warnings.',
    },
  ],
});

export default defineModule({
  attention: async ({ sdk }) => (sdk.mock ? [] : attention(sdk)),

  lookups: {
    place: (query, { sdk }) => searchPlaces(sdk, query),
  },

  async onEnable(sdk) {
    // A module's worker starts afresh each time; tests share one.
    [reading, problem, failingSince, state] = [null, null, null, null];
    if (sdk.mock) return;
    settings = await sdk.settings.get<Settings>();
    reading = (await sdk.kv.get<Reading>('reading')) ?? null;
    sdk.settings.onChange((s) => {
      const moved = spotOf(s as Settings) !== spotOf(settings);
      settings = s as Settings;
      if (!moved) return;
      problem = null;
      failingSince = null;
      void read(sdk).catch((err: Error) => sdk.log.error(err.message));
    });
    sdk.schedule.every('1m', () => read(sdk), { name: 'read' });
    // Not awaited: a slow answer mustn't hold up Colony's start.
    void read(sdk).catch((err: Error) => sdk.log.error(err.message));
  },

  widgets: { alerts: () => data() as unknown as Json },
  pages: { alerts: ({ sdk }) => (sdk.mock ? mock() : data()) as unknown as Json },

  mock: { widgets: { alerts: () => mock() as unknown as Json } },
});
