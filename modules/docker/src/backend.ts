import {
  defineModule,
  type ActionContext,
  type AgentInfo,
  type AgentSample,
  type ColonyEvent,
  type Json,
  type Sdk,
} from '@colony/sdk';
import {
  changes,
  hostView,
  isRunning,
  parseReading,
  parseTarget,
  target,
  totals,
  type Change,
  type HostView,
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
let agentCache: { at: number; list: AgentInfo[] } | null = null;

const SAVE_EVERY_MS = 5 * 60_000;
const KV = 'host:';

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
  const next: Snapshot = { agentId: s.agentId, at, reading };
  snaps.set(s.agentId, next);
  const found = changes(prev?.reading ?? null, reading);
  if (found.length) await agents(sdk, 60_000).catch(() => null); // host names for the events
  // A host's first reading after a restart of Colony matches the saved one; a burst (a whole
  // Compose project coming up) is capped.
  for (const c of found.slice(0, 50)) await publish(sdk, s.agentId, c);
  if (found.length || !prev || Date.now() - (saved.get(s.agentId) ?? 0) > SAVE_EVERY_MS)
    await save(sdk, next);
}

/** Forget hosts whose agent is gone (deleted, or no longer has the collector). */
async function prune(sdk: Sdk) {
  const keep = new Set((await agents(sdk, 0)).map((a) => a.id));
  for (const id of [...snaps.keys()]) {
    if (keep.has(id)) continue;
    snaps.delete(id);
    saved.delete(id);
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
    const snap = snaps.get(agent.id);
    const container = snap?.reading?.containers.find((c) => c.name === ref.name);
    if (!container)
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
    // next reading then sees no change, so the event isn't sent twice).
    const before = container.state;
    if (typeof result.state === 'string' && result.state) container.state = result.state;
    if (!isRunning(container.state)) {
      // Readings of a running container no longer apply.
      for (const k of ['cpuPercent', 'memBytes', 'memLimit', 'health', 'startedAt'] as const)
        delete container[k];
      container.status = 'Exited';
    } else if (kind !== 'stop') {
      container.startedAt = new Date().toISOString();
      delete container.cpuPercent;
      if (container.health) container.health = 'starting';
      container.status = 'Up';
    }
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
    agentCache = null;
    for (const { value } of await sdk.kv.list(KV)) {
      const s = value as unknown as Snapshot;
      if (s && typeof s.agentId === 'string' && !snaps.has(s.agentId)) snaps.set(s.agentId, s);
    }
    sdk.events.subscribe('agent.sample', (e) => onSample(sdk, e));
    sdk.schedule.every('10m', () => prune(sdk), { name: 'prune' });
  },

  pages: {
    async all({ sdk }) {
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
    async device(device, { sdk }) {
      if (!device.agentId) return { host: null };
      const host = (await hosts(sdk)).find((h) => h.agentId === device.agentId) ?? null;
      return { host };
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
  },

  actions: { start: action('start'), stop: action('stop'), restart: action('restart') },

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
