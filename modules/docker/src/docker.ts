import type { AgentInfo, AttentionItem, MetricSample } from '@colony/sdk';

/**
 * The Docker module's model, without the SDK: what the agent's `docker` collector reports,
 * what changed between two readings (for `container.*` events), and what widgets and the
 * page get.
 */

/** One container, as the agent's docker collector reports it. */
export interface Container {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  health?: string;
  created: number;
  startedAt?: string;
  restartCount?: number;
  ports?: { private: number; public?: number; type: string; ip?: string }[];
  project?: string;
  service?: string;
  cpuPercent?: number;
  memBytes?: number;
  memLimit?: number;
  /** Written to the container's own layer, and its image's size (measured every 10 min). */
  diskBytes?: number;
  imageBytes?: number;
  /** CPUs it may run on: cpuPercent goes up to 100 × this. Older agents don't send this or the rest. */
  cpus?: number;
  /** Bytes per second; no network rates with host networking (Docker doesn't count them). */
  netRxBps?: number;
  netTxBps?: number;
  diskReadBps?: number;
  diskWriteBps?: number;
  restartPolicy?: string;
  networks?: string[];
}

/** What only applies to a running container: dropped when it stops. */
export const LIVE_FIELDS = [
  'cpuPercent',
  'memBytes',
  'memLimit',
  'health',
  'startedAt',
  'netRxBps',
  'netTxBps',
  'diskReadBps',
  'diskWriteBps',
] as const;

/** One reading of the collector (sample.data). */
export interface Reading {
  available: boolean;
  reason?: string;
  engine?: { version: string; apiVersion: string; os: string; arch: string };
  containers: Container[];
  truncated?: boolean;
}

/** The last reading from a host (or its error), as the module keeps it. */
export interface Snapshot {
  agentId: string;
  /** When the agent took the reading (RFC 3339). */
  at: string;
  reading: Reading | null;
  /** The collector failed (Docker answered with an error). */
  error?: string;
}

export type ContainerEvent =
  | 'container.created'
  | 'container.started'
  | 'container.stopped'
  | 'container.restarted'
  | 'container.removed';

export interface Change {
  type: ContainerEvent;
  container: Container;
  previous?: string;
}

/** States in which a container counts as running. */
export const isRunning = (state: string) =>
  state === 'running' || state === 'restarting' || state === 'paused';

/** Valid container names, as the agent accepts them in actions. */
export const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const AGENT_ID = /^[A-Za-z0-9_-]{1,100}$/;

/** `container:<agentId>/<name>`, the target of the module's actions and events. */
export const target = (agentId: string, name: string) => `container:${agentId}/${name}`;

export function parseTarget(t: string | null): { agentId: string; name: string } | null {
  const m = /^container:([^/]+)\/(.+)$/.exec(t ?? '');
  if (!m || !AGENT_ID.test(m[1]!) || !CONTAINER_NAME.test(m[2]!)) return null;
  return { agentId: m[1]!, name: m[2]! };
}

/** Checks a reading from an agent: anything malformed is dropped, not trusted. */
export function parseReading(data: unknown): Reading | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (typeof d.available !== 'boolean' || !Array.isArray(d.containers)) return null;
  const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const containers: Container[] = [];
  for (const raw of d.containers.slice(0, 500)) {
    if (!raw || typeof raw !== 'object') continue;
    const c = raw as Record<string, unknown>;
    const name = str(c.name, 200);
    const id = str(c.id, 64);
    if (!name || !id) continue;
    const ports = Array.isArray(c.ports)
      ? c.ports
          .slice(0, 50)
          .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object')
          .map((p) => ({
            private: num(p.private) ?? 0,
            ...(num(p.public) ? { public: num(p.public)! } : {}),
            type: str(p.type, 10) ?? 'tcp',
            ...(str(p.ip, 50) ? { ip: str(p.ip, 50)! } : {}),
          }))
      : [];
    const opt = <T>(k: string, v: T | undefined) => (v === undefined || v === '' ? {} : { [k]: v });
    containers.push({
      id,
      name,
      image: str(c.image, 300) ?? '',
      state: str(c.state, 20) ?? 'unknown',
      status: str(c.status, 200) ?? '',
      created: num(c.created) ?? 0,
      ...opt('health', str(c.health, 20)),
      ...opt('startedAt', str(c.startedAt, 40)),
      ...opt('restartCount', num(c.restartCount)),
      ...(ports.length ? { ports } : {}),
      ...opt('project', str(c.project, 200)),
      ...opt('service', str(c.service, 200)),
      ...opt('cpuPercent', num(c.cpuPercent)),
      ...opt('memBytes', num(c.memBytes)),
      ...opt('memLimit', num(c.memLimit)),
      ...opt('diskBytes', num(c.diskBytes)),
      ...opt('imageBytes', num(c.imageBytes)),
      ...opt('cpus', num(c.cpus)),
      ...opt('netRxBps', num(c.netRxBps)),
      ...opt('netTxBps', num(c.netTxBps)),
      ...opt('diskReadBps', num(c.diskReadBps)),
      ...opt('diskWriteBps', num(c.diskWriteBps)),
      ...opt('restartPolicy', str(c.restartPolicy, 30)),
      ...(Array.isArray(c.networks) && c.networks.length
        ? { networks: c.networks.slice(0, 10).flatMap((n) => str(n, 100) ?? []) }
        : {}),
    });
  }
  const e = d.engine && typeof d.engine === 'object' ? (d.engine as Record<string, unknown>) : null;
  return {
    available: d.available,
    ...(str(d.reason) ? { reason: str(d.reason)! } : {}),
    ...(e
      ? {
          engine: {
            version: str(e.version, 50) ?? '',
            apiVersion: str(e.apiVersion, 20) ?? '',
            os: str(e.os, 30) ?? '',
            arch: str(e.arch, 30) ?? '',
          },
        }
      : {}),
    containers,
    ...(d.truncated === true ? { truncated: true } : {}),
  };
}

/**
 * What changed between two readings of one host, by container name (a recreated container
 * keeps its name, not its id). No previous reading: nothing changed (Colony just started).
 */
export function changes(prev: Reading | null, next: Reading): Change[] {
  if (!prev?.available || !next.available) return [];
  const before = new Map(prev.containers.map((c) => [c.name, c]));
  const out: Change[] = [];
  for (const c of next.containers) {
    const p = before.get(c.name);
    before.delete(c.name);
    if (!p) {
      out.push({ type: 'container.created', container: c });
      if (isRunning(c.state)) out.push({ type: 'container.started', container: c });
      continue;
    }
    const was = isRunning(p.state);
    const is = isRunning(c.state);
    if (!was && is) out.push({ type: 'container.started', container: c, previous: p.state });
    else if (was && !is) out.push({ type: 'container.stopped', container: c, previous: p.state });
    else if (is && (c.restartCount ?? 0) > (p.restartCount ?? 0))
      out.push({ type: 'container.restarted', container: c });
  }
  for (const p of before.values()) out.push({ type: 'container.removed', container: p });
  return out;
}

/** History kept per container (tags `agent` and `container`), by what it's read from. */
export const METRICS = {
  cpu: ['container.cpu', 'cpuPercent'],
  mem: ['container.mem', 'memBytes'],
  rx: ['container.net.rx', 'netRxBps'],
  tx: ['container.net.tx', 'netTxBps'],
} as const;

/** One reading as metric samples: a few per running container. */
export function metricsOf(
  r: Reading,
  agentId: string,
  deviceId: number | null,
  at: string,
): MetricSample[] {
  return r.containers.flatMap((c) =>
    Object.values(METRICS).flatMap(([key, field]) => {
      const value = c[field];
      return value === undefined
        ? []
        : [
            {
              key,
              value,
              time: at,
              tags: { agent: agentId, container: c.name },
              ...(deviceId === null ? {} : { deviceId }),
            },
          ];
    }),
  );
}

/** Exit codes of a container that finished, or that someone stopped (Ctrl+C, kill, stop). */
const STOPPED_ON_PURPOSE = new Set([0, 130, 137, 143]);

/** What is wrong with a container, or null. */
export function troubleOf(
  c: Container,
): (Pick<AttentionItem, 'severity'> & { what: string }) | null {
  if (c.state === 'restarting') return { what: 'keeps restarting', severity: 'critical' };
  if (c.state === 'dead') return { what: 'is dead', severity: 'critical' };
  if (isRunning(c.state))
    return c.health === 'unhealthy' ? { what: 'is unhealthy', severity: 'warning' } : null;
  if (c.state !== 'exited') return null; // created, removing
  const code = /^Exited \((\d+)\)/.exec(c.status)?.[1];
  const failed = code !== undefined && !STOPPED_ON_PURPOSE.has(Number(code));
  // One that Docker is told to keep running should be. Others may be jobs that are done.
  if (c.restartPolicy === 'always' || c.restartPolicy === 'unless-stopped')
    return failed
      ? { what: 'stopped with an error', severity: 'critical' }
      : { what: 'is stopped', severity: 'warning' };
  return failed ? { what: 'stopped with an error', severity: 'warning' } : null;
}

/** For "Needs attention". A host that is offline is listed by Colony itself. */
export function attentionOf(hosts: HostView[]): AttentionItem[] {
  return hosts
    .filter((h) => h.online && !h.stale)
    .flatMap((h) => [
      ...(h.error
        ? [
            {
              key: `host:${h.agentId}`,
              title: `Docker on ${h.name} doesn't answer`,
              detail: h.error,
              severity: 'critical' as const,
              href: h.deviceId === null ? '/m/docker/containers' : `/devices/${h.deviceId}`,
              ...(h.deviceId === null ? {} : { subject: `device:${h.deviceId}` }),
            },
          ]
        : h.containers.flatMap((c) => {
            const t = troubleOf(c);
            if (!t) return [];
            return [
              {
                key: c.target,
                title: `${c.name} on ${h.name} ${t.what}`,
                ...(c.status ? { detail: c.status } : {}),
                severity: t.severity,
                href: `/m/docker/containers?q=${encodeURIComponent(c.name)}`,
                subject: c.target,
              },
            ];
          })),
    ]);
}

// ---- What the browser gets ---------------------------------------------------------------

export interface ContainerView extends Container {
  target: string;
}

export interface HostView {
  agentId: string;
  name: string;
  hostname: string | null;
  online: boolean;
  /** Start/stop/restart are possible: the host allows actions and is online. */
  canAct: boolean;
  allowActions: boolean;
  deviceId: number | null;
  /** When the agent last reported containers. */
  at: string | null;
  /** The reading is older than a few collector intervals (agent offline or slow). */
  stale: boolean;
  /** false: no Docker on this host (or the agent can't reach it); see reason. */
  available: boolean;
  reason: string | null;
  error: string | null;
  engine: string | null;
  truncated: boolean;
  running: number;
  stopped: number;
  unhealthy: number;
  containers: ContainerView[];
}

/** No Docker on this host (nor an agent that could read it): nothing to show on its page. */
export const withoutDocker = (h: HostView | null) =>
  !h || (!h.available && (h.reason ?? '').startsWith("Docker isn't installed"));

export interface ContainerHistory {
  range: string;
  /** Unix seconds; the series below are on these times. */
  x: number[];
  cpu: (number | null)[];
  mem: (number | null)[];
  rx: (number | null)[];
  tx: (number | null)[];
}

/** One container, for its details dialog (`context.load({ container: <target>, range })`). */
export interface ContainerDetail {
  /** Null: the host no longer reports it. */
  container: ContainerView | null;
  history: ContainerHistory;
}

export interface Totals {
  hosts: number;
  running: number;
  stopped: number;
  unhealthy: number;
}

/** Readings older than this are shown as stale (the collector reports every 15 s). */
export const STALE_MS = 60_000;

export function hostView(agent: AgentInfo, snap: Snapshot | undefined, now: number): HostView {
  const r = snap?.reading ?? null;
  const containers = (r?.containers ?? []).map((c) => ({ ...c, target: target(agent.id, c.name) }));
  const running = containers.filter((c) => isRunning(c.state)).length;
  return {
    agentId: agent.id,
    name: agent.name,
    hostname: agent.hostname,
    online: agent.online,
    allowActions: agent.allowActions,
    canAct: agent.allowActions && agent.online,
    deviceId: agent.deviceId,
    at: snap?.at ?? null,
    stale: !snap || now - Date.parse(snap.at) > STALE_MS,
    // Until the first reading arrives, assume Docker is there.
    available: r ? r.available : true,
    reason: r?.reason ?? null,
    error: snap?.error ?? null,
    engine: r?.engine?.version ?? null,
    truncated: r?.truncated ?? false,
    running,
    stopped: containers.length - running,
    unhealthy: containers.filter((c) => c.health === 'unhealthy').length,
    containers,
  };
}

export function totals(hosts: HostView[]): Totals {
  const withDocker = hosts.filter((h) => h.available);
  return {
    hosts: withDocker.length,
    running: withDocker.reduce((n, h) => n + h.running, 0),
    stopped: withDocker.reduce((n, h) => n + h.stopped, 0),
    unhealthy: withDocker.reduce((n, h) => n + h.unhealthy, 0),
  };
}
