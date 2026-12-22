import type { AgentInfo, Json, MetricSample } from '@colony/sdk';

/** Disks' pure parts: what the agent sends, how a drive is judged, and what counts as news. */

export type DriveKind = 'hdd' | 'ssd' | 'nvme' | 'unknown';
export type Health = 'ok' | 'warning' | 'failing' | 'unknown';
export type PoolState = 'online' | 'degraded' | 'rebuilding' | 'faulted';

/** One drive as the agent's `disks` collector reports it. */
export interface DriveReading {
  /** The device, e.g. /dev/sda. It can change between boots; the serial doesn't. */
  name: string;
  kind: DriveKind;
  model: string;
  serial: string;
  sizeBytes: number | null;
  /** Spun down: it wasn't asked, so the numbers are missing. */
  standby: boolean;
  /** The drive's own SMART verdict. */
  passed: boolean | null;
  tempC: number | null;
  powerOnHours: number | null;
  reallocated: number | null;
  pending: number | null;
  uncorrectable: number | null;
  mediaErrors: number | null;
  criticalWarning: number | null;
  /** Percent of an SSD's rated life used. */
  wearPct: number | null;
  sparePct: number | null;
  spareMinPct: number | null;
  error: string;
  /** A virtual machine's disk: whatever it says about its health means nothing. */
  virtual?: boolean;
}

export interface PoolReading {
  name: string;
  kind: 'zfs' | 'md';
  level: string;
  state: PoolState;
  health: string;
  sizeBytes: number | null;
  usedBytes: number | null;
  devices: number | null;
  active: number | null;
  progressPct: number | null;
}

export interface Limits {
  hotC: number;
  hotNvmeC: number;
}
export const DEFAULT_LIMITS: Limits = { hotC: 55, hotNvmeC: 70 };

/** What the module keeps per drive between readings. */
export interface KeptDrive extends DriveReading {
  /** Stable within a host: the serial, or the device name without one. */
  key: string;
  health: Health;
  problems: string[];
  /** Too hot (with some slack before it counts as cool again). */
  hot: boolean;
  /** When it was last really read (not spun down, no error). */
  readAt: string | null;
}

export interface KeptPool extends PoolReading {
  /** When it lost a member or failed, until it is whole again. */
  troubleSince: string | null;
}

/** Everything known about one host. */
export interface Kept {
  agentId: string;
  at: string;
  /** smartctl is installed there. */
  smartctl: boolean;
  drives: KeptDrive[];
  pools: KeptPool[];
}

export interface Where {
  agentId: string;
  host: string;
  deviceId: number | null;
  /** The agent is connected. */
  online: boolean;
}
export type DriveView = KeptDrive & Where & { id: string };
export type PoolView = KeptPool & Where & { id: string };

const num = (v: unknown, min = 0, max = 1e18): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max).trim() : '');
const rec = (v: unknown): Record<string, Json> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, Json>) : null;

const KINDS: DriveKind[] = ['hdd', 'ssd', 'nvme', 'unknown'];
const POOL_STATES: PoolState[] = ['online', 'degraded', 'rebuilding', 'faulted'];

/**
 * The models hypervisors give their virtual disks: VMware "Virtual disk" and "Virtual SATA
 * Hard Drive", QEMU/KVM and Proxmox "QEMU HARDDISK", VirtualBox "VBOX HARDDISK", Hyper-V
 * "Msft Virtual Disk". A real drive passed through to the machine keeps its own model.
 */
const VIRTUAL = /^(vmware|qemu|vbox|msft) .*(virtual|harddisk|nvme)/i;
export const isVirtual = (model: string) => VIRTUAL.test(model);

/** The drives and pools of a sample; what isn't one is dropped. */
export function parseSample(data: Json | undefined): {
  drives: DriveReading[];
  pools: PoolReading[];
  smartctl: boolean;
} {
  const d = rec(data);
  const drives: DriveReading[] = [];
  const pools: PoolReading[] = [];
  if (!d) return { drives, pools, smartctl: false };
  for (const raw of Array.isArray(d.drives) ? d.drives.slice(0, 64) : []) {
    const u = rec(raw);
    const name = text(u?.name, 80);
    if (!u || !/^\/dev\/[A-Za-z0-9/_.:-]+$/.test(name)) continue;
    drives.push({
      name,
      kind: KINDS.includes(u.kind as DriveKind) ? (u.kind as DriveKind) : 'unknown',
      model: text(u.model, 200),
      serial: text(u.serial, 200),
      sizeBytes: num(u.sizeBytes),
      standby: u.standby === true,
      passed: typeof u.passed === 'boolean' ? u.passed : null,
      tempC: num(u.tempC, -50, 200),
      powerOnHours: num(u.powerOnHours),
      reallocated: num(u.reallocated),
      pending: num(u.pending),
      uncorrectable: num(u.uncorrectable),
      mediaErrors: num(u.mediaErrors),
      criticalWarning: num(u.criticalWarning, 0, 255),
      wearPct: num(u.wearPct, 0, 1000),
      sparePct: num(u.sparePct, 0, 100),
      spareMinPct: num(u.spareMinPct, 0, 100),
      error: text(u.error, 300),
      ...(isVirtual(text(u.model, 200)) ? { virtual: true } : {}),
    });
  }
  const seen = new Set<string>();
  for (const raw of Array.isArray(d.pools) ? d.pools.slice(0, 64) : []) {
    const u = rec(raw);
    const name = text(u?.name, 100);
    const kind = u?.kind === 'md' ? 'md' : 'zfs';
    if (!u || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(name) || seen.has(`${kind}/${name}`)) continue;
    seen.add(`${kind}/${name}`);
    pools.push({
      name,
      kind,
      level: text(u.level, 20),
      state: POOL_STATES.includes(u.state as PoolState) ? (u.state as PoolState) : 'faulted',
      health: text(u.health, 100),
      sizeBytes: num(u.sizeBytes),
      usedBytes: num(u.usedBytes),
      devices: num(u.devices, 0, 1000),
      active: num(u.active, 0, 1000),
      progressPct: num(u.progressPct, 0, 100),
    });
  }
  return { drives, pools, smartctl: d.smartctl === true };
}

/** A key that fits in a status subject: no spaces, nothing odd. */
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80);
export const driveKey = (r: Pick<DriveReading, 'serial' | 'name'>) =>
  safe(r.serial) || safe(r.name.replace(/^\/dev\//, ''));
export const driveId = (agentId: string, key: string) => `${agentId}/${key}`;
export const poolId = (agentId: string, p: Pick<PoolReading, 'kind' | 'name'>) =>
  `${agentId}/${p.kind}/${p.name}`;
export const driveSubject = (agentId: string, key: string) => `disks:${agentId}:${key}`;
export const poolSubject = (agentId: string, p: Pick<PoolReading, 'kind' | 'name'>) =>
  `disks:${agentId}:pool:${p.kind}:${safe(p.name)}`;

const count = (n: number, one: string, many: string) =>
  `${Math.round(n).toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * Judge a reading. `wasHot` gives the temperature limit three degrees of slack on the way
 * down, so a drive sitting right at the limit doesn't flip back and forth.
 */
export function judge(
  r: DriveReading,
  limits: Limits,
  wasHot: boolean,
): { health: Health; problems: string[]; hot: boolean } {
  const limit = r.kind === 'nvme' ? limits.hotNvmeC : limits.hotC;
  const hot = r.tempC !== null && (r.tempC >= limit || (wasHot && r.tempC > limit - 3));
  const failing: string[] = [];
  const warning: string[] = [];
  if (r.passed === false) failing.push('Its own SMART check says it is failing');
  if (r.criticalWarning) failing.push('It raised an NVMe critical warning');
  if (r.reallocated)
    warning.push(count(r.reallocated, 'reallocated sector', 'reallocated sectors'));
  if (r.pending)
    warning.push(count(r.pending, 'sector waiting', 'sectors waiting') + ' to be remapped');
  if (r.uncorrectable)
    warning.push(count(r.uncorrectable, 'unreadable sector', 'unreadable sectors'));
  if (r.mediaErrors) warning.push(count(r.mediaErrors, 'media error', 'media errors'));
  if (r.sparePct !== null && r.spareMinPct !== null && r.sparePct < r.spareMinPct)
    warning.push(`Only ${Math.round(r.sparePct)}% spare capacity left`);
  if (r.wearPct !== null && r.wearPct >= 90)
    warning.push(`${Math.round(r.wearPct)}% of its rated life used`);
  if (hot) warning.push(`${Math.round(r.tempC!)} °C (limit ${limit} °C)`);
  const problems = [...failing, ...warning];
  const read = r.passed !== null || r.tempC !== null || r.powerOnHours !== null;
  return {
    health: failing.length ? 'failing' : warning.length ? 'warning' : read ? 'ok' : 'unknown',
    problems,
    hot,
  };
}

/** The sector and error counts that only ever go up on a dying drive. */
const damage = (r: DriveReading) =>
  (r.reallocated ?? 0) + (r.pending ?? 0) + (r.uncorrectable ?? 0) + (r.mediaErrors ?? 0);

/**
 * Fold a reading into what was known. A drive that is spun down, or couldn't be read this
 * time, keeps its last numbers and verdict.
 */
export function keep(
  r: DriveReading,
  prev: KeptDrive | undefined,
  limits: Limits,
  at: string,
): KeptDrive {
  if (r.virtual)
    // Hypervisors answer with a made-up verdict, 0 °C or an error: none of it is a reading.
    return {
      ...r,
      key: driveKey(r),
      passed: null,
      tempC: null,
      powerOnHours: null,
      reallocated: null,
      pending: null,
      uncorrectable: null,
      mediaErrors: null,
      criticalWarning: null,
      wearPct: null,
      sparePct: null,
      spareMinPct: null,
      standby: false,
      error: '',
      health: 'unknown',
      problems: [],
      hot: false,
      readAt: null,
    };
  if (r.standby || r.error) {
    if (prev) return { ...prev, name: r.name, standby: r.standby, error: r.error };
    return {
      ...r,
      key: driveKey(r),
      health: 'unknown',
      problems: [],
      hot: false,
      readAt: null,
    };
  }
  return { ...r, key: driveKey(r), ...judge(r, limits, prev?.hot ?? false), readAt: at };
}

export type DriveNews = 'drive.failed' | 'drive.degraded' | 'drive.recovered';

/**
 * What changed about a drive that is worth telling. A drive seen for the first time is news
 * only if something is wrong with it. Within "warning", more damaged sectors is news again;
 * a temperature going up and down isn't.
 */
export function driveNews(prev: KeptDrive | undefined, next: KeptDrive): DriveNews | null {
  if (next.readAt === null || next.health === 'unknown') return null;
  const was = prev && prev.health !== 'unknown' ? prev.health : undefined;
  if (next.health === 'failing') return was === 'failing' ? null : 'drive.failed';
  if (next.health === 'warning') {
    if (was === 'failing') return null; // better than it was, but not good news
    if (was !== 'warning') return 'drive.degraded';
    return damage(next) > damage(prev!) ? 'drive.degraded' : null;
  }
  return was === 'warning' || was === 'failing' ? 'drive.recovered' : null;
}

const broken = (s: PoolState) => s === 'degraded' || s === 'faulted';

export function keepPool(p: PoolReading, prev: KeptPool | undefined, at: string): KeptPool {
  return {
    ...p,
    // A rebuild is still part of the trouble; only "online" ends it.
    troubleSince:
      p.state === 'online'
        ? null
        : broken(p.state)
          ? (prev?.troubleSince ?? at)
          : (prev?.troubleSince ?? null),
  };
}

export type PoolNews = 'pool.degraded' | 'pool.recovered';

export function poolNews(prev: KeptPool | undefined, next: KeptPool): PoolNews | null {
  if (broken(next.state)) {
    // New trouble, or degraded → faulted.
    if (!prev || !broken(prev.state)) return 'pool.degraded';
    return next.state === 'faulted' && prev.state !== 'faulted' ? 'pool.degraded' : null;
  }
  return next.state === 'online' && prev?.troubleSince ? 'pool.recovered' : null;
}

/** What to call a drive: its model, or its device name. */
export const driveLabel = (d: Pick<DriveReading, 'model' | 'name'>) =>
  d.model || d.name.replace(/^\/dev\//, '');

export function where(a: AgentInfo): Where {
  return { agentId: a.id, host: a.name, deviceId: a.deviceId, online: a.online };
}

/** History: one point per reading and number, tagged with the agent and the drive. */
export function metricsOf(a: AgentInfo, k: Kept, at: string): MetricSample[] {
  const dev = a.deviceId !== null ? { deviceId: a.deviceId } : {};
  const out: MetricSample[] = [];
  for (const d of k.drives) {
    if (d.readAt !== at) continue; // spun down or unreadable: nothing new
    const base = { time: at, tags: { agent: a.id, drive: d.key }, ...dev };
    const add = (key: string, value: number | null) => {
      if (value !== null) out.push({ key, value, ...base });
    };
    add('disks.temp', d.tempC);
    add('disks.wear', d.wearPct);
    add('disks.bad_sectors', d.reallocated === null && d.pending === null ? null : damage(d));
    // 1 healthy, 0 failing: alert rules read this.
    add('disks.healthy', d.health === 'failing' ? 0 : 1);
  }
  for (const p of k.pools) {
    const base = { time: at, tags: { agent: a.id, pool: `${p.kind}/${p.name}` }, ...dev };
    out.push({ key: 'disks.pool_healthy', value: p.state === 'online' ? 1 : 0, ...base });
    if (p.sizeBytes && p.usedBytes !== null)
      out.push({
        key: 'disks.pool_used',
        value: Math.round((p.usedBytes / p.sizeBytes) * 1000) / 10,
        ...base,
      });
  }
  return out;
}

/** "4 TB", "500 GB": decimal, the way drives are sold. */
export function size(bytes: number | null): string {
  if (bytes === null) return '';
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB'];
  let v = bytes;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 || Number.isInteger(v) ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** Power-on time: "37 days", "4.9 years". */
export function age(hours: number | null): string {
  if (hours === null) return '';
  if (hours < 48) return `${Math.round(hours)} h`;
  const days = hours / 24;
  if (days < 365) return `${Math.round(days)} days`;
  return `${(days / 365).toFixed(1)} years`;
}

export const HEALTH_LABEL: Record<Health, string> = {
  ok: 'Healthy',
  warning: 'Warning',
  failing: 'Failing',
  unknown: 'No reading',
};
export const POOL_LABEL: Record<PoolState, string> = {
  online: 'Healthy',
  degraded: 'Degraded',
  rebuilding: 'Rebuilding',
  faulted: 'Failed',
};
export const KIND_LABEL: Record<DriveKind, string> = {
  hdd: 'Hard disk',
  ssd: 'SSD',
  nvme: 'NVMe',
  unknown: 'Drive',
};

/** Worst first, then by host and name. */
const RANK: Record<Health, number> = { failing: 0, warning: 1, unknown: 2, ok: 3 };
export const byUrgency = (a: DriveView, b: DriveView) =>
  RANK[a.health] - RANK[b.health] || a.host.localeCompare(b.host) || a.name.localeCompare(b.name);
const POOL_RANK: Record<PoolState, number> = { faulted: 0, degraded: 1, rebuilding: 2, online: 3 };
export const poolsByUrgency = (a: PoolView, b: PoolView) =>
  POOL_RANK[a.state] - POOL_RANK[b.state] ||
  a.host.localeCompare(b.host) ||
  a.name.localeCompare(b.name);
