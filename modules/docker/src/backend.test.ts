import { readFileSync } from 'node:fs';
import type { AgentInfo, Json, Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { describe, expect, it, vi } from 'vitest';
import module from './backend.ts';
import { changes, parseReading, parseTarget, type Container, type Reading } from './docker.ts';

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
  allowActions: true,
  deviceId: 1,
  collectors: ['docker'],
  ...over,
});

const AGENTS = [
  agent({}),
  agent({ id: 'pi', name: 'pi', hostname: 'pi.lan', allowActions: false, deviceId: 2 }),
  agent({ id: 'win', name: 'desk', collectors: [] }),
];

const c = (name: string, state = 'running', over: Partial<Container> = {}): Container => ({
  id: `${name}0000000000`.slice(0, 12),
  name,
  image: `${name}:latest`,
  state,
  status: state === 'running' ? 'Up 2 hours' : 'Exited (0) 1 hour ago',
  created: 1700000000,
  ...(state === 'running'
    ? { startedAt: '2026-12-18T08:00:00Z', cpuPercent: 1.5, memBytes: 50 << 20, memLimit: 1 << 30 }
    : {}),
  ...over,
});

const reading = (...containers: Container[]): Reading => ({
  available: true,
  engine: { version: '29.1.0', apiVersion: '1.52', os: 'linux', arch: 'amd64' },
  containers,
});

function setup(opts: { agentAct?: (...a: unknown[]) => unknown; kv?: [string, Json][] } = {}) {
  const core = createFakeCore(module, {
    manifest,
    agents: AGENTS,
    ...(opts.agentAct ? { agentAct: opts.agentAct } : {}),
  });
  const sample = (agentId: string, data: unknown, error?: string, hostClockMs = 0) =>
    core.emit({
      type: 'agent.sample',
      subject: `agent:${agentId}`,
      // When Colony got it: a second ago, as metrics queries end at "now", exclusive.
      time: new Date(Date.now() - 1000).toISOString(),
      payload: {
        agentId,
        collector: 'docker',
        at: new Date(Date.now() - 1000 + hostClockMs).toISOString(),
        ...(error ? { error } : { data: data as Json }),
      },
    });
  return { core, sample };
}

type Page = {
  hosts: {
    agentId: string;
    name: string;
    available: boolean;
    reason: string | null;
    canAct: boolean;
    running: number;
    stopped: number;
    stale: boolean;
    error: string | null;
    containers: { name: string; state: string; target: string }[];
  }[];
  totals: { hosts: number; running: number; stopped: number; unhealthy: number };
};

describe('docker module', () => {
  it('shows containers from two hosts, grouped by host', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', reading(c('web'), c('db'), c('old', 'exited')));
    await sample('pi', reading(c('pihole', 'running', { health: 'unhealthy' })));

    const page = (await core.page('all')) as Page;
    expect(page.hosts.map((h) => [h.name, h.running, h.stopped, h.canAct])).toEqual([
      ['nas', 2, 1, true],
      ['pi', 1, 0, false], // installed read-only
    ]);
    expect(page.totals).toEqual({ hosts: 2, running: 3, stopped: 1, unhealthy: 1 });
    expect(page.hosts[0]!.containers.map((x) => x.target)).toEqual([
      'container:nas/web',
      'container:nas/db',
      'container:nas/old',
    ]);
    expect(page.hosts[0]!.stale).toBe(false);

    expect(await core.widget('summary')).toMatchObject({ running: 3, stopped: 1, host: null });
    expect(await core.widget('summary', { host: 'pi' })).toMatchObject({
      running: 1,
      stopped: 0,
      host: 'pi',
    });
    expect(await core.widget('host', { host: 'pi' })).toMatchObject({ host: { name: 'pi' } });
    expect(await core.widget('host')).toMatchObject({ host: { name: 'nas' } }); // the first
    expect(await core.deviceSection('device', { id: 2, agentId: 'pi' })).toMatchObject({
      host: { name: 'pi', running: 1 },
      empty: false,
    });
    expect(await core.deviceSection('device', { id: 9 })).toEqual({ host: null, empty: true });

    expect(await core.lookup('hosts', 'p')).toEqual([
      { label: 'pi', detail: '1 running, 0 stopped', value: { host: 'pi' } },
    ]);
    expect(await core.lookup('containers', 'pihole')).toEqual([
      {
        label: 'pihole',
        detail: 'pi · pihole:latest',
        value: { label: 'pihole', target: 'container:pi/pihole' },
      },
    ]);
    expect(await core.search('pihole')).toEqual([
      {
        title: 'pihole',
        subtitle: 'pi · pihole:latest · running',
        icon: 'box',
        href: '/m/docker/containers?q=pihole',
      },
    ]);
  });

  it("goes by Colony's clock, so a host whose clock is behind still looks live", async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', reading(c('web')), undefined, -10 * 60_000);
    expect(((await core.page('all')) as Page).hosts[0]!.stale).toBe(false);
  });

  it('reports hosts without Docker and collector errors', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', reading(c('web')));
    await sample('nas', null, 'listing containers: Docker answered 500');
    await sample('pi', { available: false, reason: "Docker isn't installed", containers: [] });

    const page = (await core.page('all')) as Page;
    expect(page.hosts[0]).toMatchObject({
      running: 1, // what it saw last
      error: 'listing containers: Docker answered 500',
    });
    expect(page.hosts[1]).toMatchObject({ available: false, reason: "Docker isn't installed" });
    expect(page.totals.hosts).toBe(1);
    expect(await core.lookup('hosts', '')).toHaveLength(1);
  });

  it('leaves the section off the page of a device without Docker', async () => {
    const { core, sample } = setup();
    await core.start();
    const empty = async (id: number, agentId: string) =>
      ((await core.deviceSection('device', { id, agentId })) as { empty: boolean }).empty;
    expect(await empty(3, 'win')).toBe(true); // its agent has no Docker collector
    const reason = "Docker isn't installed on this host (no Docker socket).";
    await sample('pi', { available: false, reason, containers: [] });
    expect(await empty(2, 'pi')).toBe(true);
    // Docker is there, so what's wrong with it is worth showing.
    await sample('pi', { available: false, reason: "Docker isn't running: x", containers: [] });
    expect(await empty(2, 'pi')).toBe(false);
  });

  it('publishes container events when something changes, not on the first reading', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', reading(c('web'), c('db'), c('old', 'exited')));
    expect(core.published).toEqual([]);

    await sample(
      'nas',
      reading(c('web', 'running', { restartCount: 1 }), c('db', 'exited'), c('new')),
    );
    expect(core.published.map((e) => [e.type, e.subject])).toEqual([
      ['container.restarted', 'container:nas/web'],
      ['container.stopped', 'container:nas/db'],
      ['container.created', 'container:nas/new'],
      ['container.started', 'container:nas/new'],
      ['container.removed', 'container:nas/old'],
    ]);
    expect(core.published[1]!.payload).toEqual({
      agentId: 'nas',
      host: 'nas',
      name: 'db',
      id: 'db0000000000',
      image: 'db:latest',
      state: 'exited',
      previous: 'running',
    });
  });

  it('keeps the last readings across a restart', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', reading(c('web')));
    expect([...core.kv.keys()]).toEqual(['host:nas']);
    await core.stop();
    await core.start({ installed: true });
    const page = (await core.page('all')) as Page;
    expect(page.hosts[0]!.containers.map((x) => x.name)).toEqual(['web']);
    // The same reading again: no events.
    await sample('nas', reading(c('web')));
    expect(core.published).toEqual([]);
  });

  it("opens one container with its history, only on the device's own host", async () => {
    const { core, sample } = setup();
    await core.start();
    const rates = { cpus: 4, netRxBps: 1000, netTxBps: 10, networks: ['proxy'] };
    await sample('nas', reading(c('web', 'running', rates), c('old', 'exited')));
    await sample('nas', reading(c('web', 'running', rates))); // within the minute: not kept
    await sample('pi', reading(c('web', 'running', { cpuPercent: 80 })));
    expect(core.metrics.map((m) => [m.key, m.value, m.deviceId, m.tags?.container])).toEqual([
      ['container.cpu', 1.5, 1, 'web'],
      ['container.mem', 50 << 20, 1, 'web'],
      ['container.net.rx', 1000, 1, 'web'],
      ['container.net.tx', 10, 1, 'web'],
      ['container.cpu', 80, 2, 'web'],
      ['container.mem', 50 << 20, 2, 'web'],
    ]);

    const web = { container: 'container:nas/web', range: '1h' };
    const d = await core.deviceSection('device', { id: 1, agentId: 'nas' }, web);
    expect(d).toMatchObject({
      container: { name: 'web', cpus: 4, networks: ['proxy'] },
      history: { range: '1h', cpu: [1.5], mem: [50 << 20], rx: [1000], tx: [10] },
    });
    expect(await core.page('all', web)).toEqual(d);
    // Another device's section doesn't answer for it; nor does anything for a bad target.
    expect(await core.deviceSection('device', { id: 2, agentId: 'pi' }, web)).toBeNull();
    expect(await core.page('all', { container: 'nonsense' })).toBeNull();
    expect(await core.page('all', { container: 'container:gone/web' })).toBeNull();
    // Removed since: its history is still there.
    expect(await core.page('all', { container: 'container:nas/old' })).toMatchObject({
      container: null,
      history: { range: '24h', x: [] },
    });
  });

  it('shows the result of an action when a reading came in while it ran', async () => {
    // Stopping can take ten seconds; the host reports the container as running meanwhile.
    let during = () => Promise.resolve();
    const { core, sample } = setup({
      agentAct: async () => {
        await during();
        return { id: 'web000000000', state: 'exited' };
      },
    });
    during = async () => void (await sample('nas', reading(c('web'))));
    await core.start();
    await sample('nas', reading(c('web')));
    expect(await core.action('stop', 'container:nas/web')).toMatchObject({ ok: true });
    const page = (await core.page('all')) as Page;
    expect(page.hosts[0]!.containers[0]).toMatchObject({ state: 'exited', status: 'Exited' });
    expect(core.published.map((e) => e.type)).toEqual(['container.stopped']);
  });

  it('shows the result of an action when a reading from before it comes in late', async () => {
    const { core, sample } = setup({
      agentAct: async () => ({ id: 'web000000000', state: 'exited' }),
    });
    await core.start();
    await sample('nas', reading(c('web')));
    expect(await core.action('stop', 'container:nas/web')).toMatchObject({ ok: true });
    const state = async () => ((await core.page('all')) as Page).hosts[0]!.containers[0]!.state;

    await sample('nas', reading(c('web')));
    expect(await state()).toBe('exited');
    expect(core.published.map((e) => e.type)).toEqual(['container.stopped']);

    // The next one began after the action: somebody started it again.
    await sample('nas', reading(c('web')));
    expect(await state()).toBe('running');
  });

  it('starts, stops and restarts through the agent, after the checks', async () => {
    const { core, sample } = setup({
      agentAct: (_agent, _col, action) => ({
        id: 'web000000000',
        state: action === 'stop' ? 'exited' : 'running',
      }),
    });
    await core.start();
    await sample('nas', reading(c('web')));
    await sample('pi', reading(c('pihole')));

    expect(await core.action('stop', 'container:nas/web')).toEqual({
      ok: true,
      message: 'Stopped web on nas.',
      data: { host: 'nas', name: 'web', state: 'exited' },
    });
    expect(core.agentActs).toEqual([
      { agentId: 'nas', collector: 'docker', action: 'stop', params: { id: 'web' } },
    ]);
    // The page shows it at once, and the event is sent once (the next reading agrees).
    const page = (await core.page('all')) as Page;
    expect(page.hosts[0]!.containers[0]).toMatchObject({ state: 'exited', status: 'Exited' });
    expect(page.hosts[0]!.containers[0]).not.toHaveProperty('cpuPercent');
    expect(page.hosts[0]!.containers[0]).not.toHaveProperty('memBytes');
    await sample('nas', reading(c('web', 'exited')));
    expect(core.published.map((e) => e.type)).toEqual(['container.stopped']);
    expect(core.published[0]!.payload).toMatchObject({ via: 'colony' });

    expect(await core.action('start', 'container:nas/web')).toMatchObject({ ok: true });
    expect(await core.action('restart', 'container:nas/web')).toMatchObject({
      ok: true,
      message: 'Restarted web on nas.',
    });
    expect(core.published.map((e) => e.type)).toEqual([
      'container.stopped',
      'container.started',
      'container.restarted',
    ]);

    // Refused before reaching an agent:
    expect(await core.action('restart', 'container:pi/pihole')).toEqual({
      ok: false,
      message: "pi doesn't allow actions (it was installed without --allow-actions).",
    });
    expect(await core.action('restart', 'container:nas/nope')).toEqual({
      ok: false,
      message: "nas hasn't reported a container nope.",
    });
    expect(await core.action('restart', 'container:gone/web')).toMatchObject({ ok: false });
    for (const bad of ['container:nas/../x', 'container:nas', 'device:1', 'container:nas/a b'])
      expect(await core.action('restart', bad)).toMatchObject({ ok: false });
    expect(core.agentActs).toHaveLength(3);
  });

  it('passes on what the agent says when it refuses', async () => {
    const { core, sample } = setup({
      agentAct: () => {
        throw new Error('this agent was installed read-only');
      },
    });
    await core.start();
    await sample('nas', reading(c('web')));
    expect(await core.action('stop', 'container:nas/web')).toEqual({
      ok: false,
      message: 'nas: this agent was installed read-only',
    });
    expect(core.published).toEqual([]);
    expect(((await core.page('all')) as Page).hosts[0]!.containers[0]!.state).toBe('running');
  });

  it('forgets hosts whose agent is gone', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', reading(c('web')));
    await sample('ghost', reading(c('x')));
    expect([...core.kv.keys()].sort()).toEqual(['host:ghost', 'host:nas']);
    await core.runSchedules('prune');
    expect([...core.kv.keys()]).toEqual(['host:nas']);
  });
});

describe('docker model', () => {
  it('drops malformed readings and fields', () => {
    expect(parseReading(null)).toBeNull();
    expect(parseReading({ available: true })).toBeNull();
    const r = parseReading({
      available: true,
      containers: [
        { id: 'a', name: 'ok', state: 'running', cpuPercent: 'lots', ports: [{ private: 80 }] },
        { id: 'b' },
        'junk',
      ],
    });
    expect(r?.containers).toEqual([
      {
        id: 'a',
        name: 'ok',
        image: '',
        state: 'running',
        status: '',
        created: 0,
        ports: [{ private: 80, type: 'tcp' }],
      },
    ]);
  });

  it('keeps container disk sizes, also for stopped containers', () => {
    const r = parseReading({
      available: true,
      containers: [
        { id: 'a', name: 'db', state: 'exited', diskBytes: 1073741824, imageBytes: 419430400 },
        { id: 'b', name: 'web', state: 'running', diskBytes: 'big' },
      ],
    });
    expect(r?.containers.map((c) => [c.name, c.diskBytes, c.imageBytes])).toEqual([
      ['db', 1073741824, 419430400],
      ['web', undefined, undefined],
    ]);
  });

  it('parses action targets strictly', () => {
    expect(parseTarget('container:abc_1/web-1.x')).toEqual({ agentId: 'abc_1', name: 'web-1.x' });
    for (const t of [null, '', 'container:abc', 'container:/web', 'container:a/b/c', 'x:a/b'])
      expect(parseTarget(t)).toBeNull();
  });

  it('sees no changes without a previous reading or while Docker is away', () => {
    const r = reading(c('web'));
    expect(changes(null, r)).toEqual([]);
    expect(changes({ available: false, containers: [] }, r)).toEqual([]);
    expect(changes(r, { available: false, containers: [] })).toEqual([]);
  });
});

describe('needs attention', () => {
  const items = async (...containers: Container[]) => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', reading(...containers));
    return (await core.attention()).map((i) => [i.title, i.severity]);
  };

  it('lists containers in trouble', async () => {
    expect(
      await items(
        c('ok'),
        c('loop', 'restarting', { status: 'Restarting (1) 5 seconds ago' }),
        c('sick', 'running', { health: 'unhealthy' }),
        c('crashed', 'exited', { status: 'Exited (1) 2 hours ago', restartPolicy: 'always' }),
        c('halted', 'exited', {
          status: 'Exited (0) 2 hours ago',
          restartPolicy: 'unless-stopped',
        }),
        c('failed-job', 'exited', { status: 'Exited (2) 2 hours ago', restartPolicy: 'no' }),
        // A job that is done, one that someone stopped, and one never started.
        c('job', 'exited', { status: 'Exited (0) 2 hours ago', restartPolicy: 'no' }),
        c('killed', 'exited', { status: 'Exited (137) 2 hours ago' }),
        c('new', 'created', { status: 'Created', restartPolicy: 'always' }),
      ),
    ).toEqual([
      ['loop on nas keeps restarting', 'critical'],
      ['sick on nas is unhealthy', 'warning'],
      ['crashed on nas stopped with an error', 'critical'],
      ['halted on nas is stopped', 'warning'],
      ['failed-job on nas stopped with an error', 'warning'],
    ]);
  });

  it("says when Docker doesn't answer, and nothing about old readings", async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('nas', reading(c('sick', 'running', { health: 'unhealthy' })));
    await sample('nas', null, 'Cannot connect to the Docker daemon');
    expect(await core.attention()).toMatchObject([
      { title: "Docker on nas doesn't answer", href: '/devices/1' },
    ]);
    vi.useFakeTimers({ now: Date.now() + 5 * 60_000 });
    expect(await core.attention()).toEqual([]);
    vi.useRealTimers();
  });
});
