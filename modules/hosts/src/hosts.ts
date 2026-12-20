import type { AgentInfo, Json, MetricSample } from '@colony/sdk';

/** One `system` reading (agent/internal/collectors/system.go). Sizes in bytes, rates in B/s. */
export interface Reading {
  cpuPercent?: number;
  cpus: number;
  load?: [number, number, number];
  memTotal?: number;
  memUsed?: number;
  swapTotal?: number;
  swapUsed?: number;
  disks: { mount: string; total: number; used: number }[];
  netRxBps?: number;
  netTxBps?: number;
  uptimeSec?: number;
}

export interface Snapshot {
  agentId: string;
  at: string;
  reading: Reading | null;
  error?: string;
}

export interface HostView {
  agentId: string;
  name: string;
  hostname: string | null;
  os: string | null;
  deviceId: number | null;
  online: boolean;
  /** No reading for over 2 minutes (the agent reports every 15 s). */
  stale: boolean;
  at: string | null;
  error: string | null;
  cpu: number | null;
  cpus: number | null;
  mem: number | null;
  memUsed: number | null;
  memTotal: number | null;
  swap: number | null;
  /** The fullest disk (what runs out first), and all of them. */
  disk: number | null;
  disks: { mount: string; total: number; used: number; percent: number }[];
  netRx: number | null;
  netTx: number | null;
  load: [number, number, number] | null;
  uptimeSec: number | null;
}

const STALE_MS = 120_000;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/** A reading as the agent sent it, or null when it isn't one. Unknown fields are dropped. */
export function parseReading(data: Json | undefined): Reading | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const d = data as Record<string, Json>;
  const cpus = num(d.cpus);
  if (cpus === undefined) return null;
  const r: Reading = { cpus, disks: [] };
  for (const k of [
    'cpuPercent',
    'memTotal',
    'memUsed',
    'swapTotal',
    'swapUsed',
    'netRxBps',
    'netTxBps',
    'uptimeSec',
  ] as const) {
    const v = num(d[k]);
    if (v !== undefined) r[k] = v;
  }
  if (Array.isArray(d.load) && d.load.length === 3 && d.load.every((x) => num(x) !== undefined))
    r.load = d.load as [number, number, number];
  if (Array.isArray(d.disks)) {
    for (const x of d.disks.slice(0, 16)) {
      if (!x || typeof x !== 'object' || Array.isArray(x)) continue;
      const total = num(x.total);
      const used = num(x.used);
      if (typeof x.mount === 'string' && total && used !== undefined)
        r.disks.push({ mount: x.mount.slice(0, 200), total, used: Math.min(used, total) });
    }
  }
  return r;
}

const pct = (used?: number, total?: number) =>
  used !== undefined && total ? Math.round((used / total) * 1000) / 10 : null;

export function hostView(a: AgentInfo, s: Snapshot | undefined, now: number): HostView {
  const r = s?.reading ?? null;
  const disks = (r?.disks ?? []).map((d) => ({ ...d, percent: pct(d.used, d.total) ?? 0 }));
  return {
    agentId: a.id,
    name: a.name,
    hostname: a.hostname,
    os: a.os,
    deviceId: a.deviceId,
    online: a.online,
    stale: !s || now - Date.parse(s.at) > STALE_MS,
    at: s?.at ?? null,
    error: s?.error ?? null,
    cpu: r?.cpuPercent !== undefined ? Math.round(r.cpuPercent * 10) / 10 : null,
    cpus: r?.cpus ?? null,
    mem: pct(r?.memUsed, r?.memTotal),
    memUsed: r?.memUsed ?? null,
    memTotal: r?.memTotal ?? null,
    swap: r?.swapTotal ? pct(r.swapUsed, r.swapTotal) : null,
    disk: disks.length ? Math.max(...disks.map((d) => d.percent)) : null,
    disks,
    netRx: r?.netRxBps ?? null,
    netTx: r?.netTxBps ?? null,
    load: r?.load ?? null,
    uptimeSec: r?.uptimeSec ?? null,
  };
}

/** What's kept as history for a host (its device's charts): percentages and network rates. */
export function metricsOf(v: HostView, at: string): MetricSample[] {
  if (v.deviceId === null) return [];
  const out: MetricSample[] = [];
  const put = (key: string, value: number | null) => {
    if (value !== null) out.push({ key, value, time: at, deviceId: v.deviceId! });
  };
  put('host.cpu', v.cpu);
  put('host.mem', v.mem);
  put('host.disk', v.disk);
  put('host.net.rx', v.netRx);
  put('host.net.tx', v.netTx);
  return out;
}

/** The busiest-looking hosts first is noisy; by name it stays put. */
export const byName = (a: HostView, b: HostView) => a.name.localeCompare(b.name);
