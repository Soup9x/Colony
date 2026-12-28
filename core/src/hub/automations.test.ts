import { randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AttentionEntry, AttentionList, Manifest } from '@colony/sdk';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { automationRuns, users } from '../db/schema/index.js';
import type { Screen } from '../live/screens.js';
import type { ModuleManager } from '../modules/manager.js';
import { Scheduler } from '../scheduler/scheduler.js';
import { SecretBox } from '../secrets/secretBox.js';
import { createTestDatabase, TEST_DB_URL } from '../test/db.js';
import { testManifest } from '../test/packages.js';
import { ActionService } from './actions.js';
import {
  AutomationInput,
  AutomationService,
  fill,
  type Step,
  type Trigger,
} from './automations.js';
import { BoardService } from './boards.js';
import type { Message } from './channels.js';
import { DeviceService } from './devices.js';
import { EventBus } from './events.js';
import { NotifyService } from './notify.js';
import { StatusService } from './status.js';

const MIN = 60_000;
const system = { actorType: 'system' as const };

it('fills in what is known and leaves the rest', () => {
  expect(fill('{what}: {name} {nope} {', { what: 'Down', name: 'web' })).toBe('Down: web {nope} {');
  expect(fill('{constructor}', {})).toBe('{constructor}');
});

describe.runIf(TEST_DB_URL)('automations (integration)', () => {
  let close: () => Promise<void>;
  let db: ReturnType<typeof createDb>['db'];
  let bus: EventBus;
  let status: StatusService;
  let notify: NotifyService;
  let scheduler: Scheduler;
  let auto: AutomationService;
  let boards: BoardService;
  let nas = 0;
  let board = 0;
  let now = Date.now();

  const sent: Message[] = [];
  const calls: { id: string; params: unknown; actor: { type: string } }[] = [];
  let answer: () => unknown = () => ({ ok: true, message: 'Survival is restarting.' });
  let list: AttentionList;
  let moduleState: boolean | null = true;
  let screens: Screen[] = [];
  const told: unknown[] = [];

  const game: Manifest = {
    ...testManifest({ id: 'game', permissions: { actions: true } }),
    events: [
      {
        type: 'round.ended',
        description: 'A round ended',
        schema: { type: 'object', properties: { name: { type: 'string', title: 'Map' } } },
      },
    ],
    actions: [
      {
        id: 'restart',
        name: 'Restart',
        target: 'none',
        confirm: true,
        hidden: true,
        automations: true,
        paramsSchema: {
          type: 'object',
          required: ['server'],
          properties: { server: { type: 'string' } },
        },
      },
      { id: 'secret', name: 'Used by a widget', target: 'none', hidden: true },
      { id: 'mine', name: 'My own', target: 'none', access: 'user', automations: true },
    ],
  };
  const modules = {
    list: () => [
      { id: 'game', name: 'Game', state: 'enabled', manifest: game, run: { state: 'running' } },
    ],
    context: () => ({ permissions: { actions: true } }),
    grantAgentActions: () => ({ runId: 'r', revoke() {} }),
    supervisor: {
      worker: () => ({
        call: async (_m: string, p: (typeof calls)[number]) => {
          calls.push(p);
          return answer();
        },
      }),
    },
  } as unknown as ModuleManager;

  const item = (key: string, over: Partial<AttentionEntry> = {}): AttentionEntry => ({
    key,
    title: 'Survival failed',
    severity: 'critical',
    source: 'Game',
    ...over,
  });
  const make = (trigger: Trigger, steps: Partial<Step>[] = [{ kind: 'notify' }], over = {}) =>
    auto.create(AutomationInput.parse({ name: 'Rule', trigger, steps, ...over }), system);
  const problem = (over = {}): Trigger => ({
    kind: 'problem',
    source: '',
    contains: '',
    when: 'starts',
    forMin: 0,
    ...over,
  });
  const event = (match = {}): Trigger => ({ kind: 'event', type: 'round.ended', match });
  /** Look once, and let what that sets off finish. */
  const look = async (...items: AttentionEntry[]) => {
    list = { ...list, items };
    await auto.evaluate();
    await done();
  };
  const done = async () => {
    await new Promise((r) => setTimeout(r, 20));
    await auto.settled();
    await notify.flush();
  };
  const titles = () => sent.splice(0).map((m) => m.title);
  const service = () =>
    new AutomationService({
      db,
      bus,
      status,
      notify,
      boards,
      scheduler,
      actions: new ActionService(db, modules, {} as DeviceService, bus),
      attention: { list: async () => list },
      live: () => ({
        screens: () => screens,
        tellScreen: (_s, c) => told.push(c) > 0,
      }),
      nameOf: async (s) => (s === `device:${nas}` ? 'nas' : null),
      moduleRunning: () => moduleState,
      log: { warn: (o) => console.error(o) },
      now: () => now,
    });

  beforeAll(async () => {
    const t = await createTestDatabase();
    const dataDir = await mkdtemp(join(tmpdir(), 'colony-auto-'));
    await runMigrations({ databaseUrl: t.url, dataDir, coreVersion: '1.0.0', log: { info() {} } });
    const c = createDb(t.url);
    db = c.db;
    close = async () => {
      await c.pool.end();
      await t.drop();
    };
    bus = new EventBus(() => [game]);
    status = new StatusService(db, bus);
    scheduler = new Scheduler(() => 'America/New_York');
    const send = async (_u: unknown, m: Message) => void sent.push(m);
    notify = new NotifyService(db, {
      secretBox: new SecretBox(randomBytes(32)),
      senders: {
        discord: send,
        teams: send,
        slack: send,
        ntfy: async () => {},
        email: async () => {},
      },
      now: () => now,
    });
    await notify.createChannel(
      {
        name: 'Chat',
        type: 'discord',
        config: {},
        secrets: { url: 'https://discord.com/api/webhooks/123/abc-DEF_1' },
        minSeverity: 'info',
        enabled: true,
        alerts: true,
        userId: null,
      },
      system,
    );
    nas = (await new DeviceService(db, bus, () => []).create({ name: 'nas' }, system)).id;
    boards = new BoardService(
      db,
      bus,
      () => [],
      async () => true,
    );
    board = (await boards.create({ name: 'F1' }, system)).id;
  }, 60_000);
  beforeEach(async () => {
    auto?.stop();
    for (const a of (await auto?.list()) ?? []) await auto.delete(a.id, system);
    auto = service();
    await auto.start();
    now += 60 * 60 * MIN;
    list = { items: [], more: 0, unchecked: [], watching: 1 };
    moduleState = true;
    screens = [];
    answer = () => ({ ok: true, message: 'Survival is restarting.' });
    for (const l of [sent, calls, told]) l.length = 0;
  });
  afterAll(async () => {
    auto?.stop();
    notify?.stop();
    await close?.();
  });

  it('restarts what failed without asking, then says how that went', async () => {
    await make(
      problem({ source: 'game', contains: 'SURVIVAL' }),
      [
        { kind: 'action', action: 'game.restart', params: { server: 'a-1' } },
        { kind: 'notify', title: '{what}', body: 'Done: {result}' },
      ],
      { approved: true },
    );
    await look();
    await look(item('game:1'), item('game:2', { title: 'Creative failed' }));
    expect(calls).toMatchObject([
      { id: 'restart', params: { server: 'a-1' }, actor: { type: 'system' } },
    ]);
    expect(sent).toMatchObject([
      { title: 'Survival failed', body: 'Done: Survival is restarting.' },
    ]);
    const [a] = await auto.list();
    expect(a!.lastRun).toMatchObject({ status: 'ok', cause: 'Survival failed' });
    await look(item('game:1'));
    expect(calls).toHaveLength(1);
  });

  it('goes on after a step that fails, and shows it', async () => {
    answer = () => ({ ok: false, message: 'AMP did not answer.' });
    const { id } = await make(
      event(),
      [{ kind: 'action', action: 'game.restart', params: { server: 'a-1' } }, { kind: 'notify' }],
      { approved: true },
    );
    bus.publish({ type: 'round.ended', source: 'module:game', payload: { name: 'Dust' } });
    await done();
    expect(sent[0]).toMatchObject({
      title: 'A round ended',
      body: 'Map: Dust\nAMP did not answer.',
    });
    expect((await auto.runs(id))[0]).toMatchObject({
      status: 'error',
      results: [{ status: 'error', message: 'AMP did not answer.' }, { status: 'ok' }],
    });
  });

  it('only takes actions that are made for it, that exist, and that were agreed to', async () => {
    const step = (action: string, params = {}) => [{ kind: 'action' as const, action, params }];
    const ok = { approved: true };
    const good = step('game.restart', { server: 'a' });
    await expect(make(event(), good)).rejects.toMatchObject({ code: 'not_approved' });
    await expect(make(event(), step('game.restart'), ok)).rejects.toThrow(/server/);
    await expect(make(event(), step('game.secret'), ok)).rejects.toThrow(/can't be used/);
    await expect(make(event(), step('game.mine'), ok)).rejects.toThrow(/can't be used/);
    await expect(make(event(), step('gone.x'), ok)).rejects.toMatchObject({ code: 'invalid' });
    // Off, it may name what is gone.
    await make(event(), step('gone.x'), { ...ok, enabled: false });
  });

  it('leaves alone what was wrong already, and waits for one that lasts', async () => {
    await make(problem({ forMin: 5 }));
    await look(item('game:old'));
    now += 10 * MIN;
    await look(item('game:old'), item('game:new', { title: 'New' }));
    expect(titles()).toEqual([]);
    now += 5 * MIN;
    await look(item('game:old'), item('game:new', { title: 'New' }));
    expect(titles()).toEqual(['New']);
  });

  it('runs once the cooldown is over, if the problem came back and is still there', async () => {
    await make(problem(), undefined, { cooldownMin: 10 });
    await look();
    await look(item('game:1'));
    await look();
    await look(item('game:1'));
    expect(titles()).toHaveLength(1);
    now += 10 * MIN;
    await look(item('game:1'));
    expect(titles()).toHaveLength(1);
  });

  it('says that something is fixed only when somebody looked', async () => {
    await make(problem({ when: 'ends' }));
    await look(item('game:1'));
    list.unchecked = ['Game'];
    await look();
    list.unchecked = [];
    moduleState = false; // Colony was restarted, and the module isn't up yet
    await look();
    expect(titles()).toEqual([]);
    // It remembers over a restart.
    auto.stop();
    auto = service();
    await auto.start();
    moduleState = true;
    await look();
    expect(titles()).toEqual(['Fixed: Survival failed']);
    await look(item('game:1'));
    moduleState = null; // uninstalled
    await look();
    expect(titles()).toEqual([]);
  });

  it('follows a device down and back', async () => {
    const subject = `device:${nas}`;
    const set = (state: 'up' | 'down') => status.set({ subject, source: 'core', state });
    await set('up');
    await make({ kind: 'status', subject, state: 'down', forMin: 2 });
    await make({ kind: 'status', subject, state: 'up', forMin: 0 });
    await look();
    await set('down');
    await look();
    expect(titles()).toEqual([]);
    now += 2 * MIN;
    await look();
    expect(titles()).toEqual(['nas is down']);
    await set('up');
    await look();
    expect(titles()).toEqual(['nas is back']);
  });

  it('starts on an event with the right values, in any case', async () => {
    await make(event({ name: 'dust' }), [{ kind: 'notify', title: 'Ended on {name}' }]);
    const publish = (name: string) =>
      bus.publish({ type: 'round.ended', source: 'module:game', payload: { name } });
    publish('Mirage');
    publish('Dust');
    await done();
    expect(titles()).toEqual(['Ended on Dust']);
    await expect(make({ kind: 'event', type: 'agent.sample', match: {} })).rejects.toThrow(/often/);
  });

  it('stops a rule that keeps setting itself off', async () => {
    const { id } = await make(event(), [{ kind: 'screen', show: { boardId: board } }], {
      cooldownMin: 0,
    });
    for (let i = 0; i < 40; i++)
      bus.publish({ type: 'round.ended', source: 'module:game', payload: { name: 'x' } });
    await done();
    expect(await db.$count(automationRuns, eq(automationRuns.automationId, id))).toBe(31);
    expect(await db.$count(automationRuns, eq(automationRuns.status, 'held'))).toBe(1);
    now += 61 * MIN;
    bus.publish({ type: 'round.ended', source: 'module:game', payload: { name: 'x' } });
    await done();
    expect((await auto.runs(id))[0]!.status).toBe('ok');
  });

  it('changes the named screen, and never to a board its person may not see', async () => {
    const [vera, ada] = await db
      .insert(users)
      .values([
        { username: 'vera', passwordHash: 'x', role: 'viewer' as const },
        { username: 'ada', passwordHash: 'x', role: 'admin' as const },
      ])
      .returning();
    const screen = (name: string, userId: string) => ({ name, userId }) as Screen;
    const { id } = await make(event(), [
      { kind: 'screen', screen: 'vert monitor', show: { boardId: board } },
    ]);
    expect((await auto.runNow(id, 'ada')).results[0]).toMatchObject({ status: 'skipped' });
    screens = [screen('Desk', ada!.id), screen('Vert monitor', ada!.id)];
    expect((await auto.runNow(id, 'ada')).status).toBe('ok');
    expect(told).toEqual([{ type: 'show', boardId: board }]);
    await boards.setAccess(board, { restricted: true, grants: [] }, system);
    screens = [screen('Vert monitor', vera!.id)];
    expect((await auto.runNow(id, 'ada')).status).toBe('error');
    expect(told).toHaveLength(1);
  });

  it('keeps times of day on the schedule', async () => {
    const { id } = await make({ kind: 'time', at: '07:30', days: [1, 5] });
    expect(scheduler.count('automations')).toBe(1);
    const input = AutomationInput.parse({
      name: 'Rule',
      enabled: false,
      trigger: { kind: 'time', at: '07:30', days: [1] },
      steps: [{ kind: 'notify' }],
    });
    await auto.update(id, input, system);
    expect(scheduler.count('automations')).toBe(0);
  });
});
