import { readFileSync } from 'node:fs';
import type { AgentInfo, Json, Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
import module, { type History } from './backend.ts';
import { parseRun, speed, turnOnCommand, type HostView } from './speed.ts';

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
  collectors: ['speedtest'],
  ...over,
});

const AGENTS = [
  agent({}),
  agent({ id: 'pi', name: 'pi', deviceId: 2 }),
  agent({ id: 'off', name: 'not-measuring', collectors: ['system'] }),
  agent({ id: 'dc', name: 'dc', os: 'windows', deviceId: 3, collectors: ['system'] }),
];

const run = (minutesAgo: number, down = 940e6, up = 48.5e6) => ({
  measuredAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  server: 'speed.example.com',
  downloadBps: down,
  uploadBps: up,
  pingMs: 8.42,
  jitterMs: 0.7,
  downBytes: 1,
  upBytes: 1,
});

function setup() {
  const core = createFakeCore(module, { manifest, agents: AGENTS });
  const sample = (agentId: string, data: unknown, error?: string, minutesAgo = 0) =>
    core.emit({
      type: 'agent.sample',
      subject: `agent:${agentId}`,
      // A second ago: metrics queries end at "now", exclusive.
      time: new Date(Date.now() - 1000 - minutesAgo * 60_000).toISOString(),
      payload: {
        agentId,
        collector: 'speedtest',
        at: new Date().toISOString(),
        ...(error ? { error } : { data: data as Json }),
      },
    });
  return { core, sample };
}

type Latest = { host: HostView | null };

describe('speed test', () => {
  it('shows only hosts that measure, with their last run in Mbit/s', async () => {
    const { core, sample } = setup();
    await core.start();
    expect((await core.lookup('hosts', '')).map((x) => x.label)).toEqual(['nas', 'pi']);
    let v = (await core.widget('latest')) as Latest;
    expect(v.host).toMatchObject({ name: 'nas', at: null, down: null });

    await sample('nas', run(0));
    v = (await core.widget('latest')) as Latest;
    expect(v.host).toMatchObject({
      down: 940,
      up: 48.5,
      ping: 8.42,
      jitter: 0.7,
      server: 'speed.example.com',
      error: null,
    });
    expect(v.host!.at).not.toBeNull();
    expect(await core.widget('latest', { host: 'gone' })).toEqual({ host: null });
    expect(((await core.widget('latest', { host: 'pi' })) as Latest).host?.down).toBeNull();
  });

  it('records each run once, however often the agent reports it', async () => {
    const { core, sample } = setup();
    await core.start();
    const first = run(200);
    await sample('nas', first, undefined, 200);
    await sample('nas', first, undefined, 190); // a reconnect: the same run again
    await sample('nas', first, undefined, 100);
    const second = run(20, 500e6);
    await sample('nas', second, undefined, 20);
    await sample('pi', run(20, 90e6, 9e6), undefined, 20);

    const downs = core.metrics.filter((m) => m.key === 'speedtest.down');
    expect(downs.map((m) => [m.value, m.deviceId, m.tags?.agent])).toEqual([
      [940, 1, 'nas'],
      [500, 1, 'nas'],
      [90, 2, 'pi'],
    ]);
    expect(new Set(core.metrics.map((m) => m.key))).toEqual(
      new Set(['speedtest.down', 'speedtest.up', 'speedtest.ping', 'speedtest.jitter']),
    );

    const h = (await core.widget('history', { range: '24h' })) as {
      host: HostView;
      history: History;
    };
    expect(h.host.name).toBe('nas');
    expect(h.history.range).toBe('24h');
    expect(h.history.down).toEqual([940, 500]); // nas's only, not pi's
    expect(h.history.up).toEqual([48.5, 48.5]);
    expect(h.history.x).toHaveLength(2);
    const d = (await core.deviceSection('device', { id: 2, typeId: null, agentId: 'pi' })) as {
      host: HostView;
      history: History;
    };
    expect(d.host.name).toBe('pi');
    expect(d.history.down).toEqual([90]);
    expect(await core.deviceSection('device', { id: 9, typeId: null, agentId: null })).toEqual({
      host: null,
      history: null,
      os: null,
    });
    // Not measuring: the page shows how to turn it on, with this host's command.
    expect(await core.deviceSection('device', { id: 3, typeId: null, agentId: 'dc' })).toEqual({
      host: null,
      history: null,
      os: 'windows',
    });
  });

  it("gives the host's own command to turn the test on", () => {
    expect(turnOnCommand('windows')).toContain('administrator PowerShell');
    expect(turnOnCommand('windows')).toContain('colony-agent.exe" settings --speedtest on');
    expect(turnOnCommand('windows')).not.toContain('sudo');
    expect(turnOnCommand('linux')).toMatch(/^sudo colony-agent settings --speedtest on/);
    expect(turnOnCommand(null)).toContain('Windows');
  });

  it('keeps the last good run on show when an attempt fails, and remembers it', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', run(5));
    await sample('nas', null, "couldn't reach speed.example.com: timeout");
    let v = (await core.widget('latest')) as Latest;
    expect(v.host).toMatchObject({ down: 940, error: "couldn't reach speed.example.com: timeout" });
    expect(core.metrics.filter((m) => m.key === 'speedtest.down')).toHaveLength(1);

    // The agent reconnects and reports the good run again: the error goes, no new point.
    const good = run(1);
    await sample('nas', good);
    await sample('nas', null, 'no data moved');
    await sample('nas', good);
    v = (await core.widget('latest')) as Latest;
    expect(v.host?.error).toBeNull();
    expect(core.metrics.filter((m) => m.key === 'speedtest.down')).toHaveLength(2);

    // A failure before any run.
    await sample('pi', null, 'no data moved');
    v = (await core.widget('latest', { host: 'pi' })) as Latest;
    expect(v.host).toMatchObject({ at: null, down: null, error: 'no data moved' });

    // What's on show survives a restart of the module.
    const stored = core.kv.get('last:nas')?.value as { run: { downloadBps: number } };
    expect(stored.run.downloadBps).toBe(940e6);
  });

  it('ignores what is not a run', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', { downloadBps: 'fast' });
    await sample('nas', { ...run(0), measuredAt: 'yesterday' });
    expect(core.metrics).toEqual([]);
    expect(parseRun({ ...run(0), downloadBps: -1 } as unknown as Json)).toBeNull();
    expect(parseRun(run(0) as unknown as Json)).toMatchObject({ pingMs: 8.42 });
  });

  it('writes speeds the way people say them', () => {
    expect(speed(null)).toBe('—');
    expect(speed(8.456)).toBe('8.46 Mbit/s');
    expect(speed(48.5)).toBe('48.5 Mbit/s');
    expect(speed(940.2)).toBe('940 Mbit/s');
    expect(speed(1234)).toBe('1.23 Gbit/s');
  });
});
