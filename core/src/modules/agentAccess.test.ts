import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentView } from '../agents/service.js';
import { TEST_DB_URL } from '../test/db.js';
import { createManagerHarness } from '../test/modules.js';
import { makePackage, testManifest } from '../test/packages.js';
import { readPackage } from './package.js';

/**
 * Modules and agents: readings only for granted collectors, sdk.agents.list, and
 * ctx.agents.act only while a confirmed action runs (ARCHITECTURE §8.3).
 */

const SYS = { actorType: 'system' as const };
const ADMIN = { type: 'user' as const, id: 'u1', role: 'admin' as const };

const BACKEND = `
const seen = [];
let leaked = null;
export default {
  onEnable(sdk) { sdk.events.subscribe('agent.*', (e) => void seen.push(e.payload.collector)); },
  pages: {
    target: async ({ sdk }) => {
      const out = [];
      for (const address of ['nas:3493', 'nas/x']) {
        try { await sdk.agents.setTargets('ups', { a1: [{ id: 'u', source: 'nut', address }] }); out.push('ok'); }
        catch (e) { out.push(e.code); }
      }
      return out;
    },
    all: async ({ sdk, params }) => {
      let agents;
      try { agents = await sdk.agents.list(); } catch (e) { agents = e.code; }
      return { seen, agents, params };
    },
  },
  actions: {
    act: async (target, p, ctx) => {
      leaked = ctx.agents;
      try {
        return { ok: true, data: await ctx.agents.act(p.agent, p.collector, p.action, { id: 'web' }) };
      } catch (e) { return { ok: false, message: e.code + ': ' + e.message }; }
    },
    later: async () => {
      try { await leaked.act('a1', 'docker', 'restart', { id: 'web' }); return { ok: true }; }
      catch (e) { return { ok: false, message: e.code + ': ' + e.message }; }
    },
  },
};`;

const agent = (over: Partial<AgentView>): AgentView =>
  ({
    id: 'a1',
    name: 'nas',
    hostname: 'nas',
    os: 'linux',
    online: true,
    lastSeenAt: '2026-12-18T10:00:00.000Z',
    allowActions: true,
    deviceId: 7,
    revokedAt: null,
    targets: { ups: 'ready' },
    collectors: [
      { name: 'heartbeat', version: 1 },
      { name: 'docker', version: 1, actions: ['start', 'stop', 'restart'] },
    ],
    ...over,
  }) as AgentView;

const until = async (fn: () => Promise<boolean>) => {
  for (let i = 0; i < 100; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
};

describe.runIf(TEST_DB_URL)('modules and agents (integration)', () => {
  let h: Awaited<ReturnType<typeof createManagerHarness>>;
  const acts: unknown[][] = [];
  const chosen: unknown[][] = [];

  beforeAll(async () => {
    h = await createManagerHarness();
    h.manager.agentAccess = {
      list: async () => [
        agent({}),
        agent({ id: 'a2', name: 'pi', allowActions: false }),
        agent({ id: 'a3', name: 'old', online: false }),
        agent({ id: 'a4', name: 'gone', revokedAt: '2026-12-01T00:00:00.000Z' }),
        agent({ id: 'a5', name: 'win', collectors: [{ name: 'heartbeat', version: 1 }] }),
      ],
      setTargets: (...args) => void chosen.push(args),
      act: async (...args) => {
        acts.push(args);
        return args[2] === 'stop'
          ? { ok: false, error: 'this agent was installed read-only' }
          : { ok: true, data: { state: 'running' } };
      },
    };
    const install = (id: string, permissions: object) =>
      h.manager.install(
        readPackage(
          makePackage(
            testManifest({
              id,
              permissions,
              pages: [
                { id: 'p', title: 'P', element: `colony-${id}-p`, data: { provider: 'all' } },
                { id: 't', title: 'T', element: `colony-${id}-t`, data: { provider: 'target' } },
              ],
              actions: [
                { id: 'act', name: 'Act', target: 'none' },
                { id: 'later', name: 'Later', target: 'none' },
              ],
            }),
            { 'backend.js': BACKEND, 'frontend.js': 'export {};' },
          ),
        ),
        { source: 'upload', approve: true, actor: SYS },
      );
    await install('dock', { actions: true, agentCollectors: ['docker'] });
    await install('nosy', { actions: true });
    await install('power', { actions: true, agentCollectors: ['ups'] });
  }, 30_000);
  afterAll(async () => h?.close());

  const page = (id: string) =>
    h.contributions.pageData(`${id}.p`, { role: 'viewer' }) as Promise<{
      seen: string[];
      agents: unknown;
    }>;
  const run = (module: string, action: string, params: Record<string, unknown> = {}) =>
    h.actions.run(ADMIN, `${module}.${action}`, { params });

  it('delivers agent readings only for granted collectors', async () => {
    for (const collector of ['heartbeat', 'docker', 'smart', 'docker'])
      h.bus.publish({
        type: 'agent.sample',
        source: 'core',
        subject: 'agent:a1',
        payload: { agentId: 'a1', collector, at: new Date().toISOString(), data: {} },
      });
    await until(async () => (await page('dock')).seen.length === 2);
    await new Promise((r) => setTimeout(r, 200));
    expect((await page('dock')).seen).toEqual(['docker', 'docker']);
    expect((await page('nosy')).seen).toEqual([]);
  });

  it('lists agents for modules that may read a collector', async () => {
    const { agents } = await page('dock');
    expect(agents).toEqual([
      {
        id: 'a1',
        name: 'nas',
        hostname: 'nas',
        os: 'linux',
        online: true,
        lastSeenAt: '2026-12-18T10:00:00.000Z',
        allowActions: true,
        deviceId: 7,
        collectors: ['docker'],
        targets: {},
      },
      expect.objectContaining({ id: 'a2', allowActions: false }),
      expect.objectContaining({ id: 'a3', online: false }),
      expect.objectContaining({ id: 'a5', collectors: [] }),
    ]);
    expect((await page('nosy')).agents).toBe('ERR_PERMISSION');
  });

  it('lets a module choose what a collector it may read reads, once checked', async () => {
    const t = (id: string) => h.contributions.pageData(`${id}.t`, { role: 'admin' });
    expect(await t('power')).toEqual(['ok', 'ERR_INVALID']);
    expect(await t('dock')).toEqual(['ERR_PERMISSION', 'ERR_PERMISSION']);
    expect(chosen).toEqual([
      ['power', 'ups', { a1: [{ id: 'u', source: 'nut', address: 'nas:3493' }] }],
    ]);
    expect((await page('power')).agents).toContainEqual(
      expect.objectContaining({ id: 'a1', targets: { ups: 'ready' } }),
    );
  });

  it('acts on agents only within a running action, with every check', async () => {
    const ok = await run('dock', 'act', { agent: 'a1', collector: 'docker', action: 'restart' });
    expect(ok).toMatchObject({ status: 'ok', data: { state: 'running' } });
    expect(acts).toEqual([['a1', 'docker', 'restart', { id: 'web' }]]);

    const refused = async (params: Record<string, unknown>, module = 'dock') =>
      (await run(module, 'act', params)).message;
    expect(await refused({ agent: 'a1', collector: 'docker', action: 'stop' })).toBe(
      'ERR_AGENT: this agent was installed read-only',
    );
    expect(await refused({ agent: 'a2', collector: 'docker', action: 'restart' })).toMatch(
      /^ERR_PERMISSION: pi doesn't allow actions/,
    );
    expect(await refused({ agent: 'a3', collector: 'docker', action: 'restart' })).toMatch(
      /^ERR_UNAVAILABLE: old is offline/,
    );
    expect(await refused({ agent: 'a4', collector: 'docker', action: 'restart' })).toMatch(
      /^ERR_NOT_FOUND/,
    );
    expect(await refused({ agent: 'a5', collector: 'docker', action: 'restart' })).toMatch(
      /^ERR_UNAVAILABLE: win has no docker action "restart"/,
    );
    expect(await refused({ agent: 'a1', collector: 'docker', action: 'exec' })).toMatch(
      /^ERR_UNAVAILABLE: nas has no docker action "exec"/,
    );
    expect(await refused({ agent: 'a1', collector: 'heartbeat', action: 'restart' })).toMatch(
      /^ERR_PERMISSION: .*collector "heartbeat"/,
    );
    expect(await refused({ agent: 'a1', collector: 'docker', action: 'restart' }, 'nosy')).toMatch(
      /^ERR_PERMISSION: .*collector "docker"/,
    );

    // The grant of a finished run is gone.
    expect((await run('dock', 'later')).message).toMatch(
      /^ERR_PERMISSION: .*outside a running action/,
    );
    // Only the first call and the agent's own refusal reached the agent.
    expect(acts.map((a) => a[2])).toEqual(['restart', 'stop']);
  });

  it('gives pages their data and hides admin pages from viewers', async () => {
    expect(await page('dock')).toMatchObject({ seen: ['docker', 'docker'] });
    // What the element asks for with context.load reaches the provider.
    expect(await page('dock')).toMatchObject({ params: {} });
    expect(
      await h.contributions.pageData('dock.p', { role: 'viewer' }, { range: '7d' }),
    ).toMatchObject({ params: { range: '7d' } });
    await expect(h.contributions.pageData('dock.nope', { role: 'admin' })).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});
