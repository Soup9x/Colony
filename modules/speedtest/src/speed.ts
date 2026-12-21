import type { AgentInfo, Json, MetricSample } from '@colony/sdk';

/** One run, as the agent's `speedtest` collector sends it (rates in bits per second). */
export interface Run {
  measuredAt: string;
  server: string;
  downloadBps: number;
  uploadBps: number;
  pingMs: number;
  jitterMs: number;
}

/** The last thing a host reported: a run, or why there wasn't one. */
export interface Last {
  agentId: string;
  /** When Colony got it. */
  at: string;
  run: Run | null;
  error?: string;
}

export interface HostView {
  agentId: string;
  name: string;
  deviceId: number | null;
  online: boolean;
  /** When the last run was measured. */
  at: string | null;
  /** Mbit/s. */
  down: number | null;
  up: number | null;
  ping: number | null;
  jitter: number | null;
  server: string | null;
  /** The last attempt failed; the numbers are the run before it. */
  error: string | null;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/** A run as the agent sent it, or null when it isn't one. */
export function parseRun(data: Json | undefined): Run | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const d = data as Record<string, Json>;
  const downloadBps = num(d.downloadBps);
  const uploadBps = num(d.uploadBps);
  if (downloadBps === undefined || uploadBps === undefined) return null;
  if (typeof d.measuredAt !== 'string' || Number.isNaN(Date.parse(d.measuredAt))) return null;
  return {
    measuredAt: d.measuredAt,
    server: typeof d.server === 'string' ? d.server.slice(0, 200) : '',
    downloadBps,
    uploadBps,
    pingMs: num(d.pingMs) ?? 0,
    jitterMs: num(d.jitterMs) ?? 0,
  };
}

const mbit = (bps: number) => Math.round(bps / 10_000) / 100;

export function hostView(a: AgentInfo, last: Last | undefined): HostView {
  const r = last?.run ?? null;
  return {
    agentId: a.id,
    name: a.name,
    deviceId: a.deviceId,
    online: a.online,
    at: r ? last!.at : null,
    down: r ? mbit(r.downloadBps) : null,
    up: r ? mbit(r.uploadBps) : null,
    ping: r ? r.pingMs : null,
    jitter: r ? r.jitterMs : null,
    server: r?.server || null,
    error: last?.error ?? null,
  };
}

/** What's kept as history: one point per run and number, tagged with the agent. */
export function metricsOf(v: HostView, at: string): MetricSample[] {
  if (v.down === null) return [];
  const base = {
    time: at,
    tags: { agent: v.agentId },
    ...(v.deviceId !== null ? { deviceId: v.deviceId } : {}),
  };
  return [
    { key: 'speedtest.down', value: v.down, ...base },
    { key: 'speedtest.up', value: v.up ?? 0, ...base },
    { key: 'speedtest.ping', value: v.ping ?? 0, ...base },
    { key: 'speedtest.jitter', value: v.jitter ?? 0, ...base },
  ];
}

export const byName = (a: HostView, b: HostView) => a.name.localeCompare(b.name);

/** "940 Mbit/s", "1.2 Gbit/s", "8.5 Mbit/s". */
export function speed(mbps: number | null): string {
  if (mbps === null) return '—';
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(mbps >= 10_000 ? 0 : 2)} Gbit/s`;
  return `${mbps.toFixed(mbps >= 100 ? 0 : mbps >= 10 ? 1 : 2)} Mbit/s`;
}

/** How to turn the test on, on a host with this OS (the agent reports `windows`, `linux`, …). */
export function turnOnCommand(os: string | null): string {
  if (os === 'windows')
    return 'in an administrator PowerShell: & "$env:ProgramFiles\\Colony Agent\\colony-agent.exe" settings --speedtest on';
  if (os === 'freebsd' || os === 'linux' || os === 'darwin')
    return 'sudo colony-agent settings --speedtest on (Docker agent: start it with -e COLONY_SPEEDTEST=1)';
  return 'sudo colony-agent settings --speedtest on (Windows: run colony-agent.exe from "C:\\Program Files\\Colony Agent" in an administrator PowerShell; Docker agent: -e COLONY_SPEEDTEST=1)';
}
