import { readFileSync } from 'node:fs';
import type { AgentInfo, Json, Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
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
  disks: [{ mount: 'C:', total: 200 * GiB, used: 50 * GiB }],
  netRxBps: 0,
  netTxBps: 0,
  uptimeSec: 3600,
};

function setup() {
  const core = createFakeCore(module, { manifest, agents: AGENTS });
  const sample = (agentId: string, data: unknown, error?: string) =>
    core.emit({
      type: 'agent.sample',
      subject: `agent:${agentId}`,
      payload: {
        agentId,
        collector: 'system',
        at: new Date().toISOString(),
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

    const page = (await core.page('all')) as { hosts: View[] };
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

    expect(((await core.widget('overview')) as { hosts: View[] }).hosts).toHaveLength(2);
    expect(await core.widget('host', { host: 'dc' })).toMatchObject({ host: { name: 'MH-DC01' } });
    expect(await core.widget('host', { host: 'gone' })).toEqual({ host: null });
    expect((await core.lookup('hosts', 'mh')).map((x) => x.label)).toEqual(['MH-DC01']);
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
    ]);
    const d = (await core.deviceSection('device', { id: 1, typeId: null, agentId: 'nas' })) as {
      host: View;
      history: { x: number[]; cpu: (number | null)[]; mem: (number | null)[] };
    };
    expect(d.host.name).toBe('nas');
    expect(d.history.x).toHaveLength(1);
    expect(d.history.cpu).toEqual([42.3]);
    expect(d.history.mem).toEqual([75]);
    expect(await core.deviceSection('device', { id: 9, typeId: null, agentId: null })).toEqual({
      host: null,
      history: null,
    });
  });

  it('keeps the last reading when the collector fails, and ignores bad readings', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', linux);
    await sample('nas', null, 'permission denied');
    await sample('nas', { cpus: 'eight' });
    const nas = ((await core.page('all')) as { hosts: View[] }).hosts.find((h) => h.name === 'nas');
    expect(nas).toMatchObject({ cpu: 42.3, error: 'permission denied' });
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
