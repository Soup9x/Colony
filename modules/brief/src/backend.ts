import {
  defineModule,
  type Actor,
  type AttentionList,
  type Json,
  type LookupResult,
  type Sdk,
} from '@colony/sdk';
import { follow, nightOf, nightStart, type Logged, type Night } from './night.ts';

/**
 * Morning brief: other modules' data on one card, asked for through their services. Any of them
 * may be missing. A board shares what a widget gets by itself with everyone who sees it, so that
 * has nobody's calendar in it; the element asks again as the person who is signed in.
 */

// ---- what the services answer (Essentials, Calendar and reminders, Ford car) ---------------------

export type Sky = 'clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'storm';
export interface Weather {
  place: string;
  tempC: number;
  feelsC: number | null;
  sky: Sky;
  text: string;
  isDay: boolean;
  highC: number | null;
  lowC: number | null;
  sunrise: number | null;
  sunset: number | null;
  hours: { at: number; tempC: number; sky: Sky; isDay: boolean; rain: number | null }[];
}
export interface Event {
  id: string;
  key: string;
  source: 'colony' | 'google';
  title: string;
  day: string;
  time: string | null;
  endDay: string;
  start: number;
  end: number;
  color: string | null;
  tint?: string;
  where?: string;
  href?: string;
}
export interface Task {
  id: string;
  key: string;
  title: string;
  day: string | null;
  time: string | null;
  due: number | null;
}
export interface Day {
  today: string;
  events: Event[];
  tomorrow: Event[];
  tasks: Task[];
  doneToday: number;
  problem: string | null;
}
export interface Car {
  name: string;
  color: string;
  fuel: { percent: number; low: boolean } | null;
  range: { value: number; unit: string } | null;
  problems: string[];
  at: string | null;
}

// ---- the brief ---------------------------------------------------------------------------------

export interface Brief {
  now: number;
  /** Whose it is; null in what a board shares. */
  name: string | null;
  weather: Weather | null;
  day: Day | null;
  car: Car | null;
  night: Night | null;
  /** Parts that should be there but gave an error: "The weather: HTTP 503". */
  trouble: string[];
}

interface Options {
  place?: string;
  latitude?: number;
  longitude?: number;
  calendar?: boolean;
  todos?: boolean;
  car?: boolean;
  overnight?: boolean;
}

/** One slow module mustn't keep the whole card waiting (boards wait 15 s). */
export const PART_MS = 9_000;
const LOG = 'log';

let start = '22:00';
let queue: Promise<unknown> = Promise.resolve();
let soon: NodeJS.Timeout | null = null;

const zoneOf = (sdk: Sdk) => sdk.format.prefs?.timezone || 'UTC';

/** Look at what is wrong now and keep the log. One at a time: each look builds on the last. */
function look(sdk: Sdk): Promise<{ list: AttentionList; log: Logged[] }> {
  const next = queue.then(async () => {
    const list = await sdk.attention.list();
    const had = await sdk.kv.get<Logged[]>(LOG);
    const log = follow(had ?? [], list, Date.now(), !had);
    if (JSON.stringify(log) !== JSON.stringify(had ?? null))
      await sdk.kv.set(LOG, log as unknown as Json);
    return { list, log };
  });
  queue = next.catch(() => {});
  return next;
}

const lookLater = (sdk: Sdk) => {
  // Several things often change at once (a host goes, and everything on it).
  soon ??= setTimeout(() => {
    soon = null;
    look(sdk).catch((err: Error) => sdk.log.warn(`Couldn't look for problems: ${err.message}`));
  }, 5_000);
};

/** A service's answer; null when nothing provides it. */
async function ask<T>(sdk: Sdk, ref: string, method: string, args: Json = null): Promise<T | null> {
  try {
    return await sdk.services.call<T | null>(ref, method, args);
  } catch (err) {
    if ((err as { code?: string }).code === 'ERR_NO_PROVIDER') return null;
    throw err;
  }
}

async function night(sdk: Sdk): Promise<Night> {
  const [{ list, log }, hidden] = await Promise.all([
    look(sdk),
    ask<string[]>(sdk, 'attention-hidden@1', 'keys'),
  ]);
  return nightOf(log, list, nightStart(Date.now(), start, zoneOf(sdk)), new Set(hidden));
}

function within<T>(p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('no answer in time')), PART_MS);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

async function brief(sdk: Sdk, o: Options, actor: Actor | undefined): Promise<Brief> {
  const user = actor?.type === 'user' && actor.id ? actor.id : null;
  const trouble: string[] = [];
  const part = async <T>(what: string, on: boolean, get: () => Promise<T | null>) => {
    if (!on) return null;
    try {
      return await within(get());
    } catch (err) {
      const why = (err as Error).message;
      sdk.log.warn(`${what}: ${why}`);
      trouble.push(`${what}: ${why}`);
      return null;
    }
  };
  const { place, latitude, longitude } = o;
  const [weather, day, car, n] = await Promise.all([
    part('The weather', true, () =>
      ask<Weather>(sdk, 'weather@1', 'today', {
        ...(place ? { place } : {}),
        ...(typeof latitude === 'number' ? { latitude } : {}),
        ...(typeof longitude === 'number' ? { longitude } : {}),
        // The place of someone's weather widget, which may be on a board visitors can't see.
        anyPlace: !!user,
      }),
    ),
    part('Your calendar', !!user && (o.calendar !== false || o.todos !== false), () =>
      ask<Day>(sdk, 'planner-day@1', 'today', { user }),
    ),
    part('The car', o.car !== false, () => ask<Car>(sdk, 'ford-car@1', 'summary')),
    part('Overnight problems', o.overnight !== false, () => night(sdk)),
  ]);
  // What is wrong with the car stands next to the car.
  const notCar = (p: { key: string }) => !car || !p.key.startsWith('ford:');
  return {
    now: Date.now(),
    name: user ? (actor?.name ?? null) : null,
    weather,
    day,
    car,
    night: n && {
      ...n,
      fresh: n.fresh.filter(notCar),
      fixed: n.fixed.filter(notCar),
      older: n.older.filter(notCar),
    },
    trouble,
  };
}

export default defineModule({
  async onEnable(sdk) {
    const settings = async () => {
      const s = (await sdk.settings.get()) as { nightStart?: string };
      start = s.nightStart ?? '22:00';
    };
    await settings();
    sdk.settings.onChange(settings);
    for (const type of ['status.changed', 'alert.fired', 'alert.resolved'])
      sdk.events.subscribe(type, () => lookLater(sdk));
    // Not everything that can be wrong has a status that changes.
    sdk.schedule.every('5m', () => look(sdk), { name: 'Look for problems' });
  },
  onDisable() {
    if (soon) clearTimeout(soon);
    soon = null;
  },

  // Essentials knows places.
  lookups: {
    async place(query, { sdk }) {
      const found = await ask<LookupResult[]>(sdk, 'weather@1', 'places', { query });
      if (!found) throw new Error('The place search needs the Essentials module, 1.2.0 or newer.');
      return found;
    },
  },

  widgets: {
    /** `actor` is only there when the element asks (`context.load`), and only then it's personal. */
    today: (options, { sdk, actor, params }) =>
      brief(sdk, options as Options, params.view === 'mine' ? actor : undefined),
  },

  mock: { widgets: { today: () => sample(Date.now()) as unknown as Json } },
});

/** Sample data for mock mode (module development and screenshots). */
export function sample(now: number): Brief {
  const HOUR = 3_600_000;
  const hour = Math.floor(now / HOUR) * HOUR;
  const today = new Date(now).toISOString().slice(0, 10);
  const event = (id: string, title: string, start: number, min: number, tint: string) => ({
    id,
    key: id,
    source: 'google' as const,
    title,
    day: today,
    time: '09:00',
    endDay: today,
    start,
    end: start + min * 60_000,
    color: null,
    tint,
  });
  return {
    now,
    name: 'sam',
    weather: {
      place: 'Springfield',
      tempC: 4,
      feelsC: 1,
      sky: 'partly',
      text: 'Partly cloudy',
      isDay: true,
      highC: 9,
      lowC: 1,
      sunrise: hour - HOUR,
      sunset: hour + 8 * HOUR,
      hours: Array.from({ length: 16 }, (_, i) => ({
        at: hour + i * HOUR,
        tempC: 4 + 5 * Math.sin((i / 15) * Math.PI),
        sky: i < 5 ? ('partly' as const) : i < 9 ? ('rain' as const) : ('cloudy' as const),
        isDay: i < 9,
        rain: i < 5 ? 5 : i < 9 ? 75 : 20,
      })),
    },
    day: {
      today,
      events: [
        event('a', 'Team standup', hour + 2 * HOUR, 30, '#7986cb'),
        event('b', 'Lunch with Alex', hour + 5 * HOUR, 60, '#33b679'),
      ],
      tomorrow: [],
      tasks: [
        { id: 't1', key: today, title: 'Take out the trash', day: today, time: null, due: null },
        { id: 't2', key: today, title: 'Wrap the presents', day: today, time: null, due: null },
      ],
      doneToday: 1,
      problem: null,
    },
    car: {
      name: '2019 Fusion',
      color: 'BLUE',
      fuel: { percent: 62, low: false },
      range: { value: 284, unit: 'mi' },
      problems: [],
      at: new Date(now - 12 * 60_000).toISOString(),
    },
    night: {
      since: now - 9 * HOUR,
      fresh: [
        {
          key: 'docker:db',
          title: 'paperless-db on nas-01 keeps restarting',
          source: 'Docker',
          severity: 'critical',
          href: '/m/docker/containers',
          from: now - 3 * HOUR,
        },
      ],
      fixed: [
        {
          key: 'pulse:1',
          title: 'Photos is down',
          source: 'Pulse',
          from: now - 5 * HOUR,
          to: now - 5 * HOUR + 14 * 60_000,
          times: 1,
        },
      ],
      older: [],
      unchecked: [],
    },
    trouble: [],
  };
}
