import { describe, expect, it } from 'vitest';
import type { Manifest } from '@colony/sdk';
import { AgentService, type AgentSocket } from './service.js';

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
function connected(hello: Record<string, unknown>) {
  const row: Record<string, unknown> = { id: 'ag_0000000000000001', revokedAt: null, update: null };
  const activity: Record<string, unknown>[] = [];
  const chain = (rows: () => unknown[]) => {
    const q = {
      from: () => q,
      where: () => q,
      returning: () => Promise.resolve(rows()),
      then: (ok: (v: unknown[]) => unknown) => Promise.resolve(rows()).then(ok),
    };
    return q;
  };
  const db = {
    update: () => ({ set: (v: object) => (Object.assign(row, v), chain(() => [row])) }),
    select: () => chain(() => []),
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
    enabledManifests: () => [],
    builds: () => ({
      version: '2.0.0',
      dir: '/nowhere',
      files: [
        { os: 'linux', arch: 'amd64', file: 'a', size: 1, sha256: 'ab'.repeat(32), signature: 's' },
      ],
    }),
    autoUpdate: async () => true,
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
    svc.stop();
    return { sent, row, activity };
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
