import {
  defineModule,
  type AgentInfo,
  type AgentSample,
  type ColonyEvent,
  type Json,
  type Sdk,
} from '@colony/sdk';
import { byName, hostView, metricsOf, parseRun, type HostView, type Last } from './speed.ts';

/**
 * Speed test: the internet connection's download, upload, ping and jitter. The measuring is
 * done by the agent's `speedtest` collector, on hosts where it was turned on, on
 * the schedule the core keeps per host; runs arrive as `agent.sample` events. The last one per host is kept in kv (the
 * widgets show it), every run goes into metrics (the charts, and alert rules).
 *
 * The agent reports its last run again whenever it reconnects, so a run is told apart by
 * when it was measured.
 */

const last = new Map<string, Last>();
let agentCache: { at: number; list: AgentInfo[] } | null = null;
const KV = 'last:';

async function agents(sdk: Sdk, maxAgeMs = 10_000): Promise<AgentInfo[]> {
  if (agentCache && Date.now() - agentCache.at < maxAgeMs) return agentCache.list;
  const list = await sdk.agents.list();
  agentCache = { at: Date.now(), list };
  return list;
}

async function hosts(sdk: Sdk): Promise<HostView[]> {
  return (await agents(sdk))
    .filter((a) => a.collectors.includes('speedtest'))
    .map((a) => hostView(a, last.get(a.id)))
    .sort(byName);
}

export async function onSample(sdk: Sdk, event: ColonyEvent) {
  const s = event.payload as unknown as AgentSample;
  if (s?.collector !== 'speedtest' || typeof s.agentId !== 'string') return;
  const at = Number.isNaN(Date.parse(event.time)) ? new Date().toISOString() : event.time;
  const prev = last.get(s.agentId);
  let next: Last;
  if (s.error) {
    // Keep the last good run on show, with the reason the newest attempt failed.
    next = {
      agentId: s.agentId,
      at: prev?.at ?? at,
      run: prev?.run ?? null,
      error: String(s.error).slice(0, 500),
    };
  } else {
    const run = parseRun(s.data);
    if (!run) {
      sdk.log.warn('ignored a malformed speed test result', { agent: s.agentId });
      return;
    }
    if (prev?.run?.measuredAt === run.measuredAt && !prev.error) return; // the same run again
    const fresh = prev?.run?.measuredAt !== run.measuredAt;
    next = { agentId: s.agentId, at: fresh ? at : prev!.at, run };
    if (fresh) {
      const agent = (await agents(sdk, 60_000).catch(() => [])).find((a) => a.id === s.agentId);
      if (agent) await sdk.metrics.write(metricsOf(hostView(agent, next), at));
    }
  }
  last.set(s.agentId, next);
  await sdk.kv.set(`${KV}${s.agentId}`, next as unknown as Json);
}

async function prune(sdk: Sdk) {
  const keep = new Set((await agents(sdk, 0)).map((a) => a.id));
  for (const id of [...last.keys()]) {
    if (keep.has(id)) continue;
    last.delete(id);
    await sdk.kv.delete(`${KV}${id}`);
  }
}

function pick(all: HostView[], id: Json | undefined) {
  if (typeof id === 'string' && id) return all.find((h) => h.agentId === id) ?? null;
  return all[0] ?? null;
}

const RANGES = { '24h': 86400_000, '7d': 7 * 86400_000, '30d': 30 * 86400_000 } as const;
export type Range = keyof typeof RANGES;

export interface History {
  range: Range;
  x: number[];
  down: (number | null)[];
  up: (number | null)[];
  ping: (number | null)[];
}

/** A host's runs in a period: one series per number, on shared times. */
export async function history(sdk: Sdk, agentId: string, range: Range): Promise<History> {
  const from = new Date(Date.now() - RANGES[range]).toISOString();
  const keys = ['speedtest.down', 'speedtest.up', 'speedtest.ping'] as const;
  const rows = await Promise.all(
    keys.map((key) =>
      sdk.metrics.query({ key, from, agg: 'avg', tags: { agent: agentId } }).catch(() => []),
    ),
  );
  const times = [...new Set(rows.flatMap((r) => r.map((p) => p.time)))].sort();
  const maps = rows.map((r) => new Map(r.map((p) => [p.time, p.value])));
  return {
    range,
    x: times.map((t) => Math.round(Date.parse(t) / 1000)),
    down: times.map((t) => maps[0]!.get(t) ?? null),
    up: times.map((t) => maps[1]!.get(t) ?? null),
    ping: times.map((t) => maps[2]!.get(t) ?? null),
  };
}

const rangeOf = (v: Json | undefined): Range =>
  typeof v === 'string' && v in RANGES ? (v as Range) : '7d';

export default defineModule({
  async onEnable(sdk) {
    last.clear();
    agentCache = null;
    for (const { value } of await sdk.kv.list(KV)) {
      const l = value as unknown as Last;
      if (l && typeof l.agentId === 'string') last.set(l.agentId, l);
    }
    sdk.events.subscribe('agent.sample', (e) => onSample(sdk, e));
    sdk.schedule.every('1h', () => prune(sdk), { name: 'prune' });
  },

  widgets: {
    async latest(options, { sdk }) {
      return { host: pick(await hosts(sdk), options.host) };
    },
    async history(options, { sdk }) {
      const host = pick(await hosts(sdk), options.host);
      const range = rangeOf(options.range);
      return { host, history: host ? await history(sdk, host.agentId, range) : null };
    },
  },

  deviceSections: {
    async device(device, { sdk }) {
      if (!device.agentId) return { host: null, history: null, os: null };
      const host = (await hosts(sdk)).find((h) => h.agentId === device.agentId) ?? null;
      // The agent's OS, so the "turn it on" hint gives this host's command.
      const os = (await agents(sdk)).find((a) => a.id === device.agentId)?.os ?? null;
      return { host, history: host ? await history(sdk, host.agentId, '7d') : null, os };
    },
  },

  lookups: {
    async hosts(query, { sdk }) {
      const q = query.trim().toLowerCase();
      return (await hosts(sdk))
        .filter((h) => !q || h.name.toLowerCase().includes(q))
        .map((h) => ({ label: h.name, detail: h.server ?? '', value: { host: h.agentId } }));
    },
  },
});
