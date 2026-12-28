import {
  defineModule,
  type ActionContext,
  type AgentInfo,
  type AgentSample,
  type ColonyEvent,
  type Json,
  type MetricQuery,
  type Sdk,
} from '@colony/sdk';
import {
  attentionOf,
  changes,
  hostView,
  isRunning,
  LIVE_FIELDS,
  METRICS,
  metricsOf,
  parseReading,
  parseTarget,
  target,
  totals,
  withoutDocker,
  type Change,
  type Container,
  type ContainerDetail,
  type HostView,
  type Reading,
  type Snapshot,
} from './docker.ts';

/**
 * Docker: containers on every host whose agent has the `docker` collector. Readings arrive as
 * `agent.sample` events (every 15 s); the latest per host is kept in memory and in kv (so a
 * restart doesn't blank the page), saved when something changed or every few minutes.
 * Start/stop/restart go to the agent through ctx.agents.act, only from the module's actions,
 * which the user confirms; the agent refuses them unless installed with --allow-actions.
 */

const snaps = new Map<string, Snapshot>();
const saved = new Map<string, number>();
const written = new Map<string, number>();
/**
 * Per host, what actions just did to its containers, by name. An agent takes one reading at a
 * time, so only the first one after an action can have begun before it finished.
 */
const acted = new Map<string, Map<string, { at: number; container: Container }>>();
/** A reading takes at most one interval (15 s); one that comes later is newer than the action. */
const ACTED_MS = 20_000;
let agentCache: { at: number; list: AgentInfo[] } | null = null;

const SAVE_EVERY_MS = 5 * 60_000;
const KV = 'host:';
const METRICS_EVERY_MS = 60_000;
/** What the core takes in one write. */
const SAMPLES_PER_WRITE = 1000;

async function agents(sdk: Sdk, maxAgeMs = 10_000): Promise<AgentInfo[]> {
  if (agentCache && Date.now() - agentCache.at < maxAgeMs) return agentCache.list;
  const list = await sdk.agents.list();
  agentCache = { at: Date.now(), list };
  return list;
}

/** Hosts whose agent has the docker collector, by name. */
async function hosts(sdk: Sdk): Promise<HostView[]> {
  const now = Date.now();
  return (await agents(sdk))
    .filter((a) => a.collectors.includes('docker'))
    .map((a) => hostView(a, snaps.get(a.id), now))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function save(sdk: Sdk, snap: Snapshot) {
  saved.set(snap.agentId, Date.now());
  await sdk.kv.set(`${KV}${snap.agentId}`, snap as unknown as Json);
}

async function publish(sdk: Sdk, agentId: string, c: Change, via?: 'colony') {
  const host = agentCache?.list.find((a) => a.id === agentId)?.name ?? agentId;
  await sdk.events.publish(
    c.type,
    {
      agentId,
      host,
      name: c.container.name,
      id: c.container.id,
      image: c.container.image,
      state: c.container.state,
      ...(c.previous ? { previous: c.previous } : {}),
      ...(via ? { via } : {}),
    },
    { subject: target(agentId, c.container.name) },
  );
}

export async function onSample(sdk: Sdk, event: ColonyEvent) {
  const s = event.payload as unknown as AgentSample;
  if (s?.collector !== 'docker' || typeof s.agentId !== 'string') return;
  const prev = snaps.get(s.agentId);
  const done = acted.get(s.agentId);
  acted.delete(s.agentId);
  // Colony's clock, not the host's: a host whose clock is off still looks live.
  const at = Number.isNaN(Date.parse(event.time)) ? new Date().toISOString() : event.time;
  if (s.error) {
    // Keep what we last saw, with the error.
    snaps.set(s.agentId, {
      agentId: s.agentId,
      at,
      reading: prev?.reading ?? null,
      error: String(s.error).slice(0, 500),
    });
    return;
  }
  const reading = parseReading(s.data);
  if (!reading) {
    sdk.log.warn('ignored a malformed docker reading', { agent: s.agentId });
    return;
  }
  // Begun before an action finished: it still has the state from before.
  if (done)
    reading.containers = reading.containers.map((c) => {
      const a = done.get(c.name);
      const outdated =
        a &&
        a.container.id === c.id &&
        Date.now() - a.at < ACTED_MS &&
        isRunning(a.container.state) !== isRunning(c.state);
      return outdated ? a.container : c;
    });
  const next: Snapshot = { agentId: s.agentId, at, reading };
  snaps.set(s.agentId, next);
  const found = changes(prev?.reading ?? null, reading);
  if (found.length) await agents(sdk, 60_000).catch(() => null); // host names for the events
  // A host's first reading after a restart of Colony matches the saved one; a burst (a whole
  // Compose project coming up) is capped.
  for (const c of found.slice(0, 50)) await publish(sdk, s.agentId, c);
  if (found.length || !prev || Date.now() - (saved.get(s.agentId) ?? 0) > SAVE_EVERY_MS)
    await save(sdk, next);
  await record(sdk, next, reading);
}

/** Once a minute, a host's readings go into metrics: the graphs in a container's details. */
async function record(sdk: Sdk, snap: Snapshot, reading: Reading) {
  const now = Date.now();
  if (now - (written.get(snap.agentId) ?? 0) < METRICS_EVERY_MS) return;
  // The first reading after an agent starts has no CPU yet: wait for the next.
  if (!reading.containers.some((c) => c.cpuPercent !== undefined)) return;
  written.set(snap.agentId, now);
  try {
    const agent = (await agents(sdk, 60_000)).find((a) => a.id === snap.agentId);
    if (!agent) return;
    const samples = metricsOf(reading, agent.id, agent.deviceId, snap.at);
    for (let i = 0; i < samples.length; i += SAMPLES_PER_WRITE)
      await sdk.metrics.write(samples.slice(i, i + SAMPLES_PER_WRITE));
  } catch (e) {
    sdk.log.warn("couldn't keep container history", {
      agent: snap.agentId,
      error: (e as Error).message,
    });
  }
}

const HISTORY = { '1h': 3600_000, '24h': 86400_000, '7d': 7 * 86400_000 } as const;
type Range = keyof typeof HISTORY;

/** One container with its history. `agentId`: only when it's on that host. */
async function detail(
  sdk: Sdk,
  params: Record<string, string>,
  agentId?: string | null,
): Promise<ContainerDetail | null> {
  const ref = parseTarget(params.container ?? null);
  if (!ref || (agentId !== undefined && ref.agentId !== agentId)) return null;
  const host = (await hosts(sdk)).find((h) => h.agentId === ref.agentId);
  if (!host) return null;
  const range: Range = Object.hasOwn(HISTORY, params.range ?? '') ? (params.range as Range) : '24h';
  const from = new Date(Date.now() - HISTORY[range]).toISOString();
  // By device when there is one, so history survives reinstalling the agent.
  const by: Pick<MetricQuery, 'deviceId' | 'tags'> =
    host.deviceId === null
      ? { tags: { agent: ref.agentId, container: ref.name } }
      : { deviceId: host.deviceId, tags: { container: ref.name } };
  const names = Object.keys(METRICS) as (keyof typeof METRICS)[];
  const series = await Promise.all(
    names.map(async (n) => {
      const points = await sdk.metrics.query({ key: METRICS[n][0], from, agg: 'avg', ...by });
      return new Map(points.map((p) => [p.time, p.value]));
    }),
  );
  const times = [...new Set(series.flatMap((s) => [...s.keys()]))].sort();
  const values = (n: keyof typeof METRICS) =>
    times.map((t) => series[names.indexOf(n)]!.get(t) ?? null);
  return {
    container: host.containers.find((c) => c.name === ref.name) ?? null,
    history: {
      range,
      x: times.map((t) => Math.round(Date.parse(t) / 1000)),
      cpu: values('cpu'),
      mem: values('mem'),
      rx: values('rx'),
      tx: values('tx'),
    },
  };
}

/** Forget hosts whose agent is gone (deleted, or no longer has the collector). */
async function prune(sdk: Sdk) {
  const keep = new Set((await agents(sdk, 0)).map((a) => a.id));
  for (const id of [...snaps.keys()]) {
    if (keep.has(id)) continue;
    snaps.delete(id);
    saved.delete(id);
    written.delete(id);
    await sdk.kv.delete(`${KV}${id}`);
  }
}

const VERB = { start: 'Started', stop: 'Stopped', restart: 'Restarted' } as const;

function action(kind: keyof typeof VERB) {
  return async (t: string | null, _p: Record<string, Json>, ctx: ActionContext) => {
    const ref = parseTarget(t);
    if (!ref) return { ok: false, message: 'The target must be container:<agent>/<name>.' };
    const agent = (await agents(ctx.sdk, 0)).find((a) => a.id === ref.agentId);
    if (!agent) return { ok: false, message: `There's no agent ${ref.agentId}.` };
    const latest = () => snaps.get(agent.id)?.reading?.containers.find((c) => c.name === ref.name);
    const known = latest();
    if (!known)
      return { ok: false, message: `${agent.name} hasn't reported a container ${ref.name}.` };

    let result: { id?: string; state?: string };
    try {
      result = ((await ctx.agents.act(agent.id, 'docker', kind, { id: ref.name })) ?? {}) as {
        state?: string;
      };
    } catch (e) {
      const msg = (e as Error).message.replace(/^Permission denied: /, '');
      return { ok: false, message: msg.startsWith(agent.name) ? msg : `${agent.name}: ${msg}` };
    }

    // Show the new state now instead of after the next reading, and say what happened (the
    // next reading then sees no change, so the event isn't sent twice). Look it up again: a
    // reading that came in while the action ran replaced the one from before.
    const container = latest() ?? known;
    const before = container.state;
    if (typeof result.state === 'string' && result.state) container.state = result.state;
    if (!isRunning(container.state)) {
      // Readings of a running container no longer apply.
      for (const k of LIVE_FIELDS) delete container[k];
      container.status = 'Exited';
    } else if (kind !== 'stop') {
      container.startedAt = new Date().toISOString();
      delete container.cpuPercent;
      if (container.health) container.health = 'starting';
      container.status = 'Up';
    }
    if (!acted.has(agent.id)) acted.set(agent.id, new Map());
    acted.get(agent.id)!.set(ref.name, { at: Date.now(), container });
    const change: Change | null =
      kind === 'restart'
        ? { type: 'container.restarted', container }
        : !isRunning(before) && isRunning(container.state)
          ? { type: 'container.started', container, previous: before }
          : isRunning(before) && !isRunning(container.state)
            ? { type: 'container.stopped', container, previous: before }
            : null;
    if (change) await publish(ctx.sdk, agent.id, change, 'colony');
    return {
      ok: true,
      message: `${VERB[kind]} ${ref.name} on ${agent.name}.`,
      data: { host: agent.name, name: ref.name, state: container.state },
    };
  };
}

/** The host a widget shows: the chosen one, or the first with Docker. */
function pick(all: HostView[], id: Json | undefined) {
  if (typeof id === 'string' && id) return all.find((h) => h.agentId === id) ?? null;
  return all.find((h) => h.available) ?? null;
}

export default defineModule({
  async onEnable(sdk) {
    snaps.clear();
    saved.clear();
    written.clear();
    acted.clear();
    agentCache = null;
    for (const { value } of await sdk.kv.list(KV)) {
      const s = value as unknown as Snapshot;
      if (s && typeof s.agentId === 'string' && !snaps.has(s.agentId)) snaps.set(s.agentId, s);
    }
    sdk.events.subscribe('agent.sample', (e) => onSample(sdk, e));
    sdk.schedule.every('10m', () => prune(sdk), { name: 'prune' });
  },

  pages: {
    async all({ sdk, params }) {
      if (params.container) return detail(sdk, params);
      const list = await hosts(sdk);
      return { hosts: list, totals: totals(list) };
    },
  },

  widgets: {
    async summary(options, { sdk }) {
      const list = await hosts(sdk);
      const host =
        typeof options.host === 'string' && options.host ? pick(list, options.host) : null;
      const shown = host ? [host] : list;
      return {
        ...totals(shown),
        host: host?.name ?? null,
        stale: shown.length > 0 && shown.every((h) => h.stale),
      };
    },
    async host(options, { sdk }) {
      return { host: pick(await hosts(sdk), options.host) };
    },
  },

  deviceSections: {
    async device(device, { sdk, params }) {
      if (params.container) return detail(sdk, params, device.agentId);
      if (!device.agentId) return { host: null, empty: true };
      const host = (await hosts(sdk)).find((h) => h.agentId === device.agentId) ?? null;
      return { host, empty: withoutDocker(host) };
    },
  },

  lookups: {
    async hosts(query, { sdk }) {
      const q = query.trim().toLowerCase();
      return (await hosts(sdk))
        .filter(
          (h) =>
            h.available &&
            (!q || h.name.toLowerCase().includes(q) || h.hostname?.toLowerCase().includes(q)),
        )
        .map((h) => ({
          label: h.name,
          detail: `${h.running} running, ${h.stopped} stopped`,
          value: { host: h.agentId },
        }));
    },
    /** For automations: the target of start, stop and restart. */
    async containers(query, { sdk }) {
      const q = query.trim().toLowerCase();
      return (await hosts(sdk))
        .flatMap((h) =>
          h.containers
            .filter((c) => `${c.name} ${h.name}`.toLowerCase().includes(q))
            .map((c) => ({
              label: c.name,
              detail: `${h.name} · ${c.image}`,
              value: { label: c.name, target: target(h.agentId, c.name) },
            })),
        )
        .slice(0, 20);
    },
  },

  actions: { start: action('start'), stop: action('stop'), restart: action('restart') },

  async attention({ sdk }) {
    return attentionOf(await hosts(sdk));
  },

  async search(query, { sdk }) {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const out = [];
    for (const h of await hosts(sdk)) {
      for (const c of h.containers) {
        const hay = [c.name, c.image, c.project, c.service].join(' ').toLowerCase();
        if (!hay.includes(q)) continue;
        out.push({
          title: c.name,
          subtitle: `${h.name} · ${c.image} · ${c.state}`,
          icon: 'box',
          href: `/m/docker/containers?q=${encodeURIComponent(c.name)}`,
        });
        if (out.length >= 20) return out;
      }
    }
    return out;
  },
});
