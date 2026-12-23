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
  DEFAULT_LIMITS,
  byUrgency,
  driveId,
  driveKey,
  driveLabel,
  driveNews,
  driveSubject,
  keep,
  keepPool,
  metricsOf,
  parseSample,
  poolId,
  poolNews,
  poolSubject,
  poolsByUrgency,
  where,
  type DriveView,
  type Health,
  type Kept,
  type KeptDrive,
  type KeptPool,
  type Limits,
  type PoolState,
  type PoolView,
} from './drives.ts';

/**
 * Disks: drive health and storage pools. The reading is done by the agent's `disks`
 * collector, on hosts where it was turned on: SMART through smartctl, ZFS pools through
 * zpool, Linux RAID from /proc/mdstat. Readings arrive as `agent.sample` events every five
 * minutes.
 *
 * Every drive gets a verdict (ok, warning, failing) from its SMART verdict, its bad-sector
 * counts, its wear and its temperature. A change sets the status of `disks:<agent>:<drive>`,
 * publishes `drive.failed` / `drive.degraded` / `drive.recovered` / `drive.removed` and,
 * unless turned off, notifies; pools likewise (`pool.degraded`, `pool.recovered`). What is
 * known per host is kept in kv so widgets and verdicts survive a restart.
 */

const KV = 'host:';
const kept = new Map<string, Kept>();
/** Why an agent's last attempt failed, while it does. */
const errors = new Map<string, string>();
let agentCache: { at: number; list: AgentInfo[] } | null = null;

async function agents(sdk: Sdk, maxAgeMs = 10_000): Promise<AgentInfo[]> {
  if (agentCache && Date.now() - agentCache.at < maxAgeMs) return agentCache.list;
  const list = await sdk.agents.list();
  agentCache = { at: Date.now(), list };
  return list;
}

const DRIVE_STATUS: Record<Health, StatusState> = {
  ok: 'up',
  warning: 'degraded',
  failing: 'down',
  unknown: 'unknown',
};
const POOL_STATUS: Record<PoolState, StatusState> = {
  online: 'up',
  rebuilding: 'degraded',
  degraded: 'degraded',
  faulted: 'down',
};

interface Settings {
  notify?: boolean;
  hotC?: number;
  hotNvmeC?: number;
}
async function settings(sdk: Sdk): Promise<{ notify: boolean; limits: Limits }> {
  const s = await sdk.settings.get<Settings>().catch(() => ({}) as Settings);
  const limit = (v: unknown, d: number) => (typeof v === 'number' && v >= 30 && v <= 110 ? v : d);
  return {
    notify: s.notify !== false,
    limits: {
      hotC: limit(s.hotC, DEFAULT_LIMITS.hotC),
      hotNvmeC: limit(s.hotNvmeC, DEFAULT_LIMITS.hotNvmeC),
    },
  };
}

const poolLabel = (p: KeptPool) => `${p.kind === 'zfs' ? 'ZFS pool' : 'RAID array'} ${p.name}`;

async function forget(sdk: Sdk, agentId: string) {
  const k = kept.get(agentId);
  kept.delete(agentId);
  await sdk.kv.delete(`${KV}${agentId}`);
  if (!k) return;
  // A status has no "forget": say we no longer know.
  for (const d of k.drives)
    if (d.readAt !== null)
      await sdk.status
        .set({ subject: driveSubject(agentId, d.key), state: 'unknown' })
        .catch(() => {});
  for (const p of k.pools)
    await sdk.status.set({ subject: poolSubject(agentId, p), state: 'unknown' }).catch(() => {});
}

export async function onSample(sdk: Sdk, event: ColonyEvent) {
  const s = event.payload as unknown as AgentSample;
  if (s?.collector !== 'disks' || typeof s.agentId !== 'string') return;
  const at = Number.isNaN(Date.parse(event.time)) ? new Date().toISOString() : event.time;
  if (s.error) {
    // Nothing could be read. Keep what was last known on show, with the reason.
    errors.set(s.agentId, String(s.error).slice(0, 300));
    return;
  }
  errors.delete(s.agentId);
  const sample = parseSample(s.data);
  const agent = (await agents(sdk, 60_000).catch(() => [])).find((a) => a.id === s.agentId);
  const host = agent?.name ?? s.agentId;
  const { notify, limits } = await settings(sdk);
  const old = kept.get(s.agentId);
  const byKey = new Map((old?.drives ?? []).map((d) => [d.key, d]));
  const byName = new Map((old?.drives ?? []).map((d) => [d.name, d]));

  const tell = async (
    type: string,
    payload: Record<string, Json>,
    subject: string,
    n: { title: string; body: string; severity: 'info' | 'warning' | 'critical'; key: string },
  ) => {
    await sdk.events.publish(type, payload, { subject });
    if (notify)
      await sdk.notify({
        title: n.title,
        body: n.body,
        severity: n.severity,
        subject,
        dedupKey: `${subject}:${n.key}`,
      });
  };

  // ---- drives ----------------------------------------------------------------------------
  const drives: KeptDrive[] = [];
  const matched = new Set<string>();
  const used = new Set<string>();
  for (const r of sample.drives) {
    let prev = byKey.get(driveKey(r));
    if (!prev) {
      // A drive that is spun down or unreadable has no serial: find it by its device. So
      // does one that was only ever seen that way and can now be read.
      const same = byName.get(r.name);
      if (same && (r.standby || r.error || same.readAt === null)) prev = same;
    }
    if (prev) matched.add(prev.key);
    const next = keep(r, prev, limits, at);
    // Two drives behind one bridge can report the same serial.
    if (used.has(next.key)) next.key = `${next.key}_${driveKey({ serial: '', name: r.name })}`;
    used.add(next.key);
    drives.push(next);

    const subject = driveSubject(s.agentId, next.key);
    const label = driveLabel(next);
    if (next.readAt === at && prev?.health !== next.health) {
      await sdk.status.set({
        subject,
        state: DRIVE_STATUS[next.health],
        ...(next.problems.length
          ? { reason: `${label} on ${host}: ${next.problems.join('; ')}`.slice(0, 500) }
          : {}),
      });
    }
    // Judged by an earlier version, before virtual disks were told apart.
    if (next.virtual && prev?.readAt) await sdk.status.set({ subject, state: 'unknown' });
    const news = driveNews(prev, next);
    if (!news) continue;
    const base = { drive: driveId(s.agentId, next.key), name: label, host };
    if (news === 'drive.recovered') {
      await tell(news, base, subject, {
        title: `${label} on ${host} looks healthy again`,
        body: 'It shows no warning sign any more.',
        severity: 'info',
        key: `recovered:${at}`,
      });
      continue;
    }
    await tell(news, { ...base, problems: next.problems }, subject, {
      title:
        news === 'drive.failed'
          ? `${label} on ${host} is failing`
          : `${label} on ${host} shows a warning sign`,
      body:
        `${next.problems.join('. ')}.` +
        (news === 'drive.failed' ? ' Back up what is on it and replace it.' : ''),
      severity: news === 'drive.failed' ? 'critical' : 'warning',
      key: `${news}:${next.problems.join('|')}`,
    });
  }
  // A drive that was there and isn't any more may have died outright. Only when other
  // drives were read: an empty list is more likely smartctl failing than every drive gone.
  if (sample.drives.length > 0) {
    for (const d of old?.drives ?? []) {
      if (matched.has(d.key) || d.readAt === null) continue;
      const subject = driveSubject(s.agentId, d.key);
      const label = driveLabel(d);
      await sdk.status.set({ subject, state: 'unknown' });
      await tell(
        'drive.removed',
        { drive: driveId(s.agentId, d.key), name: label, host },
        subject,
        {
          title: `${label} is gone from ${host}`,
          body: `The host no longer sees this drive (it was ${d.name}). If nobody took it out, it may have died.`,
          severity: 'warning',
          key: `removed:${at}`,
        },
      );
    }
  } else if (old) {
    drives.push(...old.drives);
  }

  // ---- pools -----------------------------------------------------------------------------
  const oldPools = new Map((old?.pools ?? []).map((p) => [poolId(s.agentId, p), p]));
  const pools: KeptPool[] = [];
  for (const r of sample.pools) {
    const id = poolId(s.agentId, r);
    const prev = oldPools.get(id);
    oldPools.delete(id);
    const next = keepPool(r, prev, at);
    pools.push(next);
    const subject = poolSubject(s.agentId, next);
    if (prev?.state !== next.state) {
      await sdk.status.set({
        subject,
        state: POOL_STATUS[next.state],
        ...(next.state === 'online'
          ? {}
          : { reason: `${poolLabel(next)} on ${host}: ${next.health || next.state}` }),
      });
    }
    const news = poolNews(prev, next);
    if (!news) continue;
    const base = { pool: id, name: next.name, host };
    if (news === 'pool.recovered') {
      await tell(news, base, subject, {
        title: `${poolLabel(next)} on ${host} is whole again`,
        body: 'Every member is back.',
        severity: 'info',
        key: `recovered:${at}`,
      });
    } else {
      const members =
        next.devices !== null && next.active !== null
          ? ` ${next.active} of ${next.devices} members are working.`
          : '';
      await tell(news, { ...base, state: next.state }, subject, {
        title:
          next.state === 'faulted'
            ? `${poolLabel(next)} on ${host} has failed`
            : `${poolLabel(next)} on ${host} is degraded`,
        body:
          (next.state === 'faulted'
            ? 'It is not available.'
            : 'It lost a member and has less (or no) redundancy left.') + members,
        severity: next.state === 'faulted' ? 'critical' : 'warning',
        key: `${next.state}:${next.troubleSince}`,
      });
    }
  }
  for (const p of oldPools.values())
    await sdk.status.set({ subject: poolSubject(s.agentId, p), state: 'unknown' }).catch(() => {});

  const next: Kept = { agentId: s.agentId, at, smartctl: sample.smartctl, drives, pools };
  kept.set(s.agentId, next);
  await sdk.kv.set(`${KV}${s.agentId}`, next as unknown as Json);
  if (agent) await sdk.metrics.write(metricsOf(agent, next, at));
}

/** Drop the hosts whose agent is gone or no longer reads disks. */
async function prune(sdk: Sdk) {
  const reading = new Set(
    (await agents(sdk, 0)).filter((a) => a.collectors.includes('disks')).map((a) => a.id),
  );
  for (const id of [...kept.keys()]) if (!reading.has(id)) await forget(sdk, id);
  for (const id of [...errors.keys()]) if (!reading.has(id)) errors.delete(id);
}

const hostOf = (v: Json | undefined) => (typeof v === 'string' && v ? v : null);

/** Hosts with something to show, and what is known there. */
async function hosts(sdk: Sdk, only: string | null): Promise<{ a: AgentInfo; k: Kept }[]> {
  const out: { a: AgentInfo; k: Kept }[] = [];
  for (const a of await agents(sdk)) {
    const k = kept.get(a.id);
    if (k && (!only || a.id === only)) out.push({ a, k });
  }
  return out.sort((x, y) => x.a.name.localeCompare(y.a.name));
}

async function driveViews(sdk: Sdk, only: string | null): Promise<DriveView[]> {
  return (await hosts(sdk, only))
    .flatMap(({ a, k }) => k.drives.map((d) => ({ ...d, ...where(a), id: driveId(a.id, d.key) })))
    .sort(byUrgency);
}

async function poolViews(sdk: Sdk, only: string | null): Promise<PoolView[]> {
  return (await hosts(sdk, only))
    .flatMap(({ a, k }) => k.pools.map((p) => ({ ...p, ...where(a), id: poolId(a.id, p) })))
    .sort(poolsByUrgency);
}

export interface Note {
  host: string;
  /** `waiting`: no reading yet; `error`: the last one failed; `smartctl`: not installed. */
  kind: 'waiting' | 'error' | 'smartctl';
  detail: string;
}

/** What to say about hosts that should be reading disks but show nothing (or less). */
async function notes(sdk: Sdk, only: string | null): Promise<Note[]> {
  const out: Note[] = [];
  for (const a of await agents(sdk)) {
    if (!a.collectors.includes('disks') || (only && a.id !== only)) continue;
    const k = kept.get(a.id);
    const error = errors.get(a.id);
    if (error?.startsWith("smartctl isn't installed"))
      out.push({ host: a.name, kind: 'smartctl', detail: '' });
    else if (error) out.push({ host: a.name, kind: 'error', detail: error });
    else if (!k) out.push({ host: a.name, kind: 'waiting', detail: '' });
    // A host with nothing to read (a virtual machine, say) only says so when it is asked about.
    else if (!k.smartctl && (only || k.pools.length))
      out.push({ host: a.name, kind: 'smartctl', detail: '' });
  }
  return out;
}

const RANGES = { '24h': 1, '7d': 7, '30d': 30 } as const;
export type Range = keyof typeof RANGES;
const rangeOf = (v: Json | undefined): Range =>
  typeof v === 'string' && v in RANGES ? (v as Range) : '24h';

export interface History {
  range: Range;
  x: number[];
  series: { label: string; values: (number | null)[] }[];
}

/** The temperature of a host's drives (up to eight of them) over a period. */
export async function history(sdk: Sdk, k: Kept, range: Range): Promise<History> {
  const from = new Date(Date.now() - RANGES[range] * 86400_000).toISOString();
  const drives = k.drives.filter((d) => d.tempC !== null).slice(0, 8);
  const rows = await Promise.all(
    drives.map((d) =>
      sdk.metrics
        .query({
          key: 'disks.temp',
          from,
          resolution: range === '24h' ? '5m' : '1h',
          agg: 'avg',
          tags: { agent: k.agentId, drive: d.key },
        })
        .catch(() => []),
    ),
  );
  const times = [...new Set(rows.flatMap((r) => r.map((p) => p.time)))].sort();
  return {
    range,
    x: times.map((t) => Math.round(Date.parse(t) / 1000)),
    series: drives.map((d, i) => {
      const at = new Map(rows[i]!.map((p) => [p.time, p.value]));
      return {
        label: `${driveLabel(d)} (${d.name.replace(/^\/dev\//, '')})`,
        values: times.map((t) => {
          const v = at.get(t);
          return v === undefined ? null : Math.round(v * 10) / 10;
        }),
      };
    }),
  };
}

export interface DrivesData {
  drives: DriveView[];
  notes: Note[];
}
export interface PoolsData {
  pools: PoolView[];
  notes: Note[];
}
export interface TemperatureData {
  host: string | null;
  history: History | null;
  notes: Note[];
}
export interface DeviceData {
  drives: DriveView[];
  pools: PoolView[];
  history: History | null;
  notes: Note[];
  /** This device's agent has the collector turned on. */
  reading: boolean;
  /** Nothing to show here: the device's page leaves the section out. */
  empty: boolean;
}

const MOCK_AT = new Date(0).toISOString();
const MOCK_WHERE = { agentId: 'nas', host: 'nas-01', deviceId: null, online: true };
const mockDrive = (over: Partial<DriveView>): DriveView => ({
  ...MOCK_WHERE,
  id: `nas/${over.key}`,
  key: 'A',
  name: '/dev/sda',
  kind: 'hdd',
  model: 'Example Red 8TB',
  serial: 'A',
  sizeBytes: 8e12,
  standby: false,
  passed: true,
  tempC: 36,
  powerOnHours: 21500,
  reallocated: 0,
  pending: 0,
  uncorrectable: 0,
  mediaErrors: null,
  criticalWarning: null,
  wearPct: null,
  sparePct: null,
  spareMinPct: null,
  error: '',
  health: 'ok',
  problems: [],
  hot: false,
  readAt: MOCK_AT,
  ...over,
});
const MOCK_DRIVES: DriveView[] = [
  mockDrive({
    key: 'C',
    name: '/dev/sdc',
    health: 'warning',
    reallocated: 16,
    tempC: 39,
    powerOnHours: 43800,
    problems: ['16 reallocated sectors'],
  }),
  mockDrive({ key: 'A', name: '/dev/sda' }),
  mockDrive({ key: 'B', name: '/dev/sdb', tempC: 35 }),
  mockDrive({
    key: 'N',
    name: '/dev/nvme0',
    kind: 'nvme',
    model: 'Example NVMe 1TB',
    sizeBytes: 1e12,
    tempC: 44,
    powerOnHours: 9100,
    reallocated: null,
    pending: null,
    uncorrectable: null,
    mediaErrors: 0,
    criticalWarning: 0,
    wearPct: 7,
    sparePct: 100,
    spareMinPct: 10,
  }),
];
const MOCK_POOLS: PoolView[] = [
  {
    ...MOCK_WHERE,
    id: 'nas/zfs/tank',
    name: 'tank',
    kind: 'zfs',
    level: '',
    state: 'online',
    health: 'ONLINE',
    sizeBytes: 16e12,
    usedBytes: 9.4e12,
    devices: null,
    active: null,
    progressPct: null,
    troubleSince: null,
  },
  {
    ...MOCK_WHERE,
    id: 'nas/md/md0',
    name: 'md0',
    kind: 'md',
    level: 'raid1',
    state: 'rebuilding',
    health: 'active [U_]',
    sizeBytes: 1e12,
    usedBytes: null,
    devices: 2,
    active: 1,
    progressPct: 42.5,
    troubleSince: MOCK_AT,
  },
];
function mockHistory(): History {
  const now = Math.round(Date.now() / 1000);
  const x = Array.from({ length: 48 }, (_, i) => now - (47 - i) * 1800);
  const wave = (base: number, phase: number) =>
    x.map((_, i) => Math.round((base + 3 * Math.sin((i + phase) / 7)) * 10) / 10);
  return {
    range: '24h',
    x,
    series: [
      { label: 'Example Red 8TB (sda)', values: wave(36, 0) },
      { label: 'Example Red 8TB (sdb)', values: wave(35, 2) },
      { label: 'Example NVMe 1TB (nvme0)', values: wave(44, 5) },
    ],
  };
}

export default defineModule({
  async onEnable(sdk) {
    kept.clear();
    errors.clear();
    agentCache = null;
    for (const { value } of await sdk.kv.list(KV)) {
      const k = value as unknown as Kept;
      if (k && typeof k.agentId === 'string' && Array.isArray(k.drives) && Array.isArray(k.pools))
        kept.set(k.agentId, k);
    }
    sdk.events.subscribe('agent.sample', (e) => onSample(sdk, e));
    sdk.schedule.every('1h', () => prune(sdk), { name: 'prune' });
  },

  widgets: {
    async drives(options, { sdk }): Promise<DrivesData> {
      const only = hostOf(options.host);
      return { drives: await driveViews(sdk, only), notes: await notes(sdk, only) };
    },
    async pools(options, { sdk }): Promise<PoolsData> {
      const only = hostOf(options.host);
      return { pools: await poolViews(sdk, only), notes: await notes(sdk, only) };
    },
    async temperature(options, { sdk }): Promise<TemperatureData> {
      const only = hostOf(options.host);
      const all = await hosts(sdk, only);
      const first = all.find(({ k }) => k.drives.some((d) => d.tempC !== null)) ?? all[0];
      return {
        host: first?.a.name ?? null,
        history: first ? await history(sdk, first.k, rangeOf(options.range)) : null,
        notes: await notes(sdk, only),
      };
    },
  },

  deviceSections: {
    async device(device, { sdk }): Promise<DeviceData> {
      const id = device.agentId;
      if (!id)
        return { drives: [], pools: [], history: null, notes: [], reading: false, empty: true };
      const k = kept.get(id);
      const agent = (await agents(sdk)).find((a) => a.id === id);
      const drives = await driveViews(sdk, id);
      const pools = await poolViews(sdk, id);
      const reading = agent?.collectors.includes('disks') ?? false;
      return {
        drives,
        pools,
        history: k ? await history(sdk, k, '24h') : null,
        notes: await notes(sdk, id),
        reading,
        // Windows rarely has smartctl, so it only gets the section once there's a drive to
        // show; elsewhere the section says what's missing.
        empty: !drives.length && !pools.length && (!reading || agent?.os === 'windows'),
      };
    },
  },

  lookups: {
    async hosts(query, { sdk }) {
      const q = query.trim().toLowerCase();
      return (await agents(sdk))
        .filter((a) => a.collectors.includes('disks'))
        .filter((a) => !q || `${a.name} ${a.hostname ?? ''}`.toLowerCase().includes(q))
        .map((a) => {
          const k = kept.get(a.id);
          return {
            label: a.name,
            detail: k ? `${k.drives.length} drives, ${k.pools.length} pools` : 'No reading yet',
            value: { host: a.id },
          };
        });
    },
  },

  mock: {
    widgets: {
      drives: (): DrivesData => ({ drives: MOCK_DRIVES, notes: [] }),
      pools: (): PoolsData => ({ pools: MOCK_POOLS, notes: [] }),
      temperature: (): TemperatureData => ({
        host: 'nas-01',
        history: mockHistory(),
        notes: [],
      }),
    },
  },
});
