import { readFileSync } from 'node:fs';
import type { AgentInfo, Json, Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
import module, {
  type DeviceData,
  type DrivesData,
  type PoolsData,
  type TemperatureData,
} from './backend.ts';
import {
  DEFAULT_LIMITS,
  age,
  isVirtual,
  judge,
  parseSample,
  size,
  type DriveReading,
} from './drives.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const agent = (over: Partial<AgentInfo>): AgentInfo => ({
  id: 'nas',
  name: 'nas-01',
  hostname: 'nas-01.lan',
  os: 'linux',
  online: true,
  lastSeenAt: new Date().toISOString(),
  allowActions: false,
  deviceId: 1,
  collectors: ['disks'],
  ...over,
});

const AGENTS = [
  agent({}),
  agent({ id: 'pve', name: 'pve-01', deviceId: 2 }),
  agent({ id: 'plain', name: 'no-disks', deviceId: 3, collectors: ['system'] }),
];

const hdd = (over: Record<string, Json> = {}) => ({
  name: '/dev/sda',
  type: 'sat',
  kind: 'hdd',
  model: 'Example Red 8TB',
  serial: 'WD-A1',
  sizeBytes: 8e12,
  passed: true,
  tempC: 36,
  powerOnHours: 21500,
  reallocated: 0,
  pending: 0,
  uncorrectable: 0,
  ...over,
});
const nvme = (over: Record<string, Json> = {}) => ({
  name: '/dev/nvme0',
  type: 'nvme',
  kind: 'nvme',
  model: 'Example NVMe 1TB',
  serial: 'NV 1',
  passed: true,
  tempC: 45,
  powerOnHours: 900,
  mediaErrors: 0,
  criticalWarning: 0,
  wearPct: 7,
  sparePct: 100,
  spareMinPct: 10,
  ...over,
});
const tank = (over: Record<string, Json> = {}) => ({
  name: 'tank',
  kind: 'zfs',
  state: 'online',
  health: 'ONLINE',
  sizeBytes: 16e12,
  usedBytes: 4e12,
  ...over,
});

function setup(settings: Record<string, Json> = {}, agents = AGENTS) {
  let clock = Date.now() - 6 * 3600_000;
  const core = createFakeCore(module, { manifest, agents, settings, now: () => clock });
  /** A sample five minutes after the last one. */
  const sample = (
    agentId: string,
    drives: unknown[] | null,
    pools: unknown[] = [],
    extra: { error?: string; smartctl?: boolean } = {},
  ) => {
    clock += 300_000;
    return core.emit({
      type: 'agent.sample',
      subject: `agent:${agentId}`,
      time: new Date(clock).toISOString(),
      payload: {
        agentId,
        collector: 'disks',
        at: new Date(clock).toISOString(),
        ...(extra.error
          ? { error: extra.error }
          : {
              data: {
                drives: drives as Json,
                pools: pools as Json,
                smartctl: extra.smartctl ?? true,
              },
            }),
      },
    });
  };
  return { core, sample };
}

describe('disks', () => {
  it('shows drives worst first, and says what is missing on hosts with nothing', async () => {
    const { core, sample } = setup();
    await core.start();
    expect(await core.widget('drives')).toEqual({
      drives: [],
      notes: [
        { host: 'nas-01', kind: 'waiting', detail: '' },
        { host: 'pve-01', kind: 'waiting', detail: '' },
      ],
    });
    await sample('pve', null, [], { error: "smartctl isn't installed (smartmontools 7 or later)" });
    await sample('nas', [
      hdd(),
      hdd({ name: '/dev/sdb', serial: 'WD-B2', reallocated: 16 }),
      nvme(),
    ]);

    const w = (await core.widget('drives')) as DrivesData;
    expect(w.drives.map((d) => [d.id, d.health, d.problems])).toEqual([
      ['nas/WD-B2', 'warning', ['16 reallocated sectors']],
      ['nas/NV_1', 'ok', []],
      ['nas/WD-A1', 'ok', []],
    ]);
    expect(w.drives[0]).toMatchObject({ host: 'nas-01', online: true, kind: 'hdd', tempC: 36 });
    expect(w.notes).toEqual([{ host: 'pve-01', kind: 'smartctl', detail: '' }]);
    expect(core.statuses).toEqual([
      { subject: 'disks:nas:WD-A1', state: 'up' },
      {
        subject: 'disks:nas:WD-B2',
        state: 'degraded',
        reason: 'Example Red 8TB on nas-01: 16 reallocated sectors',
      },
      { subject: 'disks:nas:NV_1', state: 'up' },
    ]);
    // A drive that already has a warning sign when first seen is news; healthy ones aren't.
    expect(core.published.map((e) => [e.type, e.subject])).toEqual([
      ['drive.degraded', 'disks:nas:WD-B2'],
    ]);
    expect(core.notifications).toEqual([
      expect.objectContaining({
        title: 'Example Red 8TB on nas-01 shows a warning sign',
        body: '16 reallocated sectors.',
        severity: 'warning',
      }),
    ]);

    expect(await core.widget('drives', { host: 'pve' })).toMatchObject({ drives: [] });
    expect((await core.lookup('hosts', 'PVE')).map((x) => [x.value, x.detail])).toEqual([
      [{ host: 'pve' }, 'No reading yet'],
    ]);
    expect((await core.lookup('hosts', '')).map((x) => x.detail)).toEqual([
      '3 drives, 0 pools',
      'No reading yet',
    ]);
    expect((await core.lookup('hosts', '')).map((x) => x.label)).toEqual(['nas-01', 'pve-01']);
  });

  it('tells a drive going bad once per step, and when it is fine again', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', [hdd()]);
    await sample('nas', [hdd({ pending: 8 })]);
    await sample('nas', [hdd({ pending: 8 })]);
    expect(core.published.map((e) => e.type)).toEqual(['drive.degraded']);
    // More damage is news again; the same amount isn't.
    await sample('nas', [hdd({ pending: 8, reallocated: 40 })]);
    await sample('nas', [hdd({ pending: 8, reallocated: 40 })]);
    expect(core.published.map((e) => e.type)).toEqual(['drive.degraded', 'drive.degraded']);
    expect(core.notifications.at(-1)).toMatchObject({
      body: '40 reallocated sectors. 8 sectors waiting to be remapped.',
    });

    await sample('nas', [hdd({ passed: false, pending: 8, reallocated: 40 })]);
    await sample('nas', [hdd({ passed: false, pending: 8, reallocated: 90 })]);
    expect(core.published.map((e) => e.type)).toEqual([
      'drive.degraded',
      'drive.degraded',
      'drive.failed',
    ]);
    expect(core.notifications.at(-1)).toMatchObject({
      title: 'Example Red 8TB on nas-01 is failing',
      severity: 'critical',
      body: expect.stringContaining('Back up what is on it and replace it.'),
    });
    expect(core.statuses.at(-1)).toMatchObject({ subject: 'disks:nas:WD-A1', state: 'down' });
    expect(core.published.at(-1)!.payload).toMatchObject({
      drive: 'nas/WD-A1',
      name: 'Example Red 8TB',
      host: 'nas-01',
    });

    // The same drive on another device name (after a reboot) is the same drive.
    await sample('nas', [hdd({ name: '/dev/sdf' })]);
    expect(core.published.at(-1)!.type).toBe('drive.recovered');
    expect(core.notifications.at(-1)).toMatchObject({ severity: 'info' });
    expect(core.statuses.at(-1)).toEqual({ subject: 'disks:nas:WD-A1', state: 'up' });
    expect(core.notifications).toHaveLength(4);
  });

  it('judges heat with some slack, wear and NVMe warnings', () => {
    const r = parseSample({ drives: [hdd()], pools: [], smartctl: true }).drives[0]!;
    const at = (over: Partial<DriveReading>, wasHot = false) =>
      judge({ ...r, ...over }, DEFAULT_LIMITS, wasHot);
    expect(at({ tempC: 54 })).toMatchObject({ health: 'ok', hot: false });
    expect(at({ tempC: 55 })).toMatchObject({
      health: 'warning',
      hot: true,
      problems: ['55 °C (limit 55 °C)'],
    });
    // Once hot, it has to cool three degrees to count as cool again.
    expect(at({ tempC: 53 }, true)).toMatchObject({ health: 'warning', hot: true });
    expect(at({ tempC: 52 }, true)).toMatchObject({ health: 'ok', hot: false });
    // NVMe drives run hotter.
    expect(at({ kind: 'nvme', tempC: 65 })).toMatchObject({ health: 'ok' });
    expect(at({ kind: 'nvme', tempC: 71 })).toMatchObject({ health: 'warning' });
    expect(at({ kind: 'ssd', wearPct: 93 }).problems).toEqual(['93% of its rated life used']);
    expect(at({ kind: 'nvme', sparePct: 4, spareMinPct: 10 }).problems).toEqual([
      'Only 4% spare capacity left',
    ]);
    expect(at({ kind: 'nvme', criticalWarning: 4, mediaErrors: 1 })).toMatchObject({
      health: 'failing',
      problems: ['It raised an NVMe critical warning', '1 media error'],
    });
    expect(at({ passed: null, tempC: null, powerOnHours: null, reallocated: null }).health).toBe(
      'unknown',
    );
  });

  it('uses the temperature limits from the settings', async () => {
    const { core, sample } = setup({ hotC: 40, notify: false });
    await core.start();
    await sample('nas', [hdd({ tempC: 41 })]);
    expect(((await core.widget('drives')) as DrivesData).drives[0]).toMatchObject({
      health: 'warning',
      problems: ['41 °C (limit 40 °C)'],
    });
    // Events still go out; notifications are off.
    expect(core.published.map((e) => e.type)).toEqual(['drive.degraded']);
    expect(core.notifications).toEqual([]);
  });

  it('leaves a spun-down or unreadable drive as it was last read', async () => {
    const { core, sample } = setup();
    await core.start();
    // Never read yet: there, but nothing known and nothing said.
    await sample('nas', [{ name: '/dev/sda', type: 'sat', kind: 'unknown', standby: true }]);
    let d = ((await core.widget('drives')) as DrivesData).drives;
    expect(d).toMatchObject([{ id: 'nas/sda', health: 'unknown', standby: true, readAt: null }]);
    expect(core.statuses).toEqual([]);

    await sample('nas', [hdd({ reallocated: 5 })]);
    await sample('nas', [{ name: '/dev/sda', type: 'sat', kind: 'unknown', standby: true }]);
    d = ((await core.widget('drives')) as DrivesData).drives;
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({
      id: 'nas/WD-A1',
      health: 'warning',
      standby: true,
      model: 'Example Red 8TB',
      tempC: 36,
    });
    await sample('nas', [
      { name: '/dev/sda', type: 'sat', kind: 'unknown', error: 'smartctl took too long' },
    ]);
    d = ((await core.widget('drives')) as DrivesData).drives;
    expect(d[0]).toMatchObject({
      health: 'warning',
      standby: false,
      error: 'smartctl took too long',
    });
    await sample('nas', [hdd({ reallocated: 5 })]);
    // One warning in all: waking up or a failed read is no news, and nothing was "removed".
    expect(core.published.map((e) => e.type)).toEqual(['drive.degraded']);
    expect(core.statuses.map((s) => s.state)).toEqual(['degraded']);
  });

  it('says when a drive is gone, but not when smartctl just returned nothing', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', [hdd(), hdd({ name: '/dev/sdb', serial: 'WD-B2' })]);
    await sample('nas', []);
    expect(((await core.widget('drives')) as DrivesData).drives).toHaveLength(2);
    expect(core.published).toEqual([]);

    await sample('nas', [hdd()]);
    expect(((await core.widget('drives')) as DrivesData).drives.map((d) => d.id)).toEqual([
      'nas/WD-A1',
    ]);
    expect(core.published.map((e) => [e.type, e.subject])).toEqual([
      ['drive.removed', 'disks:nas:WD-B2'],
    ]);
    expect(core.notifications[0]).toMatchObject({
      title: 'Example Red 8TB is gone from nas-01',
      severity: 'warning',
      body: expect.stringContaining('it was /dev/sdb'),
    });
    expect(core.statuses.at(-1)).toEqual({ subject: 'disks:nas:WD-B2', state: 'unknown' });
  });

  it('gives a virtual disk no verdict, whatever it reports', async () => {
    const { core, sample } = setup();
    await core.start();
    const vm = { type: 'scsi', kind: 'unknown', model: 'VMware Virtual disk', serial: '' };
    await sample('nas', [
      hdd({ ...vm, passed: true, tempC: 0 }),
      hdd({ ...vm, name: '/dev/sdb', error: "smartctl couldn't read this drive" }),
      hdd({ name: '/dev/sdc' }),
    ]);
    const w = (await core.widget('drives')) as DrivesData;
    expect(w.drives.filter((d) => d.virtual)).toEqual([
      expect.objectContaining({ name: '/dev/sda', health: 'unknown', tempC: null, error: '' }),
      expect.objectContaining({ name: '/dev/sdb', health: 'unknown', tempC: null, error: '' }),
    ]);
    // Only the real drive has a status and history.
    expect(core.statuses).toEqual([{ subject: 'disks:nas:WD-A1', state: 'up' }]);
    expect(core.published).toEqual([]);
    expect(core.notifications).toEqual([]);

    for (const m of [
      'QEMU HARDDISK',
      'QEMU QEMU HARDDISK',
      'VBOX HARDDISK',
      'Msft Virtual Disk',
      'VMware Virtual NVMe Disk',
    ])
      expect(isVirtual(m), m).toBe(true);
    for (const m of ['Example Red 8TB', 'Samsung SSD 990 PRO', ''])
      expect(isVirtual(m), m).toBe(false);
  });

  it('keeps two drives apart that report the same serial', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', [hdd({ serial: 'SAME' }), hdd({ name: '/dev/sdb', serial: 'SAME' })]);
    expect(((await core.widget('drives')) as DrivesData).drives.map((d) => d.id)).toEqual([
      'nas/SAME',
      'nas/SAME_sdb',
    ]);
  });

  it('follows a pool from degraded through the rebuild to whole again', async () => {
    const { core, sample } = setup();
    await core.start();
    const md = (over: Record<string, Json> = {}) => ({
      name: 'md0',
      kind: 'md',
      level: 'raid1',
      state: 'online',
      health: 'active [UU]',
      sizeBytes: 1e12,
      devices: 2,
      active: 2,
      ...over,
    });
    await sample('nas', [hdd()], [tank(), md()]);
    expect(core.published).toEqual([]);
    let p = ((await core.widget('pools')) as PoolsData).pools;
    expect(p.map((x) => [x.id, x.state])).toEqual([
      ['nas/md/md0', 'online'],
      ['nas/zfs/tank', 'online'],
    ]);

    await sample(
      'nas',
      [hdd()],
      [tank(), md({ state: 'degraded', health: 'active [U_]', active: 1 })],
    );
    await sample(
      'nas',
      [hdd()],
      [tank(), md({ state: 'degraded', health: 'active [U_]', active: 1 })],
    );
    expect(core.published.map((e) => [e.type, e.subject])).toEqual([
      ['pool.degraded', 'disks:nas:pool:md:md0'],
    ]);
    expect(core.notifications[0]).toMatchObject({
      title: 'RAID array md0 on nas-01 is degraded',
      body: 'It lost a member and has less (or no) redundancy left. 1 of 2 members are working.',
      severity: 'warning',
    });
    await sample(
      'nas',
      [hdd()],
      [tank(), md({ state: 'rebuilding', health: 'active [U_]', active: 1, progressPct: 40 })],
    );
    p = ((await core.widget('pools')) as PoolsData).pools;
    expect(p[0]).toMatchObject({ name: 'md0', state: 'rebuilding', progressPct: 40 });
    expect(p[0]!.troubleSince).not.toBeNull();
    expect(core.published).toHaveLength(1);

    await sample('nas', [hdd()], [tank(), md()]);
    expect(core.published.at(-1)).toMatchObject({ type: 'pool.recovered' });
    expect(core.notifications.at(-1)).toMatchObject({
      title: 'RAID array md0 on nas-01 is whole again',
      severity: 'info',
    });

    // A ZFS pool that fails outright is critical; a routine resync of a healthy array is not news.
    await sample(
      'nas',
      [hdd()],
      [tank({ state: 'faulted', health: 'FAULTED' }), md({ state: 'rebuilding' })],
    );
    expect(core.published.at(-1)).toMatchObject({
      type: 'pool.degraded',
      payload: { pool: 'nas/zfs/tank', state: 'faulted' },
    });
    expect(core.notifications.at(-1)).toMatchObject({
      title: 'ZFS pool tank on nas-01 has failed',
      severity: 'critical',
    });
    await sample('nas', [hdd()], [tank(), md()]);
    expect(core.published.map((e) => e.type)).toEqual([
      'pool.degraded',
      'pool.recovered',
      'pool.degraded',
      'pool.recovered',
    ]);
    expect(core.statuses.filter((s) => s.subject.includes(':pool:')).map((s) => s.state)).toEqual([
      'up',
      'up',
      'degraded',
      'degraded', // rebuilding
      'up',
      'down',
      'degraded',
      'up',
      'up',
    ]);
  });

  it('mentions a host with nothing to read only when asked about that host', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', [hdd()]);
    await sample('pve', [], [], { smartctl: false });
    expect(((await core.widget('drives')) as DrivesData).notes).toEqual([]);
    const d = (await core.deviceSection('device', {
      id: 2,
      typeId: null,
      agentId: 'pve',
    })) as DeviceData;
    expect(d.notes).toMatchObject([{ host: 'pve-01', kind: 'smartctl' }]);
  });

  it('shows pools on a host without smartctl, and says smartctl is missing', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('pve', [], [tank()], { smartctl: false });
    expect(await core.widget('pools', { host: 'pve' })).toMatchObject({
      pools: [{ name: 'tank', host: 'pve-01', usedBytes: 4e12 }],
      notes: [{ host: 'pve-01', kind: 'smartctl' }],
    });
  });

  it('keeps temperature history per drive, and fills the device page', async () => {
    const { core, sample } = setup();
    await core.start();
    for (const t of [36, 37, 38]) {
      await sample('nas', [hdd({ tempC: t }), nvme({ tempC: t + 10 })], [tank()]);
    }
    await sample(
      'nas',
      [{ name: '/dev/sda', type: 'sat', kind: 'unknown', standby: true }, nvme({ tempC: 50 })],
      [tank()],
    );
    const temps = core.metrics.filter((m) => m.key === 'disks.temp');
    // Nothing is written for a drive that wasn't read.
    expect(temps.filter((m) => m.tags?.drive === 'WD-A1').map((m) => m.value)).toEqual([
      36, 37, 38,
    ]);
    expect(temps.filter((m) => m.tags?.drive === 'NV_1').map((m) => m.value)).toEqual([
      46, 47, 48, 50,
    ]);
    expect(core.metrics.find((m) => m.key === 'disks.pool_used')).toMatchObject({
      value: 25,
      tags: { agent: 'nas', pool: 'zfs/tank' },
      deviceId: 1,
    });
    expect(core.metrics.filter((m) => m.key === 'disks.wear').at(-1)!.value).toBe(7);

    const t = (await core.widget('temperature', { range: '7d' })) as TemperatureData;
    expect(t.host).toBe('nas-01');
    expect(t.history!.range).toBe('7d');
    expect(t.history!.series.map((s) => s.label)).toEqual([
      'Example Red 8TB (sda)',
      'Example NVMe 1TB (nvme0)',
    ]);
    expect(t.history!.x.length).toBeGreaterThan(0);

    const dev = (await core.deviceSection('device', { id: 1, agentId: 'nas' })) as DeviceData;
    expect(dev).toMatchObject({ reading: true, notes: [] });
    expect(dev.drives).toHaveLength(2);
    expect(dev.pools).toHaveLength(1);
    expect(dev.history!.series).toHaveLength(2);
    expect(await core.deviceSection('device', { id: 3, agentId: 'plain' })).toMatchObject({
      drives: [],
      reading: false,
    });
    expect(await core.deviceSection('device', { id: 9 })).toMatchObject({
      drives: [],
      reading: false,
      empty: true,
    });
  });

  it('leaves the section off a Windows page until there is a drive to show', async () => {
    const { core, sample } = setup({}, [agent({ id: 'desk', os: 'windows' }), agent({})]);
    await core.start();
    const empty = async (id: number, agentId: string) =>
      ((await core.deviceSection('device', { id, agentId })) as DeviceData).empty;
    await sample('desk', [], [], { smartctl: false });
    await sample('nas', [], [], { smartctl: false });
    expect(await empty(1, 'nas')).toBe(false); // says smartctl is missing
    expect(await empty(4, 'desk')).toBe(true);
    await sample('desk', [nvme()]);
    expect(await empty(4, 'desk')).toBe(false);
  });

  it('remembers what it knew across a restart', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample(
      'nas',
      [hdd({ reallocated: 3 })],
      [tank({ state: 'degraded', health: 'DEGRADED' })],
    );
    await core.stop();
    await core.start();
    const w = (await core.widget('drives')) as DrivesData;
    expect(w.drives[0]).toMatchObject({ id: 'nas/WD-A1', health: 'warning' });
    const before = core.published.length;
    await sample(
      'nas',
      [hdd({ reallocated: 3 })],
      [tank({ state: 'degraded', health: 'DEGRADED' })],
    );
    expect(core.published).toHaveLength(before);
  });

  it('drops what is not a drive or a pool, and formats sizes and ages', () => {
    const s = parseSample({
      drives: [
        hdd(),
        { name: 'sda' },
        { name: '/dev/sd a' },
        'x',
        hdd({ tempC: 'hot', passed: 'yes' }),
      ],
      pools: [tank(), tank(), { name: 'bad name' }, { name: 'md0', kind: 'md', state: 'weird' }],
      smartctl: true,
    } as Json);
    expect(s.drives).toHaveLength(2);
    expect(s.drives[1]).toMatchObject({ tempC: null, passed: null });
    expect(s.pools.map((p) => [p.kind, p.name, p.state])).toEqual([
      ['zfs', 'tank', 'online'],
      ['md', 'md0', 'faulted'],
    ]);
    expect(parseSample(undefined)).toEqual({ drives: [], pools: [], smartctl: false });
    expect([size(8e12), size(500107862016), size(1.5e12), size(null)]).toEqual([
      '8 TB',
      '500 GB',
      '1.5 TB',
      '',
    ]);
    expect([age(20), age(900), age(43800), age(null)]).toEqual([
      '20 h',
      '38 days',
      '5.0 years',
      '',
    ]);
  });
});
