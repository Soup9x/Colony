import type { AgentInfo, AttentionItem, DeviceCell, Format, Json, MetricSample } from '@colony/sdk';

/** Thresholds where a bar turns amber, then red. */
export const WARN = { cpu: 80, mem: 85, disk: 85 } as const;
export const CRIT = { cpu: 95, mem: 95, disk: 95 } as const;

/** One `system` reading (agent/internal/collectors/system.go). Sizes in bytes, rates in B/s. */
export interface Reading {
  cpuPercent?: number;
  cpus: number;
  load?: [number, number, number];
  memTotal?: number;
  memUsed?: number;
  swapTotal?: number;
  swapUsed?: number;
  /** Windows' page files added up (agents before this reading sent a wrong `swap` instead). */
  pageFile?: { total: number; used: number };
  disks: { mount: string; total: number; used: number }[];
  netRxBps?: number;
  netTxBps?: number;
  uptimeSec?: number;
}

export interface Snapshot {
  agentId: string;
  /** When Colony got the reading (its own clock): freshness and history go by this. */
  at: string;
  /** When the host says it took the reading (its clock), to spot a host clock that's off. */
  agentAt?: string;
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
  /** How far the host's clock is ahead of Colony's (negative: behind), in seconds. */
  clockSkewSec: number | null;
  error: string | null;
  cpu: number | null;
  cpus: number | null;
  mem: number | null;
  memUsed: number | null;
  memTotal: number | null;
  /** Not on Windows, which has a page file instead. */
  swap: number | null;
  pageFile: { total: number; used: number; percent: number } | null;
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
  const pf = d.pageFile;
  if (pf && typeof pf === 'object' && !Array.isArray(pf)) {
    const total = num(pf.total);
    const used = num(pf.used);
    if (total && used !== undefined) r.pageFile = { total, used: Math.min(used, total) };
  }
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
  const pf = r?.pageFile;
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
    clockSkewSec:
      s?.agentAt && s.at ? Math.round((Date.parse(s.agentAt) - Date.parse(s.at)) / 1000) : null,
    error: s?.error ?? null,
    cpu: r?.cpuPercent !== undefined ? Math.round(r.cpuPercent * 10) / 10 : null,
    cpus: r?.cpus ?? null,
    mem: pct(r?.memUsed, r?.memTotal),
    memUsed: r?.memUsed ?? null,
    memTotal: r?.memTotal ?? null,
    // Older Windows agents send memory programs reserved as swap, which can read 100% with an
    // almost empty page file: better nothing until the agent is updated.
    swap: r?.swapTotal && a.os !== 'windows' ? pct(r.swapUsed, r.swapTotal) : null,
    pageFile: pf ? { ...pf, percent: pct(pf.used, pf.total) ?? 0 } : null,
    disk: disks.length ? Math.max(...disks.map((d) => d.percent)) : null,
    disks,
    netRx: r?.netRxBps ?? null,
    netTx: r?.netTxBps ?? null,
    load: r?.load ?? null,
    uptimeSec: r?.uptimeSec ?? null,
  };
}

/**
 * What's kept as history for a host (its device's charts): percentages and network rates.
 * `host.disk` is the fullest disk (for alert rules), `host.disk.mount` each of them.
 */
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
  for (const d of v.disks)
    out.push({
      key: 'host.disk.mount',
      value: d.percent,
      time: at,
      deviceId: v.deviceId,
      tags: { mount: d.mount },
    });
  return out;
}

/** The busiest-looking hosts first is noisy; by name it stays put. */
export const byName = (a: HostView, b: HostView) => a.name.localeCompare(b.name);

const percent = (v: number) => `${v.toFixed(v < 10 ? 1 : 0)}%`;

/**
 * A host's cells in the Devices list: CPU, memory and disk as bars, network as text. Empty
 * until the first reading.
 */
export function cellsOf(h: HostView, f: Format): Record<string, DeviceCell> {
  if (!h.at) return {};
  const stale = h.stale || !h.online;
  const out: Record<string, DeviceCell> = {};
  const bar = (id: keyof typeof WARN, value: number | null, title: string) => {
    if (value === null) return;
    out[id] = {
      text: percent(value),
      meter: { value, warn: WARN[id], crit: CRIT[id] },
      ...(stale ? { stale } : {}),
      ...(title ? { title } : {}),
    };
  };
  bar(
    'cpu',
    h.cpu,
    [
      h.cpus ? `${h.cpus} CPUs` : '',
      h.load ? `load ${h.load.map((x) => x.toFixed(2)).join(' ')}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
  );
  bar(
    'mem',
    h.mem,
    h.memUsed !== null && h.memTotal ? `${f.bytes(h.memUsed)} of ${f.bytes(h.memTotal)}` : '',
  );
  bar('disk', h.disk, h.disks.map((d) => `${d.mount} ${percent(d.percent)}`).join(', '));
  if (h.netRx !== null)
    out.net = {
      text: `↓ ${f.bytes(h.netRx)}/s ↑ ${f.bytes(h.netTx ?? 0)}/s`,
      ...(stale ? { stale } : {}),
      title: 'Received and sent, all physical interfaces',
    };
  return out;
}

/** For "Needs attention": disks that are nearly full, from the levels where the bars turn. */
export function attentionOf(hosts: HostView[], f: Format): AttentionItem[] {
  return hosts
    .filter((h) => h.online && !h.stale)
    .flatMap((h) =>
      h.disks
        .filter((d) => d.percent >= WARN.disk)
        .map((d) => ({
          key: `disk:${h.agentId}:${d.mount}`,
          title: `${d.mount} on ${h.name} is ${percent(Math.floor(d.percent))} full`,
          detail: `${f.bytes(d.total - d.used)} left of ${f.bytes(d.total)}`,
          severity: d.percent >= CRIT.disk ? ('critical' as const) : ('warning' as const),
          metric: 'host.disk',
          ...(h.deviceId === null
            ? {}
            : { href: `/devices/${h.deviceId}`, subject: `device:${h.deviceId}` }),
        })),
    );
}
