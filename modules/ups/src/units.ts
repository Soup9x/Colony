import type { AgentInfo, AgentTarget, Json, MetricSample } from '@colony/sdk';

/** UPS's pure parts: what the agent sends, what a widget shows, and what counts as news. */

export type UnitState = 'online' | 'onBattery' | 'lowBattery' | 'unknown';

/** One UPS as the agent's `ups` collector reports it. */
export interface Reading {
  name: string;
  source: 'nut' | 'apcupsd';
  model: string;
  state: UnitState;
  flags: string[];
  replaceBattery: boolean;
  chargePct: number | null;
  runtimeSec: number | null;
  loadPct: number | null;
  inputV: number | null;
  outputV: number | null;
  batteryV: number | null;
  powerW: number | null;
  nominalW: number | null;
}

/** A UPS added in Colony: which device reads it, where, and what it powers. */
export interface Entry {
  id: string;
  name: string;
  /** The agent that reads it. */
  agentId: string;
  source: 'nut' | 'apcupsd';
  /** `host:port`, or empty for the reading device itself. */
  address: string;
  /** Its name on a NUT server, or empty for the only one. */
  unit: string;
  /** Devices it powers. */
  powers: number[];
}

/** What the module keeps per UPS between samples (and restarts). */
export interface Kept {
  agentId: string;
  /** The added UPS this is a reading of; absent for one a host found by itself. */
  entry?: string;
  reading: Reading;
  /** When Colony got the reading. */
  at: string;
  /** When it left mains, while it is on battery. */
  batterySince: string | null;
}

export interface UnitView extends Reading {
  /** The added UPS's id, or `<agentId>/<name>`: what widget options and lookups name. */
  id: string;
  /** What to call it: the name it was given, or the daemon's name and the host. */
  title: string;
  /** Names of the devices it powers. */
  powers: string[];
  agentId: string;
  host: string;
  deviceId: number | null;
  /** The agent is connected. */
  online: boolean;
  at: string;
  batterySince: string | null;
  /** The agent's last attempt to read the daemon failed. */
  error: string | null;
}

export const unitId = (agentId: string, name: string) => `${agentId}/${name}`;
/** The status subject of a UPS. */
export const subjectOf = (k: Pick<Kept, 'agentId' | 'entry'>, name: string) =>
  k.entry ? `ups:${k.entry}` : `ups:${k.agentId}:${name}`;
export const keyOf = (k: Kept) => k.entry ?? unitId(k.agentId, k.reading.name);

export const LIMITS = { entries: 32, perAgent: 16, powers: 100 };
const PORT = { nut: 3493, apcupsd: 3551 };

/** "nas", "nas:3493", "10.0.0.5", "fd00::5" or "[fd00::5]:3493" → `host:port`. Empty stays empty. */
export function parseAddress(
  raw: string,
  source: Entry['source'],
): { address: string } | { error: string } {
  const s = raw.trim();
  if (!s) return { address: '' };
  const bad = {
    error: `"${s.slice(0, 80)}" isn't an address. Use a name or IP, like nas or nas:${PORT[source]}.`,
  };
  const v6 =
    /^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/i.exec(s) ?? /^([0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*)$/i.exec(s);
  const m = v6 ?? /^([a-z0-9](?:[a-z0-9._-]{0,251}[a-z0-9])?)(?::(\d{1,5}))?$/i.exec(s);
  if (!m) return bad;
  const port = m[2] ? Number(m[2]) : PORT[source];
  if (port < 1 || port > 65535) return bad;
  return { address: v6 ? `[${m[1]}]:${port}` : `${m[1]}:${port}` };
}

/** What each agent has to read (sdk.agents.setTargets). */
export function targetsOf(entries: Iterable<Entry>): Record<string, AgentTarget[]> {
  const out: Record<string, AgentTarget[]> = {};
  for (const e of entries)
    (out[e.agentId] ??= []).push({ id: e.id, source: e.source, address: e.address, unit: e.unit });
  return out;
}

/** A short id from the name, not taken yet. */
export function newId(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'ups';
  for (let i = 1; ; i++) {
    const id = i === 1 ? base : `${base}-${i}`;
    if (!used.has(id)) return id;
  }
}

const STATES: UnitState[] = ['online', 'onBattery', 'lowBattery', 'unknown'];
const num = (v: unknown, min = -1e9, max = 1e9): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

const TARGET = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The added UPSes that couldn't be read, and why. Id '' is the host's own daemon. */
export function parseFailed(data: Json | undefined): { target: string; error: string }[] {
  const failed = (data as { failed?: Json } | null | undefined)?.failed;
  if (!Array.isArray(failed)) return [];
  return failed.slice(0, 32).flatMap((f) => {
    const { target, error } = (f ?? {}) as Record<string, Json>;
    const id = text(target, 64);
    return id === '' || TARGET.test(id) ? [{ target: id, error: text(error, 300) }] : [];
  });
}

/** The units of a sample; what isn't a UPS reading is dropped. */
export function parseUnits(data: Json | undefined): (Reading & { target?: string })[] {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const units = (data as Record<string, Json>).units;
  if (!Array.isArray(units)) return [];
  const out: (Reading & { target?: string })[] = [];
  const seen = new Set<string>();
  for (const raw of units.slice(0, 32)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const u = raw as Record<string, Json>;
    const name = text(u.name, 64);
    // The agent only sends names of letters, digits, `-`, `_` and `.`; a subject can't have spaces.
    const target = text(u.target, 64);
    if (!/^[A-Za-z0-9._-]+$/.test(name) || (target && !TARGET.test(target))) continue;
    const key = target ? `target ${target}` : name;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      ...(target ? { target } : {}),
      name,
      source: u.source === 'apcupsd' ? 'apcupsd' : 'nut',
      model: text(u.model, 200),
      state: STATES.includes(u.state as UnitState) ? (u.state as UnitState) : 'unknown',
      flags: Array.isArray(u.flags)
        ? u.flags.filter((f): f is string => typeof f === 'string').slice(0, 12)
        : [],
      replaceBattery: u.replaceBattery === true,
      chargePct: num(u.chargePct, 0, 100),
      runtimeSec: num(u.runtimeSec, 0),
      loadPct: num(u.loadPct, 0, 1000),
      inputV: num(u.inputV, 0),
      outputV: num(u.outputV, 0),
      batteryV: num(u.batteryV, 0),
      powerW: num(u.powerW, 0),
      nominalW: num(u.nominalW, 0),
    });
  }
  return out;
}

export function viewOf(
  a: AgentInfo,
  k: Kept,
  error: string | null,
  added?: { name: string; powers: string[] },
): UnitView {
  return {
    ...k.reading,
    id: keyOf(k),
    title: added?.name ?? `${k.reading.name} on ${a.name}`,
    powers: added?.powers ?? [],
    agentId: a.id,
    host: a.name,
    deviceId: a.deviceId,
    online: a.online,
    at: k.at,
    batterySince: k.batterySince,
    error,
  };
}

const onBattery = (s: UnitState) => s === 'onBattery' || s === 'lowBattery';

export type News = 'power.lost' | 'battery.depleted' | 'power.restored';

/**
 * What changed between two readings of a UPS that is worth telling. `prev` is undefined for
 * a UPS seen for the first time: one that is already on battery is news, one on mains isn't.
 * A UPS whose driver lost it (`unknown`) says nothing either way.
 */
export function newsOf(prev: UnitState | undefined, next: UnitState): News[] {
  if (next === 'unknown' || prev === next) return [];
  const was = prev === undefined || prev === 'unknown' ? undefined : prev;
  if (next === 'online') return was && onBattery(was) ? ['power.restored'] : [];
  const out: News[] = [];
  if (!was || was === 'online') out.push('power.lost');
  if (next === 'lowBattery') out.push('battery.depleted');
  return out;
}

/** What its history is found by. An added UPS keeps it when another device reads it. */
export const tagsOf = (k: Kept): Record<string, string> =>
  k.entry ? { ups: k.entry } : { agent: k.agentId, ups: k.reading.name };

/** History: one point per reading and number. */
export function metricsOf(v: UnitView, k: Kept, at: string): MetricSample[] {
  const base = {
    time: at,
    tags: tagsOf(k),
    // An added UPS isn't its reader's: another device can take over reading it.
    ...(v.deviceId !== null && !k.entry ? { deviceId: v.deviceId } : {}),
  };
  const out: MetricSample[] = [];
  const add = (key: string, value: number | null) => {
    if (value !== null) out.push({ key, value, ...base });
  };
  add('ups.charge', v.chargePct);
  add('ups.load', v.loadPct);
  add('ups.runtime', v.runtimeSec === null ? null : Math.round(v.runtimeSec / 6) / 10); // minutes
  add('ups.input_v', v.inputV);
  add('ups.power', v.powerW);
  // 1 on mains, 0 on battery: alert rules and "how long was it out" read this.
  if (v.state !== 'unknown') add('ups.on_mains', v.state === 'online' ? 1 : 0);
  return out;
}

/** "42 min", "1 h 5 min", "50 s". */
export function runtime(sec: number | null): string {
  if (sec === null) return '—';
  if (sec < 90) return `${Math.round(sec)} s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

export const STATE_LABEL: Record<UnitState, string> = {
  online: 'On mains',
  onBattery: 'On battery',
  lowBattery: 'Battery low',
  unknown: 'No reading',
};

/** Worst first, then by name. */
const RANK: Record<UnitState, number> = { lowBattery: 0, onBattery: 1, unknown: 2, online: 3 };
export const byUrgency = (a: UnitView, b: UnitView) =>
  RANK[a.state] - RANK[b.state] || a.title.localeCompare(b.title);
