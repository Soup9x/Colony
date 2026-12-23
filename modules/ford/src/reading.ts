/**
 * What Colony keeps of Ford's answers. Which values a car reports differs by model and year, so
 * anything can be missing. The car's position and VIN are in the answer too: they are left out
 * here, before anything is stored.
 */

export interface Tire {
  wheel: 'FL' | 'FR' | 'RL' | 'RR';
  kPa: number | null;
  low: boolean;
}

export interface Reading {
  /** When the car last reported anything (ISO). */
  at: string | null;
  /** 0 to 100; null when the car doesn't tell. */
  fuel: number | null;
  /** When the car reported the gas level. */
  fuelAt: string | null;
  rangeKm: number | null;
  odometerKm: number | null;
  /** Oil life left, in percent. */
  oil: number | null;
  /** The 12-volt battery. */
  batteryPercent: number | null;
  batteryVolts: number | null;
  tires: Tire[];
  /** What the car's own tire monitor says: true for low, null when it says nothing. */
  tiresLow: boolean | null;
  locked: boolean | null;
  /** Doors, trunk or hood that are open. */
  open: string[];
  /** The car reports its doors, so an empty `open` means closed. */
  doors: boolean;
  engineOn: boolean | null;
  engineAt: string | null;
  /** Warning lights that are on. */
  warnings: string[];
  /** Whether the car's own display is metric. */
  metric: boolean | null;
}

export interface Car {
  name: string;
  /** Ford's name for the paint, such as "MAGNETIC". */
  color: string;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const percent = (v: unknown) => {
  const n = num(v);
  // A tank that was just filled can read a little over 100.
  return n === null || n < 0 ? null : Math.min(100, n);
};
const time = (v: unknown) => {
  const ms = Date.parse(str(v));
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};

const WHEELS: Record<string, Tire['wheel']> = {
  FRONT_LEFT: 'FL',
  FRONT_RIGHT: 'FR',
  REAR_LEFT: 'RL',
  REAR_RIGHT: 'RR',
};
/** US cars warn when a tire is a quarter under what the door sticker says. */
const LOW_SHARE = 0.75;
const LOW = /LOW|CRITICAL|FLAT/;

const DOORS: Record<string, string> = {
  FRONT_LEFT: 'Front left door',
  FRONT_RIGHT: 'Front right door',
  REAR_LEFT: 'Rear left door',
  REAR_RIGHT: 'Rear right door',
  TAILGATE: 'Trunk',
  INNER_TAILGATE: 'Trunk',
};
function doorName(d: Obj) {
  const where = str(d.vehicleDoor);
  if (DOORS[where]) return DOORS[where];
  if (where === 'UNSPECIFIED_FRONT')
    return str(d.vehicleOccupantRole) === 'DRIVER' ? "Driver's door" : 'Front passenger door';
  return 'A door';
}

/** `checkEngineLight` → "Check engine light" */
function words(key: string) {
  const s = key
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function tiresOf(metrics: Obj): Tire[] {
  const states = new Map(
    list(metrics.tirePressureStatus).map((s) => [str(s.vehicleWheel), str(s.value)]),
  );
  const pressures = new Map(list(metrics.tirePressure).map((t) => [str(t.vehicleWheel), t]));
  return Object.entries(WHEELS).flatMap(([key, wheel]) => {
    const t = pressures.get(key);
    const state = states.get(key) ?? '';
    // A sensor that hasn't reported yet reads 0.
    const kPa = num(t?.value) || null;
    if (kPa === null && (!state || state === 'UNKNOWN')) return [];
    const placard = num(wheel.startsWith('F') ? t?.wheelPlacardFront : t?.wheelPlacardRear);
    const low = LOW.test(state) || (kPa !== null && !!placard && kPa < placard * LOW_SHARE);
    return [{ wheel, kPa, low }];
  });
}

/** Ford's `/telemetry`, or null when it holds nothing about a car. */
export function readingOf(answer: unknown, before: Reading | null): Reading | null {
  const a = obj(answer);
  const m = obj(a.metrics);
  if (!Object.keys(m).length) return null;
  const value = (key: string) => obj(m[key]).value;

  // Ford sometimes sends a mileage of zero; a car never goes back.
  const odometer = num(value('odometer'));
  const had = before?.odometerKm ?? null;
  const odometerKm = odometer && (had === null || odometer >= had) ? odometer : had;

  const locks = list(m.doorLockStatus)
    .map((l) => str(l.value))
    .filter((v) => /LOCKED$/.test(v));
  const doors = list(m.doorStatus).filter((d) => /^(CLOSED|AJAR|OPEN)$/.test(str(d.value)));
  const open = doors.filter((d) => str(d.value) !== 'CLOSED').map(doorName);
  const hood = str(value('hoodStatus'));
  if (/^(AJAR|OPEN)$/.test(hood)) open.push('Hood');

  const system = list(m.tirePressureSystemStatus)
    .map((s) => str(s.value))
    .filter((v) => v && !/^(UNKNOWN|UNSUPPORTED|UNRECOGNIZED)$/.test(v));
  const ignition = str(value('ignitionStatus'));
  const measure = str(value('displaySystemOfMeasure'));

  return {
    at: time(a.updateTime),
    fuel: percent(value('fuelLevel')),
    fuelAt: time(obj(m.fuelLevel).updateTime),
    rangeKm: num(value('fuelRange')),
    odometerKm,
    oil: percent(value('oilLifeRemaining')),
    batteryPercent: percent(value('batteryStateOfCharge')),
    batteryVolts: num(value('batteryVoltage')),
    tires: tiresOf(m),
    tiresLow: system.length ? system.some((v) => LOW.test(v)) : null,
    locked: locks.length ? !locks.includes('UNLOCKED') : null,
    open: [...new Set(open)],
    doors: doors.length > 0,
    engineOn: ignition === 'ON' ? true : /^(OFF|ACCESSORY)$/.test(ignition) ? false : null,
    engineAt: time(obj(m.ignitionStatus).updateTime),
    warnings: Object.entries(obj(m.indicators)).flatMap(([key, v]) =>
      obj(v).value === true || obj(v).value === 'ON' ? [words(key)] : [],
    ),
    metric: /METRIC/.test(measure) ? true : /IMPERIAL|US|ENGLISH/.test(measure) ? false : null,
  };
}

/** Ford's `/garage`: the car's name and paint. */
export function carOf(answer: unknown): Car | null {
  const g = obj(answer);
  const model = str(g.modelName);
  const name =
    str(g.nickName) || [str(g.modelYear), model].filter(Boolean).join(' ') || str(g.vehicleType);
  return name ? { name: name.slice(0, 60), color: str(g.color).slice(0, 60) } : null;
}
