import { defineModule, type AttentionItem, type Json, type Sdk } from '@colony/sdk';
import { Ford, FordError, type Account } from './client.ts';
import { carOf, readingOf, type Car, type Reading, type Tire } from './reading.ts';

/**
 * Ford car: one car, approved once on the module's page. Colony asks Ford every ten minutes for
 * what the car last reported and keeps only that. Boards read what is kept, so opening one never
 * asks Ford.
 */

export interface CarData {
  /** `setup`: never signed in; `waiting`: signed in, nothing read yet. */
  state: 'setup' | 'waiting' | 'ok';
  /** Ford wants a new sign-in; what's shown is from before. */
  expired: boolean;
  /** Why this may be out of date. */
  note: string | null;
  name: string;
  color: string;
  /** The car reports its gas level. */
  fuel: { percent: number; low: boolean } | null;
  range: Amount | null;
  odometer: Amount | null;
  oil: { percent: number; low: boolean } | null;
  battery: { text: string; low: boolean } | null;
  tires: { wheel: Tire['wheel']; pressure: Amount | null; low: boolean }[];
  /** Null when the car says nothing about its tires. */
  tiresLow: boolean | null;
  /** Null when unknown, or left out by the widget's options. */
  locked: boolean | null;
  open: string[] | null;
  engineOn: boolean;
  warnings: string[];
  at: string | null;
}

export interface Amount {
  value: number;
  unit: 'mi' | 'km' | 'psi' | 'bar';
}

export interface AccountData {
  clientId: string;
  connected: boolean;
  expired: boolean;
  name: string | null;
  until: string | null;
  /** The latest problem with reading the car. */
  problem: string | null;
  at: string | null;
}

export const TIMING = {
  readMs: 10 * 60_000,
  /** Ford refuses calls that follow each other closely; about one a minute is fine. */
  gapMs: 60_000,
  /** Ford's sign-in service has had outages that look like a refusal: don't give up at once. */
  refusedMs: 6 * 3_600_000,
  /** Once given up, still try now and then. */
  retryMs: 3_600_000,
  /** A widget only mentions a problem when readings are older than this. */
  quietMs: 45 * 60_000,
  remindMs: 14 * 86_400_000,
  /** "Running" is only said while it's fresh. */
  engineMs: 30 * 60_000,
};
const LOW_OIL = 10;
const LOW_BATTERY = 40;
const MILE_KM = 1.609344;
const PSI_KPA = 6.894757;

let ford = new Ford();
let car: Car | null = null;
let reading: Reading | null = null;
let lowFuel = 15;
/** When Colony last got a reading, and last asked for anything. */
let readAt = 0;
let askedAt = 0;
let triedAt = 0;
let problem: string | null = null;
let queue: Promise<unknown> = Promise.resolve();

/** Reading, signing in and disconnecting take turns: each changes the same sign-in. */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run);
  queue = next.catch(() => {});
  return next;
}

function clear() {
  ford = new Ford();
  car = null;
  reading = null;
  readAt = askedAt = triedAt = 0;
  problem = null;
}

const gaveUp = (a: Account) =>
  Date.parse(a.until) <= Date.now() ||
  (!!a.refusedSince && Date.now() - Date.parse(a.refusedSince) >= TIMING.refusedMs);

/** Ask Ford what the car last reported. */
async function read(sdk: Sdk) {
  askedAt = triedAt = Date.now();
  try {
    const next = readingOf(await ford.get(sdk, 'telemetry'), reading);
    if (!next) throw new FordError("Ford has no readings of this car yet. It's asked again soon.");
    reading = next;
    readAt = Date.now();
    if (problem) await sdk.kv.delete('told');
    problem = null;
    await sdk.kv.set('reading', { readAt, reading } as unknown as Json);
    await sdk.status.set({ state: 'up' });
    const samples = [
      { key: 'ford.fuel_percent', value: next.fuel },
      { key: 'ford.range_km', value: next.rangeKm },
      { key: 'ford.odometer_km', value: next.odometerKm },
    ].flatMap(({ key, value }) => (value === null ? [] : [{ key, value }]));
    if (samples.length) await sdk.metrics.write(samples);
  } catch (err) {
    await failed(sdk, err);
  }
}

async function failed(sdk: Sdk, err: unknown) {
  problem =
    err instanceof FordError
      ? err.message
      : `Colony couldn't reach Ford: ${(err as Error).message}`;
  sdk.log.warn(problem);
  const account = await ford.account(sdk);
  if (!account || !gaveUp(account)) return;
  await sdk.status.set({ state: 'degraded', reason: 'Ford wants you to sign in again.' });
  if ((await sdk.kv.get('told')) === account.until) return;
  await sdk.kv.set('told', account.until);
  await sdk.notify({
    title: 'Sign in to Ford again',
    body: 'Ford no longer accepts the sign-in Colony has. Open Admin → Ford account to renew it.',
    severity: 'info',
    dedupKey: 'ford-expired',
  });
}

/** Every minute: at most one question to Ford, if one is due. */
async function tick(sdk: Sdk) {
  const account = await ford.account(sdk);
  if (!account || Date.now() - askedAt < TIMING.gapMs - 5_000) return;
  const every = gaveUp(account) ? TIMING.retryMs : TIMING.readMs;
  if (Date.now() - triedAt >= every - 5_000) return read(sdk);
  if (car || problem) return;
  // The name and color don't change: asked once, after the first reading.
  askedAt = Date.now();
  try {
    car = carOf(await ford.get(sdk, 'garage')) ?? { name: 'Your Ford', color: '' };
    await sdk.kv.set('car', car as unknown as Json);
  } catch (err) {
    sdk.log.warn(`Ford didn't tell the car's name: ${(err as Error).message}`);
  }
}

/** Two weeks before Ford's year is over, say so once. */
async function remind(sdk: Sdk) {
  const account = await ford.account(sdk);
  if (!account) return;
  const left = Date.parse(account.until) - Date.now();
  if (left > TIMING.remindMs || left <= 0) return;
  if ((await sdk.kv.get('reminded')) === account.until) return;
  await sdk.kv.set('reminded', account.until);
  await sdk.notify({
    title: 'Your Ford sign-in ends soon',
    body: `Ford ends every approval after a year, this one on ${sdk.format.date(account.until)}. Open Admin → Ford account to renew it.`,
    severity: 'info',
    dedupKey: 'ford-expires',
  });
}

// ---- what boards show --------------------------------------------------------------------------

const distance = (km: number | null, metric: boolean): Amount | null =>
  km === null
    ? null
    : { value: Math.round(metric ? km : km / MILE_KM), unit: metric ? 'km' : 'mi' };
const pressure = (kPa: number | null, metric: boolean): Amount | null =>
  kPa === null
    ? null
    : metric
      ? { value: Math.round(kPa / 10) / 10, unit: 'bar' }
      : { value: Math.round(kPa / PSI_KPA), unit: 'psi' };

function isMetric(sdk: Sdk, units: unknown): boolean {
  if (units === 'us' || units === 'metric') return units === 'metric';
  return reading?.metric ?? sdk.format.prefs?.temperatureUnit !== 'F';
}

const isLowFuel = (r: Reading) => r.fuel !== null && r.fuel <= lowFuel;
const isLowOil = (r: Reading) => r.oil !== null && r.oil <= LOW_OIL;
const isLowBattery = (r: Reading) => r.batteryPercent !== null && r.batteryPercent < LOW_BATTERY;
const isLowTires = (r: Reading) => r.tiresLow === true || r.tires.some((t) => t.low);

function noteOf(sdk: Sdk, expired: boolean): string | null {
  if (expired) return 'Ford wants you to sign in again.';
  if (!problem || Date.now() - readAt < TIMING.quietMs) return null;
  return readAt ? `${problem} Last read ${sdk.format.relative(readAt)}.` : problem;
}

async function carData(options: Record<string, unknown>, sdk: Sdk): Promise<CarData> {
  const account = await ford.account(sdk);
  const expired = !!account && gaveUp(account);
  const base: CarData = {
    state: account ? 'waiting' : 'setup',
    expired,
    note: account ? noteOf(sdk, expired) : null,
    name: car?.name ?? 'Your Ford',
    color: car?.color ?? '',
    fuel: null,
    range: null,
    odometer: null,
    oil: null,
    battery: null,
    tires: [],
    tiresLow: null,
    locked: null,
    open: null,
    engineOn: false,
    warnings: [],
    at: null,
  };
  const r = reading;
  if (!account || !r) return base;
  const metric = isMetric(sdk, options.units);
  const doors = options.doors !== false;
  return {
    ...base,
    state: 'ok',
    fuel: r.fuel === null ? null : { percent: Math.round(r.fuel), low: isLowFuel(r) },
    range: r.fuel === null && !r.rangeKm ? null : distance(r.rangeKm, metric),
    odometer: distance(r.odometerKm, metric),
    oil: r.oil === null ? null : { percent: Math.round(r.oil), low: isLowOil(r) },
    battery:
      r.batteryPercent !== null
        ? { text: `${Math.round(r.batteryPercent)}%`, low: isLowBattery(r) }
        : r.batteryVolts !== null
          ? { text: `${sdk.format.number(r.batteryVolts)} V`, low: false }
          : null,
    tires: r.tires.map((t) => ({
      wheel: t.wheel,
      pressure: pressure(t.kPa, metric),
      low: t.low,
    })),
    tiresLow: r.tiresLow === null && !r.tires.length ? null : isLowTires(r),
    locked: doors ? r.locked : null,
    open: doors && r.doors ? r.open : null,
    engineOn:
      r.engineOn === true && !!r.engineAt && Date.now() - Date.parse(r.engineAt) < TIMING.engineMs,
    warnings: r.warnings,
    at: r.at,
  };
}

/** What is wrong with the car. Being signed out is in the module's status already. */
function problems(sdk: Sdk): AttentionItem[] {
  const r = reading;
  if (!r) return [];
  const out: AttentionItem[] = [];
  const add = (key: string, title: string, more: Partial<AttentionItem> = {}) =>
    out.push({ key, title, severity: 'warning', ...more });
  if (isLowFuel(r)) {
    const range = r.rangeKm ? distance(r.rangeKm, isMetric(sdk, 'auto')) : null;
    add('fuel', `gas is at ${Math.round(r.fuel!)}%`, {
      metric: 'ford.fuel_percent',
      ...(range ? { detail: `About ${range.value} ${range.unit} left` } : {}),
    });
  }
  if (isLowTires(r)) {
    const which = r.tires.filter((t) => t.low).map((t) => WHERE[t.wheel]);
    add('tires', 'low tire pressure', which.length ? { detail: which.join(', ') } : {});
  }
  if (isLowOil(r)) add('oil', `oil life is at ${Math.round(r.oil!)}%`);
  if (isLowBattery(r)) add('battery', `battery is at ${Math.round(r.batteryPercent!)}%`);
  if (r.warnings.length)
    add('warnings', r.warnings.length === 1 ? 'a warning light is on' : 'warning lights are on', {
      detail: r.warnings.join(', '),
    });
  return out;
}
const nameOf = () => car?.name ?? 'Your Ford';
const attention = (sdk: Sdk) =>
  problems(sdk).map((p) => ({ ...p, title: `${nameOf()}: ${p.title}` }));

/** What the `ford-car@1` service tells other modules: nothing about locks, doors or places. */
export interface CarSummary {
  name: string;
  color: string;
  fuel: { percent: number; low: boolean } | null;
  range: Amount | null;
  /** "low tire pressure", "oil life is at 8%". */
  problems: string[];
  /** When the car last reported. */
  at: string | null;
}
async function summary(sdk: Sdk): Promise<CarSummary | null> {
  const d = await carData({ doors: false }, sdk);
  if (d.state !== 'ok') return null;
  const { name, color, fuel, range, at } = d;
  return { name, color, fuel, range, problems: problems(sdk).map((p) => p.title), at };
}
const WHERE = { FL: 'Front left', FR: 'Front right', RL: 'Rear left', RR: 'Rear right' };

// ---- the module --------------------------------------------------------------------------------

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const answer = async (run: () => Promise<{ message?: string; data?: Json }>) => {
  try {
    return { ok: true, ...(await run()) };
  } catch (err) {
    if (err instanceof FordError) return { ok: false, message: err.message };
    throw err;
  }
};

async function settings(sdk: Sdk) {
  const s = (await sdk.settings.get()) as { lowFuel?: number };
  lowFuel = s.lowFuel ?? 15;
}

export default defineModule({
  attention: ({ sdk }) => attention(sdk),

  async onEnable(sdk) {
    clear();
    await settings(sdk);
    sdk.settings.onChange(() => settings(sdk));
    car = (await sdk.kv.get<Car>('car')) ?? null;
    const kept = await sdk.kv.get<{ readAt: number; reading: Reading }>('reading');
    if (kept) ({ readAt, reading } = kept);
    sdk.schedule.every('1m', () => inTurn(() => tick(sdk)), { name: 'Read the car' });
    sdk.schedule.every('12h', () => remind(sdk), { name: 'Sign-in reminder' });
    await remind(sdk);
  },
  onDisable: clear,

  services: { 'ford-car': { summary: (_args, { sdk }) => summary(sdk) } },

  widgets: { car: (options, { sdk }) => carData(options, sdk) },

  pages: {
    async account({ sdk }): Promise<AccountData> {
      const a = await ford.account(sdk);
      return {
        clientId: a?.clientId ?? '',
        connected: !!a,
        expired: !!a && gaveUp(a),
        name: car?.name ?? null,
        until: a?.until ?? null,
        problem: a ? problem : null,
        at: reading?.at ?? null,
      };
    },
  },

  actions: {
    connect: (_t, p, { sdk }) =>
      answer(async () => ({
        data: {
          url: await ford.begin(
            sdk,
            str(p.clientId).trim(),
            str(p.clientSecret).trim(),
            str(p.redirectUri),
          ),
        },
      })),
    finish: (_t, p, { sdk }) =>
      answer(() =>
        inTurn(async () => {
          await ford.finish(sdk, str(p.code), str(p.state));
          // It may be another car now.
          car = null;
          reading = null;
          readAt = 0;
          await sdk.kv.delete('car');
          await sdk.kv.delete('reading');
          await read(sdk);
          return {
            message: problem
              ? `Signed in. The car couldn't be read yet: ${problem}`
              : 'Signed in, and the car answered.',
          };
        }),
      ),
    disconnect: (_t, _p, { sdk }) =>
      inTurn(async () => {
        await ford.forget(sdk);
        clear();
        for (const key of ['car', 'reading', 'told', 'reminded']) await sdk.kv.delete(key);
        await sdk.status.set({ state: 'unknown', reason: 'No Ford is connected.' });
        return { ok: true };
      }),
  },

  mock: {
    widgets: {
      car: (): CarData => ({
        state: 'ok',
        expired: false,
        note: null,
        name: '2019 Fusion',
        color: 'BLUE',
        fuel: { percent: 62, low: false },
        range: { value: 284, unit: 'mi' },
        odometer: { value: 61_240, unit: 'mi' },
        oil: { percent: 48, low: false },
        battery: { text: '86%', low: false },
        tires: [
          { wheel: 'FL', pressure: { value: 34, unit: 'psi' }, low: false },
          { wheel: 'FR', pressure: { value: 34, unit: 'psi' }, low: false },
          { wheel: 'RL', pressure: { value: 33, unit: 'psi' }, low: false },
          { wheel: 'RR', pressure: { value: 34, unit: 'psi' }, low: false },
        ],
        tiresLow: false,
        locked: true,
        open: [],
        engineOn: false,
        warnings: [],
        at: new Date(Date.now() - 12 * 60_000).toISOString(),
      }),
    },
  },
});
