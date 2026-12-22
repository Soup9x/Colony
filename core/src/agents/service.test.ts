import { describe, expect, it } from 'vitest';
import type { Manifest } from '@colony/sdk';
import { AgentService, type AgentSocket, type AgentView } from './service.js';

/** Only what requiredCollectors touches; the rest is covered by routes/agents.test.ts. */
function service(manifests: Partial<Manifest>[]) {
  const deps = {
    bus: { subscribe: () => () => {} },
    enabledManifests: () => manifests as Manifest[],
  } as unknown as ConstructorParameters<typeof AgentService>[0];
  return new AgentService(deps);
}

describe('AgentService.requiredCollectors', () => {
  it('lists what enabled modules ask agents for, without heartbeat', () => {
    expect(service([]).requiredCollectors()).toEqual([]);
    expect(
      service([
        { requires: { collectors: { docker: '>=1' } } },
        { requires: { collectors: { docker: '^1', heartbeat: '>=1' } } },
        { requires: { core: '>=1.0.0' } },
      ]).requiredCollectors(),
    ).toEqual(['docker']);
  });
});

/**
 * A connected agent without a database: one agent row that updates merge into, and a socket
 * that keeps what the core sends. Enrollment and the rest run against a real database in
 * routes/agents.test.ts.
 */
function connected(
  hello: Record<string, unknown>,
  opts: {
    manifests?: Partial<Manifest>[];
    then?: Record<string, unknown>[];
    row?: Record<string, unknown>;
    during?: (svc: AgentService) => Promise<unknown>;
  } = {},
) {
  const row: Record<string, unknown> = {
    id: 'ag_0000000000000001',
    name: 'nas-1',
    revokedAt: null,
    update: null,
    info: {},
    createdAt: new Date('2026-05-01T00:00:00Z'),
    ...opts.row,
  };
  const activity: Record<string, unknown>[] = [];
  const chain = (rows: () => unknown[]) => {
    const q = {
      from: () => q,
      leftJoin: () => q,
      where: () => q,
      returning: () => Promise.resolve(rows()),
      then: (ok: (v: unknown[]) => unknown) => Promise.resolve(rows()).then(ok),
    };
    return q;
  };
  const db = {
    update: () => ({ set: (v: object) => (Object.assign(row, v), chain(() => [row])) }),
    // An agent's own row, or (joined, by list and get) the row with its device.
    select: (cols?: object) =>
      chain(() => (!cols ? [row] : 'a' in cols ? [{ a: row, deviceId: 7, deviceName: null }] : [])),
    insert: () => ({ values: (v: Record<string, unknown>) => (activity.push(v), chain(() => [])) }),
  };
  const sent: Record<string, unknown>[] = [];
  let onMessage: (data: unknown) => void = () => {};
  const socket = {
    readyState: 1,
    send: (data: string) => void sent.push(JSON.parse(data) as Record<string, unknown>),
    close: () => {},
    on: (event: string, fn: (data: unknown) => void) => {
      if (event === 'message') onMessage = fn;
    },
  } as unknown as AgentSocket;
  const svc = new AgentService({
    db,
    bus: { subscribe: () => () => {}, publish: () => {} },
    status: { set: async () => {}, clear: async () => {} },
    enabledManifests: () => (opts.manifests ?? []) as Manifest[],
    builds: () => ({
      version: '2.0.0',
      dir: '/nowhere',
      files: [
        { os: 'linux', arch: 'amd64', file: 'a', size: 1, sha256: 'ab'.repeat(32), signature: 's' },
      ],
    }),
    autoUpdate: async () => true,
    timezone: () => 'UTC',
    log: { info: () => {}, warn: () => {} },
    now: () => Date.parse('2026-06-01T00:00:00Z'),
  } as unknown as ConstructorParameters<typeof AgentService>[0]);
  svc.attach(row as never, socket, null);
  onMessage(
    JSON.stringify({
      type: 'hello',
      protocol: 1,
      version: '1.0.0',
      os: 'linux',
      arch: 'amd64',
      hostname: 'nas-1',
      canUpdate: true,
      collectors: [],
      ...hello,
    }),
  );
  const settled = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    for (const m of opts.then ?? []) onMessage(JSON.stringify(m));
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    await opts.during?.(svc);
    // What the API would say about this agent while it is connected.
    const view = (
      svc as unknown as { view(r: unknown, d: number | null, n?: string | null): AgentView }
    ).view(row, 7, 'Basement NAS');
    svc.stop();
    return { sent, row, activity, view };
  };
  return settled();
}

describe('AgentService self-update offers', () => {
  it('offers the newer build when an agent connects', async () => {
    const { sent } = await connected({});
    expect(sent.map((m) => m.type)).toEqual(['config', 'update.offer']);
    expect(sent[1]).toMatchObject({ version: '2.0.0', url: '/agent/download/linux/amd64' });
  });

  it("doesn't offer a version again that the agent just rolled back", async () => {
    const { sent, row, activity } = await connected({
      failedUpdate: { version: '2.0.0', error: 'rolled back to 1.0.0: it kept failing to start' },
    });
    expect(sent.map((m) => m.type)).toEqual(['config']);
    expect(row.update).toEqual({
      version: '2.0.0',
      state: 'failed',
      at: '2026-06-01T00:00:00.000Z',
      error: 'rolled back to 1.0.0: it kept failing to start',
    });
    expect(activity).toContainEqual(
      expect.objectContaining({ action: 'agent.update', result: 'error' }),
    );
  });

  it('offers a different version after a rollback', async () => {
    const { sent } = await connected({ failedUpdate: { version: '1.5.0' } });
    expect(sent.map((m) => m.type)).toEqual(['config', 'update.offer']);
  });
});

describe('agents that can only be reinstalled', () => {
  it("doesn't offer a build to an unnumbered build from a clone", async () => {
    const { sent, view } = await connected({ version: '0.0.0-dev' });
    expect(sent.some((m) => m.type === 'update.offer')).toBe(false);
    expect(view).toMatchObject({ updateAvailable: null, updateBlocked: 'reinstall' });
  });

  it("doesn't offer a build again that the agent refused", async () => {
    const { sent, view } = await connected(
      {},
      {
        then: [
          { type: 'update.status', state: 'rejected', version: '2.0.0', error: 'no key' },
          { type: 'sample', collector: 'heartbeat', at: '2026-06-01T00:00:00Z', data: {} },
        ],
      },
    );
    expect(sent.filter((m) => m.type === 'update.offer')).toHaveLength(1);
    expect(view).toMatchObject({ updateAvailable: null, updateBlocked: 'reinstall' });
  });
});

describe('what an agent reads', () => {
  const disks = { name: 'Disks', requires: { collectors: { disks: '>=1' } } };
  const docker = { name: 'Docker', requires: { collectors: { docker: '>=2' } } };
  const state = (v: AgentView) => Object.fromEntries(v.reads.map((r) => [r.name, r.state]));

  it('says what is on, unused, off on the host, too old or not there', async () => {
    const { view } = await connected(
      {
        collectors: [
          { name: 'heartbeat', version: 1 },
          { name: 'system', version: 1 },
          { name: 'docker', version: 1 },
          { name: 'ups', version: 1 },
        ],
        optIn: [
          { name: 'speedtest', on: false },
          { name: 'ups', on: true },
          { name: 'disks', on: false },
        ],
      },
      { manifests: [disks, docker, { name: 'Tapes', requires: { collectors: { tape: '>=1' } } }] },
    );
    expect(state(view)).toEqual({
      disks: 'off',
      docker: 'outdated',
      speedtest: 'off',
      system: 'idle',
      tape: 'missing',
      ups: 'idle',
    });
    const read = view.reads.find((r) => r.name === 'disks')!;
    expect(read).toMatchObject({ optIn: true, modules: ['Disks'] });
    expect(read.unsure).toBeUndefined();
    // The host has one name: its device's.
    expect(view.name).toBe('Basement NAS');
  });

  it("an opt-in collector the agent doesn't list isn't there (the Docker agent's disks)", async () => {
    const { view } = await connected(
      { container: true, optIn: [{ name: 'ups', on: false }] },
      { manifests: [disks] },
    );
    expect(state(view)).toEqual({ disks: 'missing', ups: 'off' });
  });

  it("can't be sure about an older agent that doesn't say what it could turn on", async () => {
    const { view } = await connected({}, { manifests: [disks] });
    expect(view.reads).toEqual([
      expect.objectContaining({ name: 'disks', state: 'off', unsure: true, modules: ['Disks'] }),
    ]);
  });

  it('keeps the last sample of each collector, and its error', async () => {
    const { view } = await connected(
      { collectors: [{ name: 'disks', version: 1 }], optIn: [{ name: 'disks', on: true }] },
      {
        manifests: [disks],
        then: [
          {
            type: 'sample',
            collector: 'disks',
            at: '2026-06-01T00:00:00Z',
            error: "smartctl isn't installed",
          },
        ],
      },
    );
    expect(view.reads).toEqual([
      expect.objectContaining({
        name: 'disks',
        state: 'on',
        lastAt: '2026-06-01T00:00:00.000Z',
        error: "smartctl isn't installed",
      }),
    ]);
  });
});

describe('the speed test schedule', () => {
  const speedtest = { name: 'Speed test', requires: { collectors: { speedtest: '>=1' } } };
  const hello = {
    version: '2.0.0',
    collectors: [
      { name: 'heartbeat', version: 1 },
      { name: 'speedtest', version: 1 },
    ],
  };
  const every3h = { enabled: true, mode: 'interval' as const, everyHours: 3, times: [] };
  const actor = { actorType: 'user' as const, actorId: 'u1', ip: null };
  const asked = (sent: Record<string, unknown>[]) =>
    sent
      .filter((m) => m.type === 'config')
      .map((m) => 'speedtest' in (m.collectors as Record<string, unknown>));

  it('asks for a run when one is due, and stops asking once it is in', async () => {
    const { sent, row, view } = await connected(hello, {
      manifests: [speedtest],
      then: [{ type: 'sample', collector: 'speedtest', at: '2026-06-01T00:00:00Z', data: {} }],
    });
    expect(asked(sent)).toEqual([true, false]);
    expect(row.speedtestAt).toEqual(new Date('2026-06-01T00:00:00Z'));
    expect(view.speedtest).toEqual({
      ...every3h,
      nextAt: '2026-06-01T03:00:00.000Z',
      running: false,
      timezone: 'UTC',
    });
  });

  it("doesn't start an extra run on a reconnect", async () => {
    const { sent } = await connected(hello, {
      manifests: [speedtest],
      row: { speedtestAt: new Date('2026-05-31T23:00:00Z') },
    });
    expect(asked(sent)).toEqual([false]);
  });

  it('stops a run when it is paused, and runs again when it is resumed', async () => {
    const { sent, view } = await connected(hello, {
      manifests: [speedtest],
      during: async (svc) => {
        await svc.setSpeedtest('ag_0000000000000001', { ...every3h, enabled: false }, actor);
        await svc.setSpeedtest('ag_0000000000000001', every3h, actor);
      },
    });
    expect(asked(sent)).toEqual([true, false, true]);
    expect(view.speedtest).toMatchObject({ enabled: true, running: true });
  });

  it("can't turn it on where the host has it off", async () => {
    let error: unknown;
    const { sent, view } = await connected(
      { version: '2.0.0', optIn: [{ name: 'speedtest', on: false }] },
      {
        manifests: [speedtest],
        during: (svc) =>
          svc.setSpeedtest('ag_0000000000000001', every3h, actor).catch((e) => (error = e)),
      },
    );
    expect(error).toMatchObject({ code: 'invalid' });
    expect(asked(sent)).toEqual([false]);
    expect(view.speedtest).toBeNull();
  });
});

describe('collectors the host leaves to Colony', () => {
  const disks = { name: 'Disks', requires: { collectors: { disks: '>=1' } } };
  const ups = { name: 'UPS', requires: { collectors: { ups: '>=1' } } };
  const speedtest = { name: 'Speed test', requires: { collectors: { speedtest: '>=1' } } };
  const manifests = [disks, ups, speedtest];
  const every3h = { enabled: true, mode: 'interval' as const, everyHours: 3, times: [] };
  const actor = { actorType: 'user' as const, actorId: 'u1', ip: null };
  const auto = ['speedtest', 'ups', 'disks'].map((name) => ({ name, on: false, version: 1 }));
  const asked = (sent: Record<string, unknown>[]) =>
    sent.filter((m) => m.type === 'config').map((m) => Object.keys(m.collectors as object));

  it('reads disks with its module; the speed test and UPS stay off', async () => {
    const { sent, view } = await connected({ version: '2.0.0', optIn: auto }, { manifests });
    expect(asked(sent)).toEqual([['disks']]);
    expect(view.speedtest).toMatchObject({ enabled: false, nextAt: null });
    expect(view.reads.map((r) => [r.name, r.state])).toEqual([
      ['disks', 'on'],
      ['speedtest', 'on'],
      ['ups', 'idle'],
    ]);
    // Modules don't hear of a speed test nobody turned on.
    expect(view.collectors.map((c) => c.name)).toEqual(['disks']);
  });

  it('reads no disks without the module', async () => {
    const { sent } = await connected({ version: '2.0.0', optIn: auto }, {});
    expect(asked(sent)).toEqual([[]]);
  });

  it('runs the speed test once it is turned on in Colony', async () => {
    const { sent, view } = await connected(
      { version: '2.0.0', optIn: auto },
      {
        manifests: [speedtest],
        during: (svc) => svc.setSpeedtest('ag_0000000000000001', every3h, actor),
      },
    );
    expect(asked(sent)).toEqual([[], ['speedtest']]);
    expect(view.speedtest).toMatchObject({ enabled: true, running: true });
    expect(view.collectors.map((c) => c.name)).toContain('speedtest');
  });

  it("can't turn on what the host refuses", async () => {
    let error: unknown;
    const { sent, view } = await connected(
      { version: '2.0.0', optIn: auto.map(({ name }) => ({ name, on: false, locked: true })) },
      {
        manifests,
        during: (svc) =>
          svc.setSpeedtest('ag_0000000000000001', every3h, actor).catch((e) => (error = e)),
      },
    );
    expect(error).toMatchObject({ code: 'invalid' });
    expect(asked(sent)).toEqual([[]]);
    expect(view.reads.every((r) => r.state === 'off' && r.locked && !r.tooOld)).toBe(true);
  });

  it('says when a newer agent would leave it to Colony', async () => {
    const { view } = await connected(
      { version: '2.0.0', optIn: auto.map(({ name }) => ({ name, on: false })) },
      { manifests },
    );
    expect(view.reads.map((r) => [r.name, Boolean(r.tooOld)])).toEqual([
      ['disks', true],
      ['speedtest', true],
      ['ups', false],
    ]);
  });
});

describe('what a module chooses for an agent to read (a UPS)', () => {
  const ups = { id: 'ups', name: 'UPS', requires: { collectors: { ups: '>=1' } } };
  const id = 'ag_0000000000000001';
  const rack = [{ id: 'rack', source: 'nut' as const, address: 'nas:3493' }];
  const auto = [{ name: 'ups', on: false, version: 2 }];
  const configs = (sent: Record<string, unknown>[]) =>
    sent
      .filter((m) => m.type === 'config')
      .map((m) => (m.collectors as Record<string, unknown>).ups ?? null);
  const run = (hello: Record<string, unknown>, targets: Record<string, typeof rack>[]) =>
    connected(
      { version: '2.0.0', ...hello },
      {
        manifests: [ups],
        during: async (svc) => {
          for (const t of targets) svc.setTargets('ups', 'ups', t);
        },
      },
    );

  it('asks only the chosen agent, when its list changes, and stops when it is empty', async () => {
    const { sent, view } = await run({ optIn: auto }, [
      { ag_other: rack },
      { [id]: rack },
      { [id]: rack, ag_other: rack },
      {},
    ]);
    expect(configs(sent)).toEqual([null, { intervalSec: 30, targets: rack }, null]);
    expect(view.targets).toEqual({ ups: 'ready' });
    // Nobody chose it now: nothing is waiting on this host.
    expect(view.reads).toEqual([
      expect.objectContaining({ name: 'ups', state: 'idle', unassigned: true }),
    ]);
    expect(view.collectors).toEqual([]);
  });

  it('shows it as read while something is chosen', async () => {
    const { view } = await run({ optIn: auto }, [{ [id]: rack }]);
    expect(view.reads[0]).toMatchObject({ name: 'ups', state: 'on' });
    expect(view.collectors.map((c) => c.name)).toEqual(['ups']);
  });

  it('never asks a host that refuses it', async () => {
    const { sent, view } = await run({ optIn: [{ name: 'ups', on: false, locked: true }] }, [
      { [id]: rack },
    ]);
    expect(configs(sent).every((c) => c === null)).toBe(true);
    expect(view.targets).toEqual({ ups: 'refused' });
  });

  it('keeps reading what a host turned on itself, also with an older agent', async () => {
    const { sent, view } = await run(
      { collectors: [{ name: 'ups', version: 1 }], optIn: [{ name: 'ups', on: true }] },
      [{ [id]: rack }],
    );
    // Version 1 can't be told what to read.
    expect(configs(sent)).toEqual([{ intervalSec: 30 }, { intervalSec: 30 }]);
    expect(view.targets).toEqual({ ups: 'outdated' });
    expect(view.reads[0]).toMatchObject({ name: 'ups', state: 'on' });
  });
});
