import type { AgentInfo, Json, MetricSample } from '@colony/sdk';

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

/** What the module keeps per UPS between samples (and restarts). */
export interface Kept {
  agentId: string;
  reading: Reading;
  /** When Colony got the reading. */
  at: string;
  /** When it left mains, while it is on battery. */
  batterySince: string | null;
}

export interface UnitView extends Reading {
  /** `<agentId>/<name>`: what widget options and lookups name. */
  id: string;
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
export const subjectOf = (agentId: string, name: string) => `ups:${agentId}:${name}`;

const STATES: UnitState[] = ['online', 'onBattery', 'lowBattery', 'unknown'];
const num = (v: unknown, min = -1e9, max = 1e9): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

/** The units of a sample; what isn't a UPS reading is dropped. */
export function parseUnits(data: Json | undefined): Reading[] {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const units = (data as Record<string, Json>).units;
  if (!Array.isArray(units)) return [];
  const out: Reading[] = [];
  const seen = new Set<string>();
  for (const raw of units.slice(0, 16)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const u = raw as Record<string, Json>;
    const name = text(u.name, 64);
    // The agent only sends names of letters, digits, `-`, `_` and `.`; a subject can't have spaces.
    if (!/^[A-Za-z0-9._-]+$/.test(name) || seen.has(name)) continue;
    seen.add(name);
    out.push({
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

export function viewOf(a: AgentInfo, k: Kept, error: string | null): UnitView {
  return {
    ...k.reading,
    id: unitId(a.id, k.reading.name),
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

/** History: one point per reading and number, tagged with the agent and the UPS. */
export function metricsOf(v: UnitView, at: string): MetricSample[] {
  const base = {
    time: at,
    tags: { agent: v.agentId, ups: v.name },
    ...(v.deviceId !== null ? { deviceId: v.deviceId } : {}),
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

/** Worst first, then by host and name. */
const RANK: Record<UnitState, number> = { lowBattery: 0, onBattery: 1, unknown: 2, online: 3 };
export const byUrgency = (a: UnitView, b: UnitView) =>
  RANK[a.state] - RANK[b.state] || a.host.localeCompare(b.host) || a.name.localeCompare(b.name);
