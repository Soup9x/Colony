/**
 * What Bambu Lab printers say about themselves, made plain. A printer sends a report (JSON) over
 * its own MQTT server: some models everything each second, others only what changed. Field names
 * and meanings come from Bambu Studio and the open-source tools that read the same reports; Bambu
 * Lab documents none of it, so every field may be missing.
 */
export interface Model {
  name: string;
  /**
   * `video`: live video over RTSPS, once "LAN Only Liveview" is on at the printer. `pictures`: a
   * picture about every second.
   */
  camera: 'video' | 'pictures';
  /** Has a thermometer in the chamber (others report a number that means nothing). */
  chamber: boolean;
  /** Its TLS 1.3 doesn't work with everyone. */
  tls12?: boolean;
}

/** By how the serial number starts. */
const MODELS: Record<string, Model> = {
  '030': { name: 'A1 mini', camera: 'pictures', chamber: false },
  '039': { name: 'A1', camera: 'pictures', chamber: false },
  '26A': { name: 'A2L', camera: 'pictures', chamber: false },
  '01S': { name: 'P1P', camera: 'pictures', chamber: false },
  '01P': { name: 'P1S', camera: 'pictures', chamber: false },
  '22E': { name: 'P2S', camera: 'video', chamber: true, tls12: true },
  '331': { name: 'P3C', camera: 'video', chamber: true, tls12: true },
  '00W': { name: 'X1', camera: 'video', chamber: true },
  '00M': { name: 'X1 Carbon', camera: 'video', chamber: true },
  '03W': { name: 'X1E', camera: 'video', chamber: true },
  '20P': { name: 'X2D', camera: 'video', chamber: true },
  '093': { name: 'H2S', camera: 'video', chamber: true },
  '094': { name: 'H2D', camera: 'video', chamber: true },
  '239': { name: 'H2D Pro', camera: 'video', chamber: true },
  '31B': { name: 'H2C', camera: 'video', chamber: true },
  '32X': { name: 'H3C', camera: 'video', chamber: true, tls12: true },
};

/** A model this list doesn't have yet is most likely like the newest ones. */
export const modelOf = (serial: string): Model =>
  MODELS[serial.slice(0, 3).toUpperCase()] ?? {
    name: 'Bambu Lab printer',
    camera: 'video',
    chamber: true,
  };

export type State =
  'printing' | 'preparing' | 'paused' | 'finished' | 'failed' | 'canceled' | 'idle' | 'unknown';

export interface Temperature {
  now: number;
  /** Null when it isn't heating. */
  target: number | null;
}
export interface Spool {
  /** `#rrggbb`, or null when unknown. */
  color: string | null;
  /** "PLA Matte", or null for an empty slot. */
  material: string | null;
  /** Percent left; only for spools with Bambu's tag. */
  left: number | null;
  /** In use right now. */
  active: boolean;
}
export interface SpoolUnit {
  /** "AMS A", "External spool". */
  name: string;
  /** Percent, where it has a real sensor. */
  humidity: number | null;
  /** 1 (wet) to 5 (dry), Bambu's own scale. */
  dryness: number | null;
  spools: Spool[];
}
export interface Trouble {
  /** As Bambu writes it: "0300-0100-0001-0003". */
  code: string;
  severity: 'critical' | 'warning' | 'info';
  /** Which part it is about. */
  part: string;
  /** Bambu's page about it. */
  url: string;
}
export interface Reading {
  state: State;
  /** What it does right now, or why it waits: "Heatbed preheating", "Filament ran out". */
  stage: string | null;
  /** Paused by the person at it, or by the file. */
  byChoice: boolean;
  job: string | null;
  percent: number;
  minutesLeft: number | null;
  layer: number | null;
  layers: number | null;
  /** One, or two on printers with two: right, then left. */
  nozzles: Temperature[];
  bed: Temperature | null;
  chamber: Temperature | null;
  /** "Silent", "Sport"; null at the standard speed. */
  speed: string | null;
  units: SpoolUnit[];
  troubles: Trouble[];
  /** False when live video is turned off at the printer. */
  liveview: boolean | null;
}

export type Report = Record<string, unknown>;

const obj = (v: unknown): Report =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Report) : {};
const list = (v: unknown): Report[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
function num(v: unknown): number | null {
  if (typeof v !== 'number' && (typeof v !== 'string' || !v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
/** Bits of a number, or of a hex string longer than a number can be. */
function bits(v: unknown, from: number, count: number): number | null {
  let word: bigint;
  if (typeof v === 'number' && Number.isInteger(v)) word = BigInt(v);
  else if (typeof v === 'string' && /^[0-9a-f]+$/i.test(v)) word = BigInt(`0x${v}`);
  else return null;
  return Number((word >> BigInt(from)) & ((1n << BigInt(count)) - 1n));
}

/**
 * The state after a report: objects merge field by field; lists come whole. Keys that would
 * reach an object's prototype are dropped.
 */
export function merge(before: Report, patch: Report): Report {
  const out: Report = { ...before };
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__') continue;
    const old = out[k];
    const both = [old, v].every((x) => x !== null && typeof x === 'object' && !Array.isArray(x));
    out[k] = both ? merge(old as Report, v as Report) : v;
  }
  return out;
}

const STATES: Record<string, State> = {
  IDLE: 'idle',
  PREPARE: 'preparing',
  SLICING: 'preparing',
  INIT: 'preparing',
  RUNNING: 'printing',
  PAUSE: 'paused',
  FINISH: 'finished',
  FAILED: 'failed',
};

/** What `stg_cur` stands for. 0 is printing, -1 and 255 nothing. */
const STAGES: Record<number, string> = {
  1: 'Leveling the bed',
  2: 'Heating the bed',
  3: 'Compensating vibration',
  4: 'Changing filament',
  5: 'Waiting',
  6: 'Filament ran out',
  7: 'Heating the nozzle',
  8: 'Calibrating extrusion',
  9: 'Scanning the bed',
  10: 'Inspecting the first layer',
  11: 'Checking the build plate',
  12: 'Calibrating the lidar',
  13: 'Homing',
  14: 'Cleaning the nozzle',
  15: 'Checking the nozzle temperature',
  16: 'Paused by you',
  17: 'The front cover fell off',
  18: 'Calibrating the lidar',
  19: 'Calibrating flow',
  20: 'Nozzle temperature problem',
  21: 'Bed temperature problem',
  22: 'Unloading filament',
  23: 'It skipped a step',
  24: 'Loading filament',
  25: 'Calibrating motor noise',
  26: 'The AMS is gone',
  27: 'The heatbreak fan is too slow',
  28: 'Chamber temperature problem',
  29: 'Cooling the chamber',
  30: 'Paused by the print file',
  32: 'Filament covers the nozzle',
  33: 'Cutter problem',
  34: 'Problem in the first layer',
  35: 'The nozzle is clogged',
  37: 'Calibrating accuracy',
  39: 'Calibrating the nozzle offset',
  40: 'Leveling the bed',
  47: 'Leveling the bed',
  48: 'Leveling the bed',
  49: 'Heating the chamber',
  50: 'Cooling the bed',
  51: 'Printing calibration lines',
  52: 'Checking the material',
  54: 'Waiting for the bed to heat',
  58: 'Warming up',
  63: 'Waiting for the chamber to warm evenly',
  64: 'Preparing the hotend',
  66: 'Cleaning the chamber air',
  69: 'Cooling the nozzle',
  74: 'Checking the bed for objects',
  76: 'Purging',
  77: 'Preparing the AMS',
};
/** Of these, the ones someone asked for. */
const CHOSEN = [5, 16, 30];
/** `print_error` after someone canceled a print; the state then says it failed. */
const CANCELED = 0x0300400c;

const SPEEDS: Record<number, string> = { 1: 'Silent', 3: 'Sport', 4: 'Ludicrous' };

const PARTS: Record<string, string> = {
  '03': 'Motion and heating',
  '05': 'Mainboard',
  '07': 'AMS',
  '08': 'Toolhead',
  '0C': 'Camera',
  '12': 'AMS',
  '18': 'AMS',
};

const hex = (n: number) => (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
const groups = (code: string) => code.match(/.{4}/g)!.join('-');

function trouble(attr: number, code: number, serial: string): Trouble {
  const all = hex(attr) + hex(code);
  const level = code >>> 16;
  const query = new URLSearchParams({
    e: all,
    d: serial.slice(0, 3),
    s: 'device_hms',
    lang: 'en',
  });
  return {
    code: groups(all),
    severity: level === 1 ? 'critical' : level === 2 ? 'warning' : 'info',
    part: PARTS[all.slice(0, 2)] ?? 'Printer',
    url: `https://e.bambulab.com/index.php?${query}`,
  };
}

const warm = (now: number | null, target: number | null): Temperature | null =>
  now === null ? null : { now: Math.round(now), target: target ? Math.round(target) : null };
/** Newer printers pack both into one number. */
const packed = (v: unknown) => warm(bits(v, 0, 16), bits(v, 16, 16));

function nozzlesOf(r: Report): Temperature[] {
  const extruders = list(obj(obj(r.device).extruder).info);
  if (extruders.length > 1) {
    return [...extruders]
      .sort((a, b) => (num(a.id) ?? 0) - (num(b.id) ?? 0))
      .flatMap((e) => packed(e.temp) ?? []);
  }
  const one = warm(num(r.nozzle_temper), num(r.nozzle_target_temper)) ?? packed(extruders[0]?.temp);
  return one ? [one] : [];
}

function spool(t: Report, active: boolean): Spool {
  const type = str(t.tray_type);
  const hexColor = /^([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(str(t.tray_color) ?? '');
  // Transparent black is how "none" is written.
  const color = hexColor && hexColor[0] !== '00000000' ? `#${hexColor[1]!.toLowerCase()}` : null;
  const left = num(t.remain);
  return {
    color: type ? color : null,
    material: type ? (str(t.tray_sub_brands) ?? type) : null,
    left: type && left !== null && left >= 0 ? Math.min(100, left) : null,
    active: active && type !== null,
  };
}

/** The unit and slot in use, as `unit * 256 + slot`; 254 and 255 are the spools outside. */
function inUse(r: Report): number | null {
  const extruder = obj(obj(r.device).extruder);
  const active = bits(extruder.state, 4, 4);
  const infos = list(extruder.info);
  const mine = infos.find((e, i) => (num(e.id) ?? i) === (active ?? 0));
  const snow = num(mine?.snow);
  if (snow !== null) {
    const slot = snow & 255;
    return slot === 255 ? null : ((snow >> 8) & 255) * 256 + slot;
  }
  const now = num(obj(r.ams).tray_now);
  if (now === null || now === 255) return null;
  if (now >= 128) return now * 256;
  return Math.floor(now / 4) * 256 + (now % 4);
}

function unitsOf(r: Report): SpoolUnit[] {
  const now = inUse(r);
  const ams = list(obj(r.ams).ams).map((u): SpoolUnit => {
    const id = num(u.id) ?? 0;
    const humidity = num(u.humidity_raw);
    const dryness = num(u.humidity);
    return {
      // Units with one spool (AMS HT) count from 128.
      name: id >= 128 ? `AMS HT ${letter(id - 128)}` : `AMS ${letter(id)}`,
      humidity: humidity !== null && humidity > 0 ? Math.min(100, Math.round(humidity)) : null,
      dryness: dryness !== null && dryness >= 1 && dryness <= 5 ? dryness : null,
      spools: list(u.tray).map((t, i) => spool(t, now === id * 256 + (num(t.id) ?? i))),
    };
  });
  const outside = list(r.vir_slot);
  const holders = outside.length ? outside : r.vt_tray ? [obj(r.vt_tray)] : [];
  const external = holders
    .map((t) =>
      // The only holder is called 254 in one field and 255 in another.
      spool(
        t,
        holders.length === 1 ? now !== null && now >= 254 * 256 : now === (num(t.id) ?? 255) * 256,
      ),
    )
    .filter((s) => s.material);
  if (!external.length) return ams;
  return [...ams, { name: 'External spool', humidity: null, dryness: null, spools: external }];
}
const letter = (n: number) => String.fromCharCode(65 + (n % 26));

export function read(r: Report, model: Model, serial: string): Reading {
  const error = num(r.print_error) ?? 0;
  let state = STATES[str(r.gcode_state)?.toUpperCase() ?? ''] ?? 'unknown';
  if (state === 'failed' && error === CANCELED) state = 'canceled';
  const busy = state === 'printing' || state === 'paused' || state === 'preparing';
  const stage = num(obj(r.stage)._id) ?? num(r.stg_cur);
  const running = state === 'printing' || state === 'paused';
  const layers = num(r.total_layer_num);
  const minutes = num(r.mc_remaining_time);
  const file = str(r.gcode_file)
    ?.replace(/^.*\//, '')
    .replace(/(\.gcode)?(\.3mf)?$/i, '');
  const rtsp = obj(r.ipcam).rtsp_url;
  const troubles = list(r.hms).flatMap((h) => {
    const [attr, code] = [num(h.attr), num(h.code)];
    return attr === null || code === null ? [] : [trouble(attr, code, serial)];
  });
  return {
    state,
    stage: busy && stage !== null ? (STAGES[stage] ?? null) : null,
    byChoice: state === 'paused' && stage !== null && CHOSEN.includes(stage),
    job: state === 'idle' ? null : (str(r.subtask_name) ?? (file || null)),
    percent:
      state === 'finished'
        ? 100
        : state === 'preparing'
          ? 0
          : Math.max(0, Math.min(100, num(r.mc_percent) ?? 0)),
    minutesLeft: running && minutes !== null && minutes >= 0 ? minutes : null,
    layer: running && layers ? num(r.layer_num) : null,
    layers: running && layers ? layers : null,
    nozzles: nozzlesOf(r),
    bed: warm(num(r.bed_temper), num(r.bed_target_temper)) ?? packed(info(r, 'bed')),
    chamber: !model.chamber
      ? null
      : (packed(info(r, 'ctc')) ?? warm(num(r.chamber_temper), num(r.ctt))),
    speed: state === 'printing' ? (SPEEDS[num(r.spd_lvl) ?? 0] ?? null) : null,
    units: unitsOf(r),
    troubles: troubles.sort((a, b) => RANK[a.severity] - RANK[b.severity]),
    liveview: rtsp === undefined ? null : typeof rtsp === 'string' && /^rtsps?:/i.test(rtsp),
  };
}
const RANK = { critical: 0, warning: 1, info: 2 };
const info = (r: Report, part: string) => obj(obj(obj(r.device)[part]).info).temp;
