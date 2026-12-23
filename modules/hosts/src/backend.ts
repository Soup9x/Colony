import {
  defineModule,
  type AgentInfo,
  type AgentSample,
  type ColonyEvent,
  type Json,
  type Sdk,
} from '@colony/sdk';
import {
  attentionOf,
  byName,
  cellsOf,
  hostView,
  metricsOf,
  parseReading,
  type HostView,
  type Snapshot,
} from './hosts.ts';

/**
 * Host stats: CPU, memory, disks, network and load of every host whose agent has the
 * `system` collector, Beszel-style: bars in the Devices list, widgets, and a section on each
 * device's page. Readings arrive as `agent.sample` events (every 15 s); the
 * latest per host is kept in memory (and in kv, so a restart doesn't blank the page). Once a
 * minute a host's numbers go into metrics, for the charts on its device page.
 */

const snaps = new Map<string, Snapshot>();
const written = new Map<string, number>();
let agentCache: { at: number; list: AgentInfo[] } | null = null;

const KV = 'host:';
const METRICS_EVERY_MS = 60_000;
const SAVE_EVERY_MS = 5 * 60_000;
const saved = new Map<string, number>();

async function agents(sdk: Sdk, maxAgeMs = 10_000): Promise<AgentInfo[]> {
  if (agentCache && Date.now() - agentCache.at < maxAgeMs) return agentCache.list;
  const list = await sdk.agents.list();
  agentCache = { at: Date.now(), list };
  return list;
}

async function hosts(sdk: Sdk): Promise<HostView[]> {
  const now = Date.now();
  return (await agents(sdk))
    .filter((a) => a.collectors.includes('system'))
    .map((a) => hostView(a, snaps.get(a.id), now))
    .sort(byName);
}

export async function onSample(sdk: Sdk, event: ColonyEvent) {
  const s = event.payload as unknown as AgentSample;
  if (s?.collector !== 'system' || typeof s.agentId !== 'string') return;
  // Colony's clock, not the host's: a host whose clock is off still looks live, and its
  // history lines up with every other host's. The agent sends readings as it takes them.
  const at = Number.isNaN(Date.parse(event.time)) ? new Date().toISOString() : event.time;
  const agentAt = typeof s.at === 'string' && !Number.isNaN(Date.parse(s.at)) ? s.at : undefined;
  const prev = snaps.get(s.agentId);
  if (s.error) {
    snaps.set(s.agentId, {
      agentId: s.agentId,
      at,
      ...(agentAt ? { agentAt } : {}),
      reading: prev?.reading ?? null,
      error: String(s.error).slice(0, 500),
    });
    return;
  }
  const reading = parseReading(s.data);
  if (!reading) {
    sdk.log.warn('ignored a malformed system reading', { agent: s.agentId });
    return;
  }
  const snap: Snapshot = { agentId: s.agentId, at, ...(agentAt ? { agentAt } : {}), reading };
  snaps.set(s.agentId, snap);
  const now = Date.now();
  if (now - (written.get(s.agentId) ?? 0) >= METRICS_EVERY_MS && reading.cpuPercent !== undefined) {
    const agent = (await agents(sdk, 60_000).catch(() => [])).find((a) => a.id === s.agentId);
    if (agent) {
      written.set(s.agentId, now);
      const samples = metricsOf(hostView(agent, snap, now), at);
      if (samples.length) await sdk.metrics.write(samples);
    }
  }
  if (!prev || now - (saved.get(s.agentId) ?? 0) > SAVE_EVERY_MS) {
    saved.set(s.agentId, now);
    await sdk.kv.set(`${KV}${s.agentId}`, snap as unknown as Json);
  }
}

async function prune(sdk: Sdk) {
  const keep = new Set((await agents(sdk, 0)).map((a) => a.id));
  for (const id of [...snaps.keys()]) {
    if (keep.has(id)) continue;
    snaps.delete(id);
    written.delete(id);
    saved.delete(id);
    await sdk.kv.delete(`${KV}${id}`);
  }
}

function pick(all: HostView[], id: Json | undefined) {
  if (typeof id === 'string' && id) return all.find((h) => h.agentId === id) ?? null;
  return all[0] ?? null;
}

const HISTORY = { '1h': 3600_000, '24h': 86400_000, '7d': 7 * 86400_000 } as const;

type Range = keyof typeof HISTORY;
const isRange = (r: string | undefined): r is Range => r !== undefined && Object.hasOwn(HISTORY, r);

/** More disks than this on one chart can't be told apart: the fullest are drawn. */
const CHART_DISKS = 4;

/** A device's history for its charts: every series on the same times. */
export async function history(sdk: Sdk, deviceId: number, range: Range, host: HostView) {
  const from = new Date(Date.now() - HISTORY[range]).toISOString();
  const keys = ['host.cpu', 'host.mem', 'host.disk', 'host.net.rx', 'host.net.tx'] as const;
  // With one disk, `host.disk` is that disk.
  const mounts =
    host.disks.length > 1
      ? [...host.disks]
          .sort((a, b) => b.percent - a.percent)
          .slice(0, CHART_DISKS)
          .map((d) => d.mount)
      : [];
  const rows = await Promise.all(
    [
      ...keys.map((key) => ({ key })),
      ...mounts.map((mount) => ({ key: 'host.disk.mount', tags: { mount } })),
    ].map((q) => sdk.metrics.query({ ...q, deviceId, from, agg: 'avg' }).catch(() => [])),
  );
  const times = [...new Set(rows.flatMap((r) => r.map((p) => p.time)))].sort();
  const at = (i: number) => new Map(rows[i]!.map((p) => [p.time, p.value]));
  const maps = rows.map((_, i) => at(i));
  return {
    range,
    x: times.map((t) => Math.round(Date.parse(t) / 1000)),
    cpu: times.map((t) => maps[0]!.get(t) ?? null),
    mem: times.map((t) => maps[1]!.get(t) ?? null),
    disk: times.map((t) => maps[2]!.get(t) ?? null),
    rx: times.map((t) => maps[3]!.get(t) ?? null),
    tx: times.map((t) => maps[4]!.get(t) ?? null),
    disks: mounts.map((mount, i) => ({
      mount,
      values: times.map((t) => maps[keys.length + i]!.get(t) ?? null),
    })),
  };
}

export default defineModule({
  async onEnable(sdk) {
    snaps.clear();
    written.clear();
    saved.clear();
    agentCache = null;
    for (const { value } of await sdk.kv.list(KV)) {
      const s = value as unknown as Snapshot;
      if (s && typeof s.agentId === 'string') snaps.set(s.agentId, s);
    }
    sdk.events.subscribe('agent.sample', (e) => onSample(sdk, e));
    sdk.schedule.every('10m', () => prune(sdk), { name: 'prune' });
  },

  deviceColumns: {
    async stats(devices, { sdk }) {
      const byAgent = new Map((await hosts(sdk)).map((h) => [h.agentId, h]));
      const out: Record<number, ReturnType<typeof cellsOf>> = {};
      for (const d of devices) {
        const h = d.agentId ? byAgent.get(d.agentId) : undefined;
        if (h) out[d.id] = cellsOf(h, sdk.format);
      }
      return out;
    },
  },

  widgets: {
    async overview(_options, { sdk }) {
      return { hosts: await hosts(sdk) };
    },
    async host(options, { sdk }) {
      return { host: pick(await hosts(sdk), options.host) };
    },
  },

  deviceSections: {
    async device(device, { sdk, params }) {
      if (!device.agentId) return { host: null, history: null, empty: true };
      const host = (await hosts(sdk)).find((h) => h.agentId === device.agentId) ?? null;
      const range = isRange(params.range) ? params.range : '24h';
      return {
        host,
        history: host ? await history(sdk, device.id, range, host) : null,
        empty: !host,
      };
    },
  },

  async attention({ sdk }) {
    return attentionOf(await hosts(sdk), sdk.format);
  },

  lookups: {
    async hosts(query, { sdk }) {
      const q = query.trim().toLowerCase();
      return (await hosts(sdk))
        .filter(
          (h) => !q || h.name.toLowerCase().includes(q) || h.hostname?.toLowerCase().includes(q),
        )
        .map((h) => ({
          label: h.name,
          detail: h.os ?? '',
          value: { host: h.agentId },
        }));
    },
  },
});
