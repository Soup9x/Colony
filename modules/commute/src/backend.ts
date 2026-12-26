import { defineModule, type Json, type Sdk } from '@colony/sdk';
import {
  drive,
  findAddress,
  TomTomError,
  type Point,
  type Route,
  type SlowSpot,
} from './tomtom.ts';

/**
 * Commute: one drive, there in the morning and back later. TomTom is only asked while a board
 * shows the widget, and an answer is shared by every board for some minutes.
 */

export interface Amount {
  value: number;
  unit: 'mi' | 'km';
}

/** How the drive is going: as usual, slower, much slower. */
export type Level = 'ok' | 'slow' | 'bad';

export interface Drive {
  minutes: number;
  /** Compared with a usual day at this time (or empty roads when that isn't known). */
  extraMinutes: number;
  comparedTo: 'usual' | 'clear' | null;
  level: Level;
  /** When someone who leaves now gets there. */
  arriveAt: string;
  distance: Amount;
  via: string | null;
  slow: (Omit<SlowSpot, 'delaySec'> & { minutes: number })[];
  at: string;
}

export interface Gas {
  car: string;
  percent: number | null;
  range: Amount | null;
  /** The car says it's low, or the range is shorter than there and back. */
  low: boolean;
  /** The range doesn't reach there and back. */
  short: boolean;
}

export interface DriveData {
  /** `key`: no API key yet; `places`: an address is missing; `waiting`: TomTom didn't answer. */
  state: 'key' | 'places' | 'waiting' | 'ok';
  note: string | null;
  from: string;
  to: string;
  /** On the way home. */
  back: boolean;
  drive: Drive | null;
  gas: Gas | null;
}

/** What the Ford car module answers (service `ford-car@1`, method `summary`). */
interface CarSummary {
  name?: string;
  fuel?: { percent: number; low: boolean } | null;
  range?: { value: number; unit: string } | null;
}

/** TomTom gives 20,000 routes a month for free: a wall display uses about 6,700 of them. */
export const TIMING = {
  dayMs: 5 * 60_000,
  nightMs: 15 * 60_000,
  /** After an error. */
  retryMs: 2 * 60_000,
  /** After a refused key or a used-up limit. */
  refusedMs: 15 * 60_000,
  /** How long an old answer is better than none. */
  keepMs: 45 * 60_000,
};
const DAY = { from: 5, to: 20 };
const MILE_M = 1609.344;

interface Kept {
  route: Route | null;
  readAt: number;
  error: TomTomError | null;
  /** Not asked again before. */
  next: number;
  busy: Promise<void> | null;
}

let key = '';
/** By places and options, newest last. */
let kept = new Map<string, Kept>();
let rememberedAt = 0;

const number = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const words = (v: unknown, otherwise: string) => (typeof v === 'string' && v.trim()) || otherwise;

function place(o: Record<string, Json>, name: 'home' | 'work'): Point | null {
  const lat = number(o[`${name}Lat`]);
  const lon = number(o[`${name}Lon`]);
  return lat === null || lon === null ? null : { lat, lon };
}

/** The hour in the time zone of Colony's settings. */
function hour(sdk: Sdk): number {
  const timeZone = sdk.format.prefs?.timezone ?? 'UTC';
  return Number(
    new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(
      Date.now(),
    ),
  );
}

async function ask(sdk: Sdk, k: Kept, from: Point, to: Point, avoidTolls: boolean) {
  const used = key;
  try {
    k.route = await drive(sdk, used, from, to, avoidTolls);
    k.readAt = Date.now();
    k.error = null;
    const h = hour(sdk);
    k.next = k.readAt + (h >= DAY.from && h < DAY.to ? TIMING.dayMs : TIMING.nightMs);
    await sdk.status.set({ state: 'up' });
  } catch (err) {
    if (!(err instanceof TomTomError)) throw err;
    k.error = err;
    k.next = Date.now() + (err.kind === 'other' ? TIMING.retryMs : TIMING.refusedMs);
    // One pair of addresses without a road between them says nothing about TomTom.
    if (err.kind !== 'other' && used === key)
      await sdk.status.set({ state: 'degraded', reason: err.message });
  }
}

/** The latest answer for this drive, asking TomTom when it's time to. */
async function latest(sdk: Sdk, from: Point, to: Point, avoidTolls: boolean): Promise<Kept> {
  const id = JSON.stringify([from, to, avoidTolls]);
  const k = kept.get(id) ?? { route: null, readAt: 0, error: null, next: 0, busy: null };
  kept.delete(id);
  kept.set(id, k);
  if (kept.size > 50) kept.delete(kept.keys().next().value!);
  if (Date.now() >= k.next)
    k.busy ??= ask(sdk, k, from, to, avoidTolls).finally(() => (k.busy = null));
  await k.busy;
  return k;
}

const distance = (meters: number, metric: boolean): Amount => {
  const v = meters / (metric ? 1000 : MILE_M);
  return { value: v < 10 ? Math.round(v * 10) / 10 : Math.round(v), unit: metric ? 'km' : 'mi' };
};
const minutes = (seconds: number) => Math.round(seconds / 60);

export function levelOf(seconds: number, normal: number | null): Level {
  if (!normal) return 'ok';
  const extra = seconds - normal;
  if (extra >= 600 && extra >= normal * 0.3) return 'bad';
  return extra >= 180 && extra >= normal * 0.1 ? 'slow' : 'ok';
}

function driveOf(route: Route, readAt: number, metric: boolean): Drive {
  const normal = route.usualSeconds ?? route.clearSeconds;
  return {
    minutes: Math.max(1, minutes(route.seconds)),
    extraMinutes: normal === null ? 0 : minutes(route.seconds) - minutes(normal),
    comparedTo:
      route.usualSeconds !== null ? 'usual' : route.clearSeconds !== null ? 'clear' : null,
    level: levelOf(route.seconds, normal),
    arriveAt: new Date(Date.now() + route.seconds * 1000).toISOString(),
    distance: distance(route.meters, metric),
    via: route.via,
    slow: route.slow
      .filter((s) => s.delaySec >= 60 || s.kind === 'closure')
      .slice(0, 12)
      .map(({ delaySec, ...s }) => ({ ...s, minutes: minutes(delaySec) })),
    at: new Date(readAt).toISOString(),
  };
}

/** The gas level, when a module that knows it is there. Never a reason for the widget to fail. */
async function gasOf(sdk: Sdk, meters: number | null, metric: boolean): Promise<Gas | null> {
  let car: CarSummary | null;
  try {
    car = await sdk.services.call<CarSummary | null>('ford-car@1', 'summary');
  } catch (err) {
    if ((err as { code?: string }).code !== 'ERR_NO_PROVIDER')
      sdk.log.warn(`The car didn't answer: ${(err as Error).message}`);
    return null;
  }
  const percent = number(car?.fuel?.percent);
  const left = number(car?.range?.value);
  if (!car || (percent === null && left === null)) return null;
  const range = left === null ? null : left * (car.range!.unit === 'km' ? 1000 : MILE_M);
  const short = range !== null && meters !== null && range < meters * 2;
  return {
    car: words(car.name, 'Your car'),
    percent,
    // Whole numbers: a car's range is an estimate.
    range:
      range === null
        ? null
        : {
            value: Math.round(range / (metric ? 1000 : MILE_M)),
            unit: metric ? 'km' : 'mi',
          },
    low: car.fuel?.low === true || short,
    short,
  };
}

/** Which way it goes now, and the latest answer for it. `kept` is null without a key or an address. */
async function now(sdk: Sdk, o: Record<string, Json>) {
  const home = place(o, 'home');
  const work = place(o, 'work');
  const back =
    o.direction === 'back' ||
    (o.direction !== 'there' && hour(sdk) >= (number(o.switchHour) ?? 12));
  const name = words(o.workName, 'Work');
  const k =
    key && home && work
      ? await latest(sdk, back ? work : home, back ? home : work, o.avoidTolls === true)
      : null;
  return {
    back,
    from: back ? name : 'Home',
    to: back ? 'Home' : name,
    kept: k,
    route: k?.route && Date.now() - k.readAt < TIMING.keepMs ? k.route : null,
  };
}

async function driveData(o: Record<string, Json>, sdk: Sdk): Promise<DriveData> {
  const metric =
    o.units === 'metric' || (o.units !== 'us' && sdk.format.prefs?.temperatureUnit !== 'F');
  const { kept: k, route, back, from, to } = await now(sdk, o);
  const base = { from, to, back, note: null, drive: null, gas: null };
  if (!k) return { ...base, state: key ? 'places' : 'key' };
  return {
    ...base,
    state: route ? 'ok' : 'waiting',
    note: k.error?.message ?? null,
    drive: route ? driveOf(route, k.readAt, metric) : null,
    gas: o.gas === false ? null : await gasOf(sdk, route?.meters ?? null, metric),
  };
}

// ---- for others in Colony -----------------------------------------------------------------------

/** What the service `commute@1` answers. */
export interface Current {
  to: string;
  minutes: number;
  usualMinutes: number | null;
  /** When it was measured. */
  at: string;
}

/** The widget whose drive the service tells: addresses are only known from a widget's options. */
interface Main {
  widgetId: string;
  options: Record<string, Json>;
}
const MAIN_OPTIONS = [
  ...['homeLat', 'homeLon', 'workLat', 'workLon'],
  ...['workName', 'direction', 'switchHour', 'avoidTolls'],
];

/** The first widget shown stays the one, until no board has shown it for a month. */
async function remember(sdk: Sdk, widgetId: string, o: Record<string, Json>) {
  if (!place(o, 'home') || !place(o, 'work')) return;
  const main = await sdk.kv.get<Main>('main');
  if (main && main.widgetId !== widgetId) return;
  const options = Object.fromEntries(MAIN_OPTIONS.flatMap((k) => (k in o ? [[k, o[k]!]] : [])));
  const same = main && JSON.stringify(main.options) === JSON.stringify(options);
  if (same && Date.now() - rememberedAt < 3_600_000) return;
  rememberedAt = Date.now();
  await sdk.kv.set('main', { widgetId, options }, { ttlSec: 30 * 86_400 });
}

async function current(sdk: Sdk): Promise<Current | null> {
  const main = await sdk.kv.get<Main>('main');
  if (!main) return null;
  const { to, route, kept: k } = await now(sdk, main.options);
  if (!route || !k) return null;
  return {
    to,
    minutes: Math.max(1, minutes(route.seconds)),
    usualMinutes: route.usualSeconds === null ? null : minutes(route.usualSeconds),
    at: new Date(k.readAt).toISOString(),
  };
}

// ---- the module --------------------------------------------------------------------------------

async function settings(sdk: Sdk) {
  const s = (await sdk.settings.get()) as { apiKey?: string };
  const next = s.apiKey?.trim() ?? '';
  if (next === key) return;
  key = next;
  // What the old key was refused for doesn't hold for the new one.
  for (const k of kept.values()) k.next = 0;
  await sdk.status.set(
    key
      ? { state: 'unknown', reason: 'Not asked TomTom yet.' }
      : { state: 'unknown', reason: 'Add a TomTom API key in the settings.' },
  );
}

const lookup = (field: 'home' | 'work') => async (query: string, ctx: { sdk: Sdk }) => {
  if (!key)
    throw new TomTomError("First add a TomTom API key in the Commute module's settings.", 'key');
  const used = key;
  try {
    return await findAddress(ctx.sdk, used, query, field);
  } catch (err) {
    // The module's page should say so too, also before any widget has both addresses.
    if (err instanceof TomTomError && err.kind === 'key' && used === key)
      await ctx.sdk.status.set({ state: 'degraded', reason: err.message });
    throw err;
  }
};

const clear = () => {
  key = '';
  kept = new Map();
  rememberedAt = 0;
};

export default defineModule({
  async onEnable(sdk) {
    clear();
    await settings(sdk);
    sdk.settings.onChange(() => settings(sdk));
  },
  onDisable: clear,

  widgets: {
    async drive(options, { sdk, widgetId }) {
      await remember(sdk, widgetId, options);
      return driveData(options, sdk);
    },
  },
  services: { commute: { current: (_args, { sdk }) => current(sdk) } },
  lookups: { home: lookup('home'), work: lookup('work') },

  mock: {
    widgets: {
      drive: (o): DriveData => ({
        state: 'ok',
        note: null,
        from: 'Home',
        to: words(o.workName, 'Work'),
        back: false,
        drive: {
          minutes: 34,
          extraMinutes: 6,
          comparedTo: 'usual',
          level: 'slow',
          arriveAt: new Date(Date.now() + 34 * 60_000).toISOString(),
          distance: { value: 21, unit: 'mi' },
          via: 'I-96',
          slow: [
            { kind: 'jam', road: 'I-96', minutes: 5, bad: true, from: 0.42, to: 0.55 },
            { kind: 'roadwork', road: 'US-131', minutes: 2, bad: false, from: 0.74, to: 0.79 },
          ],
          at: new Date().toISOString(),
        },
        gas: {
          car: '2019 Fusion',
          percent: 62,
          range: { value: 284, unit: 'mi' },
          low: false,
          short: false,
        },
      }),
    },
  },
});
