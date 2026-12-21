import {
  defineModule,
  type AgentInfo,
  type AgentSample,
  type ColonyEvent,
  type Json,
  type Sdk,
  type StatusState,
} from '@colony/sdk';
import {
  STATE_LABEL,
  byUrgency,
  metricsOf,
  newsOf,
  parseUnits,
  runtime,
  subjectOf,
  unitId,
  viewOf,
  type Kept,
  type Reading,
  type UnitState,
  type UnitView,
} from './units.ts';

/**
 * UPS: uninterruptible power supplies. The reading is done by the agent's `ups` collector,
 * on hosts where it was turned on, from the UPS daemon already running there (NUT's upsd or
 * apcupsd); readings arrive as `agent.sample` events every 30 seconds.
 *
 * Every reading goes into metrics (charge, load, runtime, input voltage, power, on mains).
 * A change between mains and battery sets the status of `ups:<agent>:<name>`, publishes
 * `power.lost` / `battery.depleted` / `power.restored` and, unless turned off, notifies.
 * The last reading per UPS is kept in kv so widgets and the state survive a restart.
 */

const KV = 'unit:';
const kept = new Map<string, Kept>();
/** Why an agent's last attempt failed, while it does. */
const errors = new Map<string, string>();
/** kv is written on a change of state, and otherwise at most this often. */
const SAVE_EVERY_MS = 5 * 60_000;
const saved = new Map<string, number>();
let agentCache: { at: number; list: AgentInfo[] } | null = null;

async function agents(sdk: Sdk, maxAgeMs = 10_000): Promise<AgentInfo[]> {
  if (agentCache && Date.now() - agentCache.at < maxAgeMs) return agentCache.list;
  const list = await sdk.agents.list();
  agentCache = { at: Date.now(), list };
  return list;
}

const STATUS: Record<UnitState, StatusState> = {
  online: 'up',
  onBattery: 'degraded',
  lowBattery: 'down',
  unknown: 'unknown',
};

function describe(r: Reading): string {
  const parts = [
    r.chargePct === null ? '' : `${Math.round(r.chargePct)}% charge`,
    r.runtimeSec === null ? '' : `${runtime(r.runtimeSec)} left`,
  ].filter(Boolean);
  return parts.join(', ');
}

async function save(sdk: Sdk, id: string, k: Kept, force: boolean) {
  const now = Date.now();
  if (!force && now - (saved.get(id) ?? 0) < SAVE_EVERY_MS) return;
  saved.set(id, now);
  await sdk.kv.set(`${KV}${id}`, k as unknown as Json);
}

async function forget(sdk: Sdk, id: string, k: Kept) {
  kept.delete(id);
  saved.delete(id);
  await sdk.kv.delete(`${KV}${id}`);
  // A status has no "forget": say we no longer know.
  await sdk.status
    .set({ subject: subjectOf(k.agentId, k.reading.name), state: 'unknown' })
    .catch(() => {});
}

async function notifyEnabled(sdk: Sdk) {
  const s = await sdk.settings
    .get<{ notify?: boolean }>()
    .catch(() => ({}) as { notify?: boolean });
  return s.notify !== false;
}

export async function onSample(sdk: Sdk, event: ColonyEvent) {
  const s = event.payload as unknown as AgentSample;
  if (s?.collector !== 'ups' || typeof s.agentId !== 'string') return;
  const at = Number.isNaN(Date.parse(event.time)) ? new Date().toISOString() : event.time;
  if (s.error) {
    // The daemon didn't answer. Keep what was last known on show, with the reason.
    errors.set(s.agentId, String(s.error).slice(0, 300));
    return;
  }
  errors.delete(s.agentId);
  const units = parseUnits(s.data);
  const agent = (await agents(sdk, 60_000).catch(() => [])).find((a) => a.id === s.agentId);
  const host = agent?.name ?? s.agentId;

  for (const reading of units) {
    const id = unitId(s.agentId, reading.name);
    const prev = kept.get(id);
    const news = newsOf(prev?.reading.state, reading.state);
    const onBattery = reading.state === 'onBattery' || reading.state === 'lowBattery';
    const next: Kept = {
      agentId: s.agentId,
      reading,
      at,
      // An unknown reading in the middle of an outage doesn't end the outage.
      batterySince: onBattery
        ? (prev?.batterySince ?? at)
        : reading.state === 'unknown'
          ? (prev?.batterySince ?? null)
          : null,
    };
    kept.set(id, next);
    const changed = prev?.reading.state !== reading.state;
    await save(sdk, id, next, changed);
    if (agent) await sdk.metrics.write(metricsOf(viewOf(agent, next, null), at));

    const subject = subjectOf(s.agentId, reading.name);
    if (changed) {
      const detail = describe(reading);
      await sdk.status.set({
        subject,
        state: STATUS[reading.state],
        ...(reading.state === 'online' || reading.state === 'unknown'
          ? {}
          : {
              reason: `${reading.name} on ${host}: ${STATE_LABEL[reading.state]}${detail ? ` (${detail})` : ''}`,
            }),
      });
    }
    if (!news.length) continue;
    const notify = await notifyEnabled(sdk);
    const base = { unit: id, name: reading.name, host };
    for (const n of news) {
      if (n === 'power.restored') {
        const since = prev?.batterySince ? Date.parse(prev.batterySince) : NaN;
        const onBatterySec = Number.isNaN(since)
          ? null
          : Math.max(0, Math.round((Date.parse(at) - since) / 1000));
        await sdk.events.publish(
          n,
          { ...base, ...(onBatterySec === null ? {} : { onBatterySec }) },
          { subject },
        );
        if (notify)
          await sdk.notify({
            title: `${reading.name} on ${host} is back on mains`,
            body:
              onBatterySec === null
                ? describe(reading)
                : `It ran on battery for ${runtime(onBatterySec)}. ${describe(reading)}`.trim(),
            severity: 'info',
            subject,
            dedupKey: `${subject}:restored:${at}`,
          });
        continue;
      }
      await sdk.events.publish(
        n,
        { ...base, chargePct: reading.chargePct, runtimeSec: reading.runtimeSec },
        { subject },
      );
      if (notify)
        await sdk.notify({
          title:
            n === 'power.lost'
              ? `${reading.name} on ${host} is on battery`
              : `${reading.name} on ${host}: the battery is low`,
          body: describe(reading) || 'The mains power is out.',
          severity: n === 'power.lost' ? 'warning' : 'critical',
          subject,
          dedupKey: `${subject}:${n}:${next.batterySince}`,
        });
    }
  }

  // A UPS the daemon no longer lists (unplugged, renamed) goes.
  const names = new Set(units.map((u) => unitId(s.agentId, u.name)));
  for (const [id, k] of [...kept]) {
    if (k.agentId === s.agentId && !names.has(id)) await forget(sdk, id, k);
  }
}

/** Drop the units of agents that are gone or no longer read a UPS. */
async function prune(sdk: Sdk) {
  const reading = new Set(
    (await agents(sdk, 0)).filter((a) => a.collectors.includes('ups')).map((a) => a.id),
  );
  for (const [id, k] of [...kept]) {
    if (!reading.has(k.agentId)) await forget(sdk, id, k);
  }
  for (const id of [...errors.keys()]) if (!reading.has(id)) errors.delete(id);
}

async function views(sdk: Sdk): Promise<UnitView[]> {
  const byId = new Map((await agents(sdk)).map((a) => [a.id, a]));
  const out: UnitView[] = [];
  for (const k of kept.values()) {
    const a = byId.get(k.agentId);
    if (a) out.push(viewOf(a, k, errors.get(k.agentId) ?? null));
  }
  return out.sort(byUrgency);
}

/** Hosts that should be reading a UPS but have none to show, and why. */
async function waiting(sdk: Sdk): Promise<{ host: string; error: string | null }[]> {
  const have = new Set([...kept.values()].map((k) => k.agentId));
  return (await agents(sdk))
    .filter((a) => a.collectors.includes('ups') && !have.has(a.id))
    .map((a) => ({ host: a.name, error: errors.get(a.id) ?? null }));
}

function pick(all: UnitView[], id: Json | undefined) {
  if (typeof id === 'string' && id) return all.find((u) => u.id === id) ?? null;
  return all[0] ?? null;
}

const RANGES = { '24h': 1, '7d': 7, '30d': 30 } as const;
export type Range = keyof typeof RANGES;
const rangeOf = (v: Json | undefined): Range =>
  typeof v === 'string' && v in RANGES ? (v as Range) : '24h';

export interface History {
  range: Range;
  x: number[];
  charge: (number | null)[];
  load: (number | null)[];
}

export async function history(sdk: Sdk, u: UnitView, range: Range): Promise<History> {
  const from = new Date(Date.now() - RANGES[range] * 86400_000).toISOString();
  const tags = { agent: u.agentId, ups: u.name };
  const rows = await Promise.all(
    (['ups.charge', 'ups.load'] as const).map((key) =>
      sdk.metrics
        .query({ key, from, resolution: range === '24h' ? '5m' : '1h', agg: 'avg', tags })
        .catch(() => []),
    ),
  );
  const times = [...new Set(rows.flatMap((r) => r.map((p) => p.time)))].sort();
  const maps = rows.map((r) => new Map(r.map((p) => [p.time, p.value])));
  const round = (v: number | undefined) => (v === undefined ? null : Math.round(v * 10) / 10);
  return {
    range,
    x: times.map((t) => Math.round(Date.parse(t) / 1000)),
    charge: times.map((t) => round(maps[0]!.get(t))),
    load: times.map((t) => round(maps[1]!.get(t))),
  };
}

export interface StatusData {
  unit: UnitView | null;
  /** When there is no unit: hosts that read a UPS daemon but found nothing, and why. */
  waiting: { host: string; error: string | null }[];
}
export interface HistoryData extends StatusData {
  history: History | null;
}
export interface DeviceData {
  units: UnitView[];
  history: History | null;
  error: string | null;
}

const MOCK_UNIT: UnitView = {
  id: 'rack/ups',
  agentId: 'rack',
  host: 'rack-01',
  deviceId: null,
  online: true,
  name: 'ups',
  source: 'nut',
  model: 'Smart-UPS 1500',
  state: 'online',
  flags: ['OL'],
  replaceBattery: false,
  chargePct: 100,
  runtimeSec: 2520,
  loadPct: 24,
  inputV: 231,
  outputV: 230,
  batteryV: 27.2,
  powerW: 240,
  nominalW: 1000,
  at: new Date(0).toISOString(),
  batterySince: null,
  error: null,
};

export default defineModule({
  async onEnable(sdk) {
    kept.clear();
    errors.clear();
    saved.clear();
    agentCache = null;
    for (const { value } of await sdk.kv.list(KV)) {
      const k = value as unknown as Kept;
      if (k && typeof k.agentId === 'string' && k.reading && typeof k.reading.name === 'string')
        kept.set(unitId(k.agentId, k.reading.name), k);
    }
    sdk.events.subscribe('agent.sample', (e) => onSample(sdk, e));
    sdk.schedule.every('1h', () => prune(sdk), { name: 'prune' });
  },

  async onDisable(sdk) {
    // The newest state, for the next start.
    for (const [id, k] of kept)
      await sdk.kv.set(`${KV}${id}`, k as unknown as Json).catch(() => {});
  },

  widgets: {
    async status(options, { sdk }): Promise<StatusData> {
      const unit = pick(await views(sdk), options.unit);
      return { unit, waiting: unit ? [] : await waiting(sdk) };
    },
    async history(options, { sdk }): Promise<HistoryData> {
      const unit = pick(await views(sdk), options.unit);
      return {
        unit,
        waiting: unit ? [] : await waiting(sdk),
        history: unit ? await history(sdk, unit, rangeOf(options.range)) : null,
      };
    },
  },

  deviceSections: {
    async device(device, { sdk }): Promise<DeviceData> {
      if (!device.agentId) return { units: [], history: null, error: null };
      const units = (await views(sdk)).filter((u) => u.agentId === device.agentId);
      return {
        units,
        history: units[0] ? await history(sdk, units[0], '24h') : null,
        error: errors.get(device.agentId) ?? null,
      };
    },
  },

  lookups: {
    async units(query, { sdk }) {
      const q = query.trim().toLowerCase();
      return (await views(sdk))
        .filter((u) => !q || `${u.name} ${u.host} ${u.model}`.toLowerCase().includes(q))
        .map((u) => ({
          label: `${u.name} on ${u.host}`,
          detail: u.model,
          value: { unit: u.id },
        }));
    },
  },

  mock: {
    widgets: {
      status: (): StatusData => ({ unit: MOCK_UNIT, waiting: [] }),
      history: (): HistoryData => {
        const now = Math.round(Date.now() / 1000);
        const x = Array.from({ length: 48 }, (_, i) => now - (47 - i) * 1800);
        return {
          unit: MOCK_UNIT,
          waiting: [],
          history: {
            range: '24h',
            x,
            charge: x.map((_, i) =>
              i > 20 && i < 24 ? 100 - (i - 20) * 12 : i >= 24 && i < 30 ? 64 + (i - 24) * 6 : 100,
            ),
            load: x.map((_, i) => 22 + (i % 5)),
          },
        };
      },
    },
  },
});
