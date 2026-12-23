import { readFileSync } from 'node:fs';
import type { AgentInfo, Json, Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { describe, expect, it, vi } from 'vitest';
import module from './backend.ts';
import { parseReading } from './hosts.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const agent = (over: Partial<AgentInfo>): AgentInfo => ({
  id: 'nas',
  name: 'nas',
  hostname: 'nas.lan',
  os: 'linux',
  online: true,
  lastSeenAt: new Date().toISOString(),
  allowActions: false,
  deviceId: 1,
  collectors: ['system'],
  ...over,
});

const AGENTS = [
  agent({}),
  agent({ id: 'dc', name: 'MH-DC01', hostname: 'mh-dc01', os: 'windows', deviceId: 2 }),
  agent({ id: 'old', name: 'old', collectors: [] }), // an agent without the collector
];

const GiB = 1024 ** 3;
const linux = {
  cpuPercent: 42.345,
  cpus: 8,
  load: [0.5, 0.7, 0.9],
  memTotal: 16 * GiB,
  memUsed: 12 * GiB,
  swapTotal: 2 * GiB,
  swapUsed: 0.5 * GiB,
  disks: [
    { mount: '/', total: 100 * GiB, used: 40 * GiB },
    { mount: '/mnt/media', total: 1000 * GiB, used: 910 * GiB },
  ],
  netRxBps: 125000,
  netTxBps: 2500,
  uptimeSec: 86400,
};
const windows = {
  cpuPercent: 3,
  cpus: 4,
  memTotal: 8 * GiB,
  memUsed: 2 * GiB,
  pageFile: { total: 4 * GiB, used: 0.5 * GiB },
  disks: [{ mount: 'C:', total: 200 * GiB, used: 50 * GiB }],
  netRxBps: 0,
  netTxBps: 0,
  uptimeSec: 3600,
};

function setup() {
  const core = createFakeCore(module, { manifest, agents: AGENTS });
  const sample = (agentId: string, data: unknown, error?: string, hostClockMs = 0) =>
    core.emit({
      type: 'agent.sample',
      subject: `agent:${agentId}`,
      // When Colony got it: a second ago, as metrics queries end at "now", exclusive.
      time: new Date(Date.now() - 1000).toISOString(),
      payload: {
        agentId,
        collector: 'system',
        // When the host says it took it: its clock may be off by hostClockMs.
        at: new Date(Date.now() - 1000 + hostClockMs).toISOString(),
        ...(error ? { error } : { data: data as Json }),
      },
    });
  return { core, sample };
}

type View = {
  agentId: string;
  name: string;
  cpu: number | null;
  mem: number | null;
  disk: number | null;
  swap: number | null;
  pageFile: { total: number; used: number; percent: number } | null;
  disks: { mount: string; percent: number }[];
  netRx: number | null;
  load: number[] | null;
  stale: boolean;
  error: string | null;
};

describe('host stats', () => {
  it('shows every host with the collector, with percentages for the bars', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', linux);
    await sample('dc', windows);

    const page = (await core.widget('overview')) as { hosts: View[] };
    expect(page.hosts.map((h) => h.name)).toEqual(['MH-DC01', 'nas']);
    const nas = page.hosts[1]!;
    expect(nas).toMatchObject({
      cpu: 42.3,
      mem: 75,
      swap: 25,
      disk: 91, // the fullest disk
      netRx: 125000,
      load: [0.5, 0.7, 0.9],
      stale: false,
      error: null,
    });
    expect(nas.disks.map((d) => [d.mount, d.percent])).toEqual([
      ['/', 40],
      ['/mnt/media', 91],
    ]);
    // Windows has no load average.
    expect(page.hosts[0]).toMatchObject({ cpu: 3, mem: 25, disk: 25, load: null });

    expect(await core.widget('host', { host: 'dc' })).toMatchObject({ host: { name: 'MH-DC01' } });
    expect(await core.widget('host', { host: 'gone' })).toEqual({ host: null });
    expect((await core.lookup('hosts', 'mh')).map((x) => x.label)).toEqual(['MH-DC01']);
  });

  it('shows the page file on Windows, and never swap', async () => {
    const { core, sample } = setup();
    await core.start();
    const dc = async (reading: object) => {
      await sample('dc', reading);
      return ((await core.widget('host', { host: 'dc' })) as { host: View }).host;
    };
    expect(await dc(windows)).toMatchObject({ swap: null, pageFile: { percent: 12.5 } });
    // In use, but nothing in it yet.
    expect(await dc({ ...windows, pageFile: { total: GiB, used: 0 } })).toMatchObject({
      pageFile: { percent: 0 },
    });
    // No page file: no meter.
    const { pageFile: _, ...none } = windows;
    expect(await dc(none)).toMatchObject({ swap: null, pageFile: null });
    // An older agent sends reserved memory as swap, often "full": left out.
    expect(await dc({ ...none, swapTotal: 2 * GiB, swapUsed: 2 * GiB })).toMatchObject({
      swap: null,
      pageFile: null,
    });

    await sample('nas', linux);
    const nas = ((await core.widget('host', { host: 'nas' })) as { host: View }).host;
    expect(nas).toMatchObject({ swap: 25, pageFile: null });
  });

  it('fills the Devices list columns for devices with a host agent', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', linux);
    const cells = (await core.deviceColumns('stats', [
      { id: 1, agentId: 'nas' },
      { id: 2, agentId: 'dc' }, // no reading yet
      { id: 3 }, // no agent
    ])) as Record<number, Record<string, { text: string; meter?: { value: number } }>>;
    expect(Object.keys(cells)).toEqual(['1', '2']);
    expect(cells[2]).toEqual({});
    expect(cells[1]).toMatchObject({
      cpu: {
        text: '42%',
        meter: { value: 42.3, warn: 80, crit: 95 },
        title: '8 CPUs · load 0.50 0.70 0.90',
      },
      mem: { text: '75%', meter: { value: 75 } },
      disk: { text: '91%', meter: { value: 91 }, title: '/ 40%, /mnt/media 91%' },
    });
    expect(cells[1]!.net!.text).toMatch(/^↓ .+\/s ↑ .+\/s$/);
    expect(cells[1]!.cpu).not.toHaveProperty('stale');
  });

  it('keeps a point a minute as history for the device page', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', linux);
    await sample('nas', linux); // within the minute: not written again
    const keys = core.metrics.map((m) => `${m.key}@${m.deviceId}`);
    expect(keys).toEqual([
      'host.cpu@1',
      'host.mem@1',
      'host.disk@1',
      'host.net.rx@1',
      'host.net.tx@1',
      'host.disk.mount@1',
      'host.disk.mount@1',
    ]);
    const d = (await core.deviceSection('device', { id: 1, typeId: null, agentId: 'nas' })) as {
      host: View;
      history: {
        range: string;
        x: number[];
        cpu: (number | null)[];
        mem: (number | null)[];
        disk: (number | null)[];
        disks: { mount: string; values: (number | null)[] }[];
      };
    };
    expect(d.history.range).toBe('24h');
    expect(d.history.disk).toEqual([91]);
    expect(d.history.disks).toEqual([
      { mount: '/mnt/media', values: [91] }, // the fullest first
      { mount: '/', values: [40] },
    ]);
    expect(d.host.name).toBe('nas');
    expect(d.history.x).toHaveLength(1);
    expect(d.history.cpu).toEqual([42.3]);
    expect(d.history.mem).toEqual([75]);
    expect(await core.deviceSection('device', { id: 9, typeId: null, agentId: null })).toEqual({
      host: null,
      history: null,
      empty: true,
    });
  });

  it('answers for another time range, and only for the ones it knows', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('dc', windows);
    await core.sdk.metrics.write([
      { key: 'host.cpu', value: 9, deviceId: 2, time: new Date(Date.now() - 3 * 86400_000) },
    ]);
    const ask = async (range: string) =>
      (
        (await core.deviceSection('device', { id: 2, agentId: 'dc' }, { range })) as {
          history: { range: string; cpu: number[]; disks: unknown[] };
        }
      ).history;
    expect(await ask('1h')).toMatchObject({ range: '1h', cpu: [3], disks: [] }); // one disk: `disk`
    expect(await ask('7d')).toMatchObject({ range: '7d', cpu: [9, 3] });
    expect(await ask('constructor')).toMatchObject({ range: '24h' });
  });

  it('keeps the last reading when the collector fails, and ignores bad readings', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', linux);
    await sample('nas', null, 'permission denied');
    await sample('nas', { cpus: 'eight' });
    const nas = ((await core.widget('overview')) as { hosts: View[] }).hosts.find(
      (h) => h.name === 'nas',
    );
    expect(nas).toMatchObject({ cpu: 42.3, error: 'permission denied' });
  });

  it("goes by Colony's clock, and notes a host clock that is off", async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('dc', windows, undefined, -5 * 60_000); // MH-DC01 runs 5 minutes behind
    await sample('nas', linux);
    const hosts = (
      (await core.widget('overview')) as { hosts: (View & { clockSkewSec: number })[] }
    ).hosts;
    expect(hosts.find((h) => h.name === 'MH-DC01')).toMatchObject({
      stale: false,
      clockSkewSec: -300,
    });
    expect(hosts.find((h) => h.name === 'nas')).toMatchObject({ stale: false, clockSkewSec: 0 });
    // Its history is on Colony's time too.
    const t = core.metrics.find((m) => m.deviceId === 2)!.time;
    expect(Math.abs(Date.parse(t) - Date.now())).toBeLessThan(10_000);
    const cells = (await core.deviceColumns('stats', [{ id: 2, agentId: 'dc' }])) as Record<
      number,
      Record<string, { stale?: boolean }>
    >;
    expect(cells[2]!.cpu).not.toHaveProperty('stale');
  });

  it('only takes known fields with sane values', () => {
    expect(parseReading(null)).toBeNull();
    expect(parseReading({ cpus: -1 })).toBeNull();
    const r = parseReading({
      cpus: 2,
      cpuPercent: Number.NaN,
      memTotal: 100,
      memUsed: 50,
      load: [1, 'x', 3],
      disks: [{ mount: '/', total: 10, used: 20 }, { mount: 5 }, 'x'],
      extra: 'dropped',
    } as unknown as Json);
    expect(r).toEqual({
      cpus: 2,
      memTotal: 100,
      memUsed: 50,
      disks: [{ mount: '/', total: 10, used: 10 }],
    });
  });
});

it('needs attention: disks that are nearly full, not the ones of a host that is silent', async () => {
  const { core, sample } = setup();
  await core.start();
  const disk = (mount: string, used: number) => ({
    mount,
    total: 1000 * 2 ** 30,
    used: used * 2 ** 30,
  });
  await sample('nas', { cpus: 4, disks: [disk('/', 500), disk('/data', 900), disk('/old', 999)] });
  expect(await core.attention()).toMatchObject([
    {
      title: '/data on nas is 90% full',
      severity: 'warning',
      subject: 'device:1',
      metric: 'host.disk',
    },
    { title: '/old on nas is 99% full', severity: 'critical', href: '/devices/1' },
  ]);
  vi.useFakeTimers({ now: Date.now() + 10 * 60_000 });
  expect(await core.attention()).toEqual([]);
  vi.useRealTimers();
});
