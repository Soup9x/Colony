import {
  createFormat,
  DEFAULT_FORMAT_PREFS,
  defineModule,
  type AttentionItem,
  type Format,
  type HandlerContext,
  type Json,
  type Sdk,
  type Status,
  type WidgetContext,
  type WidgetIntegration,
} from '@colony/sdk';
import {
  configOf,
  connOf,
  HaError,
  historyOf,
  homeOf,
  num,
  numberOf,
  recentHomes,
  str,
  turn,
  turnOnScene,
  type Conn,
  type Entity,
  type Home,
  type Point,
} from './ha.ts';
import { mockHome, mockPoints } from './mock.ts';

/**
 * Home Assistant on a board. Each widget is bound to one Home Assistant and asks it when the
 * shell refreshes it; nothing is stored. All it changes there is lights and switches (`turn`,
 * `light`) and the scene an admin puts in an automation (`scene`); admins only. Where people are is left out on purpose.
 */

export interface Light {
  id: string;
  name: string;
  on: boolean;
  /** Home Assistant can't reach it. */
  gone: boolean;
  dims: boolean;
  /** Brightness in percent, for a light that dims and is on. */
  level: number | null;
  /** The color it has now, `rgb(…)`. */
  color: string | null;
}

export interface LightsData {
  integrationId: number;
  on: number;
  total: number;
  rooms: { name: string | null; lights: Light[] }[];
}

export interface Climate {
  id: string;
  name: string;
  /** Celsius; null without a reading. */
  temperature: number | null;
  humidity: number | null;
  target: number | null;
  /** What the thermostat does now. */
  action: 'heating' | 'cooling' | null;
  /** The last 24 hours, in Celsius. */
  points: Point[];
  /** Other temperatures in this room, as text. */
  others: string[];
}

export interface ClimateData {
  rooms: Climate[];
}

export type Tone = 'bad' | 'warn' | 'active' | 'plain' | 'muted';
export interface Reading {
  id: string;
  name: string;
  room: string | null;
  text: string;
  tone: Tone;
  /** 0 to 100, for a battery's bar. */
  level: number | null;
  /** When it got this way; for things that open and close. */
  since: string | null;
}

export interface SensorsData {
  groups: { title: string; items: Reading[] }[];
  /** What an empty list says. */
  empty: string;
  more: number;
}

export interface SensorData extends Reading {
  hours: number;
  /** Empty when it isn't a number, or there's no history. */
  points: Point[];
  unit: string;
  /** The value is a share of a whole: the graph then runs to 100%. */
  percent: boolean;
}

const GONE = new Set(['unavailable', 'unknown']);
const gone = (e: Entity) => GONE.has(e.state);
const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { numeric: true });
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const listOf = (v: Json | undefined) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

function bound(ctx: { integration?: WidgetIntegration }): { i: WidgetIntegration; conn: Conn } {
  const i = ctx.integration;
  if (!i) throw new HaError('Choose a Home Assistant integration for this widget.');
  return { i, conn: connOf(i.config, i.secrets) };
}

/** What the options name: these entities in this order, or everything that `pick`s in the room. */
function chosen(home: Home, options: Record<string, Json>, pick: (e: Entity) => boolean) {
  const ids = listOf(options.entities);
  if (ids.length) {
    const found = new Map(home.entities.map((e) => [e.id, e]));
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length === ids.length) {
      throw new HaError(`Home Assistant has no ${missing.slice(0, 3).join(', ')}.`);
    }
    return { byHand: true, list: ids.flatMap((id) => found.get(id) ?? []) };
  }
  const room = str(options.room);
  if (room) {
    if (!home.roomsKnown) {
      throw new HaError(
        "Rooms are only known with an administrator's access token. Clear the room, or change the token.",
      );
    }
    if (!home.entities.some((e) => e.room && same(e.room, room))) {
      throw new HaError(`Home Assistant has no room ${room}, or nothing is in it.`);
    }
  }
  return {
    byHand: false,
    list: home.entities.filter((e) => pick(e) && (!room || (e.room && same(e.room, room)))),
  };
}

/** "Kitchen Ceiling" under the heading Kitchen is "Ceiling". */
export function shortName(name: string, room: string | null): string {
  if (!room || !name.toLowerCase().startsWith(`${room.toLowerCase()} `)) return name;
  const rest = name.slice(room.length + 1).trim();
  return rest ? rest[0]!.toUpperCase() + rest.slice(1) : name;
}

// ── Lights ─────────────────────────────────────────────────────────────────────────────────

export function lightOf(e: Entity): Light {
  const modes = Array.isArray(e.attributes.supported_color_modes)
    ? e.attributes.supported_color_modes
    : [];
  const on = e.state === 'on';
  const brightness = num(e.attributes.brightness);
  const rgb = e.attributes.rgb_color;
  const color =
    Array.isArray(rgb) && rgb.length === 3 && rgb.every((n) => num(n) !== null)
      ? `rgb(${rgb.map((n) => Math.min(255, Math.max(0, Math.round(n as number)))).join(', ')})`
      : null;
  return {
    id: e.id,
    name: e.name,
    on,
    gone: gone(e),
    dims: modes.some((m) => m !== 'onoff' && m !== 'unknown'),
    level: on && brightness !== null ? Math.max(1, Math.round((brightness / 255) * 100)) : null,
    color: on ? color : null,
  };
}

/** A group next to its own lights would show, count and switch them twice. */
function withoutGroups(list: Entity[]): Entity[] {
  const ids = new Set(list.map((e) => e.id));
  const plain = list.some((e) => !e.attributes.is_hue_group && !e.attributes.entity_id);
  return list.filter((e) => {
    const members = e.attributes.entity_id;
    if (Array.isArray(members)) return !members.some((m) => ids.has(String(m)));
    return !(e.attributes.is_hue_group && plain);
  });
}

function lightsOf(home: Home, options: Record<string, Json>, integrationId: number): LightsData {
  const { byHand, list } = chosen(home, options, (e) => e.domain === 'light');
  const shown = byHand
    ? list.filter((e) => e.domain === 'light' || e.domain === 'switch')
    : withoutGroups(list);
  const lights = shown.map((e) => ({ room: e.room, light: lightOf(e) }));
  const visible = options.onlyOn === true ? lights.filter((l) => l.light.on) : lights;
  const names = [...new Set(visible.map((l) => l.room))].sort((a, b) =>
    a === null ? 1 : b === null ? -1 : a.localeCompare(b),
  );
  const rooms = names.map((name) => ({
    name,
    lights: visible
      .filter((l) => l.room === name)
      .map(({ light }) => ({ ...light, name: shortName(light.name, name) }))
      .sort(byName),
  }));
  return {
    integrationId,
    on: lights.filter((l) => l.light.on).length,
    total: lights.length,
    // Chosen by hand: one list, in the order that was typed.
    rooms: byHand
      ? visible.length
        ? [{ name: null, lights: visible.map((l) => l.light) }]
        : []
      : rooms,
  };
}

// ── Temperatures ───────────────────────────────────────────────────────────────────────────

export function celsius(value: number | null, unit: string | null): number | null {
  if (value === null) return null;
  if (unit?.endsWith('F')) return (value - 32) / 1.8;
  return unit === 'K' ? value - 273.15 : value;
}
const isTemperature = (e: Entity) => e.domain === 'sensor' && e.kind === 'temperature';
const isHumidity = (e: Entity) => e.domain === 'sensor' && e.kind === 'humidity';

/** Temperatures of things rather than rooms: chips, appliances, water. */
const NOT_A_ROOM =
  /\b(device|chip|cpu|gpu|processor|core|board|nvme|ssd|hdd|disk|battery|fridge|refrigerator|freezer|oven|grill|probe|water|boiler|flow|return|dew ?point|feels like|apparent|setpoint|target)\b/i;

const bareName = (name: string) => name.replace(/\s+(air\s+)?temperature$/i, '') || name;

function thermostatOf(e: Entity | undefined, unit: string | null) {
  const action = e?.attributes.hvac_action;
  return {
    temperature: celsius(num(e?.attributes.current_temperature), unit),
    humidity: num(e?.attributes.current_humidity),
    target: e && e.state !== 'off' ? celsius(num(e.attributes.temperature), unit) : null,
    action:
      action === 'heating' || action === 'preheating'
        ? ('heating' as const)
        : action === 'cooling'
          ? ('cooling' as const)
          : null,
  };
}

interface RoomPlan {
  id: string;
  name: string;
  sensor?: Entity;
  humidity?: Entity;
  thermostat?: Entity;
  others: Entity[];
}

export function roomsToShow(home: Home, options: Record<string, Json>): RoomPlan[] {
  const { byHand, list } = chosen(
    home,
    options,
    (e) => e.domain === 'climate' || isTemperature(e) || isHumidity(e),
  );
  /** Its humidity by name, for a sensor without a room: `x_temperature` goes with `x_humidity`. */
  const partner = (e: Entity) =>
    home.entities.find((h) => isHumidity(h) && h.id === e.id.replace(/temperature/, 'humidity'));
  const alone = (e: Entity): RoomPlan => ({
    id: e.id,
    name: bareName(e.name),
    others: [],
    ...(e.domain === 'climate' ? { thermostat: e } : { sensor: e }),
    ...(isTemperature(e) && partner(e) ? { humidity: partner(e)! } : {}),
  });
  if (byHand) return list.filter((e) => e.domain === 'climate' || isTemperature(e)).map(alone);

  const plans: RoomPlan[] = [];
  const named = [...new Set(list.map((e) => e.room))].filter((r) => r !== null);
  for (const room of named) {
    const here = list.filter((e) => e.room === room).sort(byName);
    // One without a reading comes last, so that a spare sensor stands in for it.
    const temps = here
      .filter((e) => isTemperature(e) && !NOT_A_ROOM.test(e.name))
      .sort((a, b) => Number(gone(a)) - Number(gone(b)));
    const climates = here.filter((e) => e.domain === 'climate');
    if (!temps.length && !climates.length) continue;
    const thermostat = climates.find((e) => e.attributes.hvac_action) ?? climates[0];
    const humidity = here.find((e) => isHumidity(e) && !gone(e) && !NOT_A_ROOM.test(e.name));
    plans.push({
      id: room,
      name: room,
      others: temps.slice(1),
      ...(temps[0] ? { sensor: temps[0] } : {}),
      ...(humidity ? { humidity } : {}),
      ...(thermostat ? { thermostat } : {}),
    });
  }
  const loose = list.filter(
    (e) =>
      e.room === null && (e.domain === 'climate' || (isTemperature(e) && !NOT_A_ROOM.test(e.name))),
  );
  return [...plans, ...loose.map(alone)].sort(byName);
}

/** Rooms with a graph; the rest shows its numbers only. */
const MAX_GRAPHS = 40;

/** Thermostats use the unit system of Home Assistant itself, which a restart can change. */
const UNIT_MS = 3600_000;
const units = new Map<string, { at: number; unit: string | null }>();
async function unitOf(sdk: Sdk, conn: Conn): Promise<string | null> {
  const known = units.get(conn.base);
  if (known && Date.now() - known.at < UNIT_MS) return known.unit;
  const { unit } = await configOf(sdk, conn);
  units.set(conn.base, { at: Date.now(), unit });
  return unit;
}

async function climateOf(sdk: Sdk, conn: Conn, home: Home, options: Record<string, Json>) {
  const plans = roomsToShow(home, options);
  const unit = plans.some((p) => p.thermostat) ? await unitOf(sdk, conn) : null;
  const ids = plans.flatMap((p) => (p.sensor ? [p.sensor.id] : [])).slice(0, MAX_GRAPHS);
  // Without the graphs the numbers are still worth showing.
  const history = await historyOf(sdk, conn, ids, 24, 48).catch(() => new Map<string, Point[]>());
  return climateData(plans, unit, history, sdk.format);
}

function climateData(
  plans: RoomPlan[],
  unit: string | null,
  history: Map<string, Point[]>,
  format: Format,
): ClimateData {
  return {
    rooms: plans.map((p) => {
      const t = thermostatOf(p.thermostat, unit);
      const own = p.sensor ? celsius(numberOf(p.sensor.state), p.sensor.unit) : null;
      return {
        id: p.id,
        name: p.name,
        temperature: own ?? t.temperature,
        humidity: (p.humidity ? numberOf(p.humidity.state) : null) ?? t.humidity,
        target: t.target,
        action: t.action,
        points: (history.get(p.sensor?.id ?? '') ?? []).map(([at, v]) => [
          at,
          celsius(v, p.sensor!.unit),
        ]),
        others: p.others.map((e) => `${e.name}: ${textOf(e, format)}`),
      };
    }),
  };
}

// ── Sensors ────────────────────────────────────────────────────────────────────────────────

/** What on and off mean, by Home Assistant's kind of sensor; the last says how it looks when on. */
const BINARY: Record<string, [on: string, off: string, tone: Tone]> = {
  door: ['Open', 'Closed', 'active'],
  window: ['Open', 'Closed', 'active'],
  garage_door: ['Open', 'Closed', 'active'],
  opening: ['Open', 'Closed', 'active'],
  lock: ['Unlocked', 'Locked', 'active'],
  motion: ['Motion', 'No motion', 'active'],
  moving: ['Moving', 'Still', 'active'],
  occupancy: ['Occupied', 'Empty', 'active'],
  presence: ['Occupied', 'Empty', 'active'],
  smoke: ['Smoke', 'No smoke', 'bad'],
  gas: ['Gas', 'No gas', 'bad'],
  carbon_monoxide: ['Carbon monoxide', 'No carbon monoxide', 'bad'],
  moisture: ['Wet', 'Dry', 'bad'],
  safety: ['Unsafe', 'Safe', 'bad'],
  problem: ['Problem', 'OK', 'warn'],
  tamper: ['Tampered with', 'OK', 'warn'],
  battery: ['Low', 'OK', 'warn'],
  battery_charging: ['Charging', 'Not charging', 'plain'],
  connectivity: ['Connected', 'Not connected', 'plain'],
  power: ['On', 'Off', 'plain'],
  plug: ['Plugged in', 'Unplugged', 'plain'],
  running: ['Running', 'Not running', 'active'],
};
const OPENINGS = ['door', 'window', 'garage_door', 'opening', 'lock'];
const COVERS = ['door', 'garage', 'gate', 'window'];
const MOTION = ['motion', 'moving', 'occupancy', 'presence'];
const SAFETY = ['smoke', 'gas', 'carbon_monoxide', 'moisture', 'safety', 'problem', 'tamper'];
const AIR = [
  'temperature',
  'humidity',
  'carbon_dioxide',
  'carbon_monoxide',
  'aqi',
  'pm1',
  'pm25',
  'pm10',
  'volatile_organic_compounds',
  'volatile_organic_compounds_parts',
  'nitrogen_dioxide',
  'ozone',
  'illuminance',
  'atmospheric_pressure',
];

const binary = (kinds: string[]) => (e: Entity) =>
  e.domain === 'binary_sensor' && kinds.includes(e.kind ?? '');
const sensor = (kinds: string[]) => (e: Entity) =>
  e.domain === 'sensor' && kinds.includes(e.kind ?? '');
const isOpening = (e: Entity) =>
  binary(OPENINGS)(e) ||
  e.domain === 'lock' ||
  (e.domain === 'cover' && COVERS.includes(e.kind ?? ''));
const isBattery = (e: Entity) => sensor(['battery'])(e) || binary(['battery'])(e);

type Group = [title: string, pick: (e: Entity) => boolean];
const G = {
  openings: ['Doors and windows', isOpening],
  motion: ['Motion', binary(MOTION)],
  safety: ['Alarms', binary(SAFETY)],
  battery: ['Batteries', isBattery],
  power: ['Power now', sensor(['power', 'apparent_power'])],
  energy: ['Energy', sensor(['energy', 'gas', 'water'])],
  air: ['Air and light', (e) => sensor(AIR)(e) && !(isTemperature(e) && NOT_A_ROOM.test(e.name))],
} satisfies Record<string, Group>;
const SHOW: Record<string, { groups: Group[]; empty: string }> = {
  home: {
    groups: [G.safety, G.openings, G.motion],
    empty: 'Home Assistant has no door, motion or alarm sensors here.',
  },
  openings: { groups: [G.openings], empty: 'Home Assistant has no door or window sensors here.' },
  motion: { groups: [G.motion], empty: 'Home Assistant has no motion sensors here.' },
  safety: { groups: [G.safety], empty: 'Home Assistant has no smoke, gas or leak sensors here.' },
  battery: { groups: [G.battery], empty: 'Home Assistant knows no batteries here.' },
  power: { groups: [G.power, G.energy], empty: 'Home Assistant measures no power here.' },
  air: { groups: [G.air], empty: 'Home Assistant has no air or light sensors here.' },
};

function lowBattery(e: Entity, limit: number): boolean {
  if (e.domain === 'binary_sensor') return e.state === 'on';
  const n = numberOf(e.state);
  return n !== null && n <= limit;
}

const words = (s: string) => {
  const t = s.replaceAll('_', ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** A state in words: "Open", "21.5 °C", "1,240 W". */
export function textOf(e: Entity, format: Format): string {
  if (e.state === 'unavailable') return 'No answer';
  if (e.state === 'unknown') return 'Unknown';
  if (e.domain === 'binary_sensor') {
    const [on, off] = BINARY[e.kind ?? ''] ?? ['On', 'Off'];
    return e.state === 'on' ? on : off;
  }
  if (e.kind === 'timestamp') {
    return Number.isNaN(Date.parse(e.state)) ? e.state : format.dateTime(e.state);
  }
  const n = e.domain === 'sensor' || e.unit ? numberOf(e.state) : null;
  if (n === null) return e.domain === 'sensor' && e.kind !== 'enum' ? e.state : words(e.state);
  if (e.kind === 'temperature' && e.unit) return format.temperature(celsius(n, e.unit)!);
  const size = Math.abs(n);
  const text = format.number(n, { maximumFractionDigits: size >= 100 ? 0 : size >= 10 ? 1 : 2 });
  return e.unit ? `${text}${e.unit === '%' ? '' : ' '}${e.unit}` : text;
}

function toneOf(e: Entity, limit: number): Tone {
  // A smoke detector that doesn't answer is worth a look; a silent lamp isn't.
  if (gone(e)) return binary(SAFETY)(e) ? 'warn' : 'muted';
  if (isBattery(e)) return lowBattery(e, limit) ? 'warn' : 'plain';
  if (e.domain === 'binary_sensor') {
    return e.state === 'on' ? (BINARY[e.kind ?? '']?.[2] ?? 'active') : 'plain';
  }
  if (e.domain === 'lock') {
    return e.state === 'jammed' ? 'bad' : e.state === 'locked' ? 'plain' : 'active';
  }
  if (e.domain === 'cover') return e.state === 'closed' ? 'plain' : 'active';
  return 'plain';
}

const SWITCHES = new Set(['binary_sensor', 'lock', 'cover', 'switch', 'light']);

function readingOf(e: Entity, limit: number, format: Format): Reading {
  return {
    id: e.id,
    name: e.name,
    room: e.room,
    text: textOf(e, format),
    tone: toneOf(e, limit),
    level: isBattery(e) && e.domain === 'sensor' ? numberOf(e.state) : null,
    since: SWITCHES.has(e.domain) && !gone(e) ? e.changedAt : null,
  };
}

const limitOf = (i: WidgetIntegration) => num(i.config.lowBattery) ?? 15;
const RANK: Record<Tone, number> = { bad: 0, warn: 1, active: 2, plain: 3, muted: 4 };
/** Rows sent to a board. */
const MAX_ROWS = 200;

function sensorsOf(
  home: Home,
  options: Record<string, Json>,
  limit: number,
  format: Format,
): SensorsData {
  const show = SHOW[str(options.show) ?? 'home'] ?? SHOW.home!;
  const { byHand, list } = chosen(home, options, (e) => show.groups.some(([, pick]) => pick(e)));
  if (byHand) {
    const items = list.map((e) => readingOf(e, limit, format));
    return { groups: [{ title: '', items }], empty: '', more: 0 };
  }
  // The biggest consumer and the emptiest battery first; other things by what is up with them.
  const value = (e: Entity) => numberOf(e.state);
  const order = (a: Entity, b: Entity) => {
    const rank = RANK[toneOf(a, limit)] - RANK[toneOf(b, limit)];
    if (rank) return rank;
    if (isBattery(a) && isBattery(b)) return (value(a) ?? 101) - (value(b) ?? 101) || byName(a, b);
    if (a.kind === 'power' && b.kind === 'power') return watts(b) - watts(a) || byName(a, b);
    return byName(a, b);
  };
  let left = MAX_ROWS;
  const groups = show.groups.flatMap(([title, pick]) => {
    const items = list
      .filter(pick)
      .sort(order)
      .slice(0, left)
      .map((e) => readingOf(e, limit, format));
    left -= items.length;
    return items.length ? [{ title, items }] : [];
  });
  const total = list.length;
  const shown = groups.reduce((n, g) => n + g.items.length, 0);
  return { groups, empty: show.empty, more: Math.max(0, total - shown) };
}
const watts = (e: Entity) =>
  (numberOf(e.state) ?? 0) * (e.unit === 'kW' ? 1000 : e.unit === 'MW' ? 1e6 : 1);

async function sensorOf(ctx: WidgetContext, options: Record<string, Json>): Promise<SensorData> {
  const { i, conn } = bound(ctx);
  const home = await homeOf(ctx.sdk, conn);
  const id = str(options.entity);
  if (!id) throw new HaError("Choose a sensor in this widget's settings.");
  const e = home.entities.find((x) => x.id === id);
  if (!e) throw new HaError(`Home Assistant has no ${id}.`);
  const hours = num(options.hours) ?? 24;
  const numeric = e.domain === 'sensor' && (numberOf(e.state) !== null || !!e.unit);
  // Without a graph the value is still worth showing.
  const history = numeric
    ? await historyOf(ctx.sdk, conn, [id], hours, 96).catch(() => null)
    : null;
  return sensorData(e, limitOf(i), hours, history?.get(id) ?? [], ctx.sdk.format);
}

function sensorData(
  e: Entity,
  limit: number,
  hours: number,
  points: Point[],
  format: Format,
): SensorData {
  const temperature = e.kind === 'temperature' && !!e.unit;
  const inF = format.prefs?.temperatureUnit === 'F';
  const convert = (v: number | null) => {
    const c = temperature ? celsius(v, e.unit) : v;
    return temperature && inF && c !== null ? c * 1.8 + 32 : c;
  };
  return {
    ...readingOf(e, limit, format),
    hours,
    points: points.map(([at, v]) => [at, convert(v)]),
    unit: temperature ? (inF ? '°F' : '°C') : (e.unit ?? ''),
    percent: e.unit === '%',
  };
}

// ── Needs attention ────────────────────────────────────────────────────────────────────────

const ALARMS: Record<string, [title: string, severity: AttentionItem['severity']]> = {
  smoke: ['Smoke detected', 'critical'],
  gas: ['Gas detected', 'critical'],
  carbon_monoxide: ['Carbon monoxide detected', 'critical'],
  moisture: ['Water detected', 'critical'],
  safety: ['Unsafe', 'critical'],
  problem: ['Problem reported', 'warning'],
  tamper: ['Tampering detected', 'warning'],
};

/** Phones and tablets run low every day: the companion app reports a charging state with them. */
function charges(e: Entity, home: Home): boolean {
  const base = e.id.replace(/^[^.]+\./, '').replace(/_battery(_level)?$/, '');
  return home.entities.some(
    (x) => x.id === `sensor.${base}_battery_state` || x.id === `sensor.${base}_charger_type`,
  );
}

export function attentionOf(home: Home, i: WidgetIntegration): AttentionItem[] {
  const limit = limitOf(i);
  return home.entities.flatMap((e): AttentionItem[] => {
    const alarm = e.domain === 'binary_sensor' && e.state === 'on' && ALARMS[e.kind ?? ''];
    const extra = {
      key: `${i.id}:${e.id}`,
      ...(e.room ? { detail: e.room } : {}),
    };
    if (alarm) {
      return [
        {
          ...extra,
          title: `${alarm[0]}: ${e.name}`,
          severity: alarm[1],
          ...(e.changedAt ? { since: e.changedAt } : {}),
        },
      ];
    }
    if (isBattery(e) && !gone(e) && lowBattery(e, limit) && !charges(e, home)) {
      const n = numberOf(e.state);
      const name = e.name.replace(/\s+battery(\s+level)?$/i, '');
      return [
        {
          ...extra,
          title: `Battery low: ${name}${n === null ? '' : ` (${Math.round(n)}%)`}`,
          severity: 'warning',
        },
      ];
    }
    return [];
  });
}

// ── The module ─────────────────────────────────────────────────────────────────────────────

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

async function test(
  config: Record<string, Json>,
  secrets: Record<string, string>,
  sdk: Sdk,
): Promise<Status> {
  try {
    const conn = connOf(config, secrets);
    const home = await homeOf(sdk, conn, true);
    const { version } = await configOf(sdk, conn);
    const count = (domain: string) => home.entities.filter((e) => e.domain === domain).length;
    const rooms = new Set(home.entities.flatMap((e) => e.room ?? [])).size;
    return {
      state: 'up',
      reason: `Home Assistant${version ? ` ${version}` : ''}: ${plural(count('light'), 'light')}, ${plural(count('sensor') + count('binary_sensor'), 'sensor')}, ${
        home.roomsKnown
          ? `${plural(rooms, 'room')}.`
          : "no rooms (they need an administrator's token)."
      }`,
    };
  } catch (err) {
    return { state: 'down', reason: err instanceof Error ? err.message : String(err) };
  }
}

async function lookup<T>(
  query: string,
  find: (home: Home) => T[],
  name: (x: T) => string,
): Promise<T[]> {
  const q = query.trim().toLowerCase();
  const all = (await recentHomes()).flatMap(find);
  return all
    .filter((x) => name(x).toLowerCase().includes(q))
    .sort((a, b) => name(a).localeCompare(name(b)))
    .slice(0, 20);
}

/** Entities worth a widget of their own. */
const SINGLE = new Set(['sensor', 'binary_sensor', 'lock', 'cover', 'number', 'input_number']);

export default defineModule({
  async attention({ sdk, integrations }) {
    // One that is down is listed by Colony itself.
    const up = integrations.filter((i) => i.status?.state !== 'down');
    const all = await Promise.all(
      up.map(async (i) => attentionOf(await homeOf(sdk, connOf(i.config, i.secrets)), i)),
    );
    return all.flat();
  },

  integrations: {
    server: { test: (config, secrets, { sdk }) => test(config, secrets, sdk) },
  },

  lookups: {
    rooms: async (query) =>
      (
        await lookup(
          query,
          (h) => [...new Set(h.entities.flatMap((e) => e.room ?? []))],
          (r) => r,
        )
      ).map((room) => ({ label: room, value: { room } })),
    entities: async (query, { sdk }: HandlerContext) =>
      (
        await lookup(
          query,
          (h) => h.entities.filter((e) => SINGLE.has(e.domain)),
          (e) => `${e.name} ${e.id}`,
        )
      ).map((e) => ({
        label: e.name,
        detail: [e.room, textOf(e, sdk.format), e.id].filter(Boolean).join(' · '),
        value: { name: e.name, entity: e.id },
      })),
    scenes: async (query) =>
      (
        await lookup(
          query,
          (h) => h.entities.filter((e) => e.domain === 'scene'),
          (e) => e.name,
        )
      ).map((e) => ({
        label: e.name,
        detail: [e.room, e.id].filter(Boolean).join(' · '),
        value: { name: e.name, scene: e.id },
      })),
    lights: async (query) =>
      (
        await lookup(
          query,
          (h) => h.entities.filter((e) => e.domain === 'light' || e.domain === 'switch'),
          (e) => `${e.name} ${e.room ?? ''}`,
        )
      ).map((e) => ({
        label: e.name,
        detail: [e.room, e.id].filter(Boolean).join(' · '),
        value: { name: e.name, entity: e.id },
      })),
  },

  actions: {
    async scene(_target, params, ctx) {
      const { conn } = bound(ctx);
      const { name, scene } = params as { name: string; scene: string };
      // Home Assistant says yes to a scene it doesn't have.
      const home = await homeOf(ctx.sdk, conn);
      if (!home.entities.some((e) => e.id === scene)) {
        return { ok: false, message: `Home Assistant no longer has the scene ${name}.` };
      }
      await turnOnScene(ctx.sdk, conn, scene);
      return { ok: true, message: `Turned on the scene ${name}.` };
    },
    async light(_target, params, ctx) {
      const { conn } = bound(ctx);
      const { name, entity, to, brightness } = params as {
        name: string;
        entity: string;
        to: 'on' | 'off';
        brightness?: number;
      };
      const home = await homeOf(ctx.sdk, conn);
      const there = home.entities.find((e) => e.id === entity);
      if (!there || gone(there)) {
        return { ok: false, message: `Home Assistant can't reach ${name} right now.` };
      }
      await turn(ctx.sdk, conn, [entity], to === 'on', brightness);
      return { ok: true, message: `Turned ${name} ${to}.` };
    },
    async turn(_target, params, ctx) {
      const { conn } = bound(ctx);
      const { entities, on, brightness } = params as {
        entities: string[];
        on: boolean;
        brightness?: number;
      };
      const home = await homeOf(ctx.sdk, conn);
      const there = entities.filter((id) => home.entities.some((e) => e.id === id && !gone(e)));
      if (!there.length) {
        return { ok: false, message: "Home Assistant can't reach it right now." };
      }
      await turn(ctx.sdk, conn, there, on, brightness);
      return { ok: true };
    },
  },

  widgets: {
    async lights(options, ctx): Promise<LightsData> {
      const { i, conn } = bound(ctx);
      return lightsOf(await homeOf(ctx.sdk, conn, ctx.params.fresh === '1'), options, i.id);
    },
    async climate(options, ctx): Promise<ClimateData> {
      const { conn } = bound(ctx);
      return climateOf(ctx.sdk, conn, await homeOf(ctx.sdk, conn), options);
    },
    async sensors(options, ctx): Promise<SensorsData> {
      const { i, conn } = bound(ctx);
      return sensorsOf(await homeOf(ctx.sdk, conn), options, limitOf(i), ctx.sdk.format);
    },
    sensor: (options, ctx) => sensorOf(ctx, options),
  },

  mock: {
    widgets: {
      lights: (options) => lightsOf(mockHome(), options, 0),
      climate: (options) => {
        const plans = roomsToShow(mockHome(), options);
        const history = new Map(plans.map((p, n) => [p.sensor?.id ?? '', mockPoints(24, 48, n)]));
        return climateData(plans, '°C', history, createFormat(DEFAULT_FORMAT_PREFS));
      },
      sensors: (options) => sensorsOf(mockHome(), options, 15, createFormat(DEFAULT_FORMAT_PREFS)),
      sensor: (options) => {
        const { entities } = mockHome();
        const e = entities.find((x) => x.id === options.entity) ?? entities[0]!;
        const hours = num(options.hours) ?? 24;
        return sensorData(
          e,
          15,
          hours,
          mockPoints(hours, 96, 2),
          createFormat(DEFAULT_FORMAT_PREFS),
        );
      },
    },
  },
});
