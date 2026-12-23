import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createFakeCore, type FakeCore } from '@colony/sdk/testing';
import type { AttentionItem, Json, Manifest } from '@colony/sdk';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import rawManifest from '../manifest.json' with { type: 'json' };
import mod, {
  type AgentsData,
  type LimitsData,
  type SetupData,
  type UsageData,
} from './backend.ts';
import { batch, event, hook, reply, type Attrs } from './standin.ts';

/** Against a real Postgres (./dev db up): the sums are SQL. */
const URL_ = process.env.COLONY_TEST_DATABASE_URL;
if (process.env.COLONY_REQUIRE_DB_TESTS === '1' && !URL_)
  throw new Error('COLONY_REQUIRE_DB_TESTS=1 but COLONY_TEST_DATABASE_URL is not set');

const manifest = rawManifest as unknown as Manifest;
const migration = readFileSync(new URL('../migrations/001_init.sql', import.meta.url), 'utf8');
const SAM = { id: '11111111-1111-4111-8111-111111111111', name: 'sam', role: 'admin' as const };
const KIM = { id: '22222222-2222-4222-8222-222222222222', name: 'kim', role: 'viewer' as const };
// 14:00 in New York.
const NOW = Date.parse('2026-12-23T19:00:00Z');
const MIN = 60_000;

describe.runIf(URL_)('claude-code', () => {
  const schema = `claude_test_${randomBytes(4).toString('hex')}`;
  let pool: pg.Pool;
  let core: FakeCore;
  let box: string;
  let settings: Record<string, Json>;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL_!, max: 4, options: `-c search_path=${schema}` });
    await pool.query(`CREATE SCHEMA ${schema}`);
    await pool.query(migration);
  });
  afterAll(async () => {
    await pool?.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool?.end();
  });

  const make = () =>
    createFakeCore(mod, {
      manifest,
      settings,
      prefs: { timezone: 'America/New_York', timeFormat: '12h', dateFormat: 'MM/DD/YYYY' },
      now: () => Date.now(),
      db: async (sql, params) => {
        const now = `'${new Date().toISOString()}'::timestamptz`;
        const r = await pool.query(sql.replaceAll('now()', now), params);
        return { rows: JSON.parse(JSON.stringify(r.rows)) as unknown[], rowCount: r.rowCount ?? 0 };
      },
    });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    await pool.query('TRUNCATE sessions, requests');
    settings = {};
    core = make();
    await core.start();
    core.as(SAM);
    box = await connect('Office PC');
  });
  afterEach(async () => {
    await core.stop();
    vi.useRealTimers();
  });

  async function connect(name: string) {
    const r = (await core.action('connect', null, { name })) as { data: { id: string } };
    return r.data.id;
  }
  const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const logs = (...e: Attrs[]) => core.receive(box, batch(...e), 'v1/logs');
  const hooks = (name: string, more = {}) => core.receive(box, hook(name, more), 'hook');
  const agents = async (options = {}) =>
    ((await core.widget('agents', options)) as AgentsData).agents;
  const one = async () => {
    const all = await agents();
    expect(all).toHaveLength(1);
    return all[0]!;
  };
  const attention = () => core.attention() as Promise<AttentionItem[]>;

  it('follows a session from prompt to permission to done', async () => {
    await hooks('UserPromptSubmit', { prompt: 'secret plans' });
    expect(await one()).toMatchObject({
      state: 'working',
      what: 'Thinking',
      project: 'Colony',
      machine: 'Office PC',
      cloud: false,
      url: null,
    });
    pass(10_000);
    await logs(
      reply(),
      event('tool_decision', { tool_use_id: 't1', tool_name: 'Bash', decision: 'accept' }),
    );
    expect(await one()).toMatchObject({
      what: 'Running a command',
      project: 'colony',
      tokens: 600,
    });

    pass(10_000);
    await hooks('Notification', { notification_type: 'permission_prompt', message: 'rm -rf?' });
    expect(await one()).toMatchObject({ state: 'waiting', what: 'Needs your permission' });
    expect(await attention()).toMatchObject([
      { title: 'Claude in colony on Office PC: needs your permission', severity: 'warning' },
    ]);

    pass(MIN);
    await logs(event('tool_result', { tool_use_id: 't1' }));
    expect((await one()).state).toBe('working');
    expect(await attention()).toEqual([]);

    pass(5000);
    await hooks('Stop', { last_assistant_message: 'secret answer' });
    // The last events of a turn come after its hook.
    pass(3000);
    await logs(reply());
    expect(await one()).toMatchObject({ state: 'done', what: 'Finished' });

    const kept = JSON.stringify((await pool.query('SELECT * FROM sessions, requests')).rows);
    expect(kept).not.toMatch(/secret|rm -rf|someone/);
  });

  it('works out a cloud session, which has no hooks', async () => {
    const cloud = { 'ccr.session.id': 'cse_01AbC' };
    await logs(event('user_prompt', cloud), reply(cloud));
    expect(await one()).toMatchObject({
      state: 'working',
      cloud: true,
      url: 'https://claude.ai/code/session_01AbC',
    });
    pass(2 * MIN);
    expect(await one()).toMatchObject({ state: 'done', what: 'Finished, or waiting for you' });
    await logs(event('user_prompt', { ...cloud, 'prompt.id': 'p2' }));
    expect((await one()).state).toBe('working');
  });

  it('shows a session once it was given something to do', async () => {
    await core.receive(box, { session_id: 's1', session_name: 'New' }, 'status');
    await hooks('SessionEnd');
    expect(await agents()).toEqual([]);
    await hooks('UserPromptSubmit');
    expect((await one()).title).toBe('New');
  });

  it('keeps both of two messages that arrive at once', async () => {
    await Promise.all([
      logs(reply()),
      core.receive(
        box,
        { session_id: 's1', session_name: 'Fix the build', context_window: { used_percentage: 8 } },
        'status',
      ),
      hooks('UserPromptSubmit'),
    ]);
    expect(await one()).toMatchObject({
      title: 'Fix the build',
      context: 8,
      model: 'claude-opus-5-6',
      state: 'working',
    });
  });

  it('leaves names out for a board that others see', async () => {
    await hooks('UserPromptSubmit');
    await logs(reply({ 'ccr.session.id': 'cse_9' }));
    const got = JSON.stringify([
      await agents({ names: false }),
      await core.widget('usage', { names: false }),
    ]);
    expect(got).not.toMatch(/colony|Office|cse_9/i);
  });

  it('notifies once when nobody answers, and not when someone did', async () => {
    const tick = () => core.runSchedules('notify');
    const sent = () => core.notifications.splice(0);
    await hooks('Notification', { notification_type: 'permission_prompt' });
    pass(MIN);
    await tick();
    expect(sent()).toEqual([]);
    pass(MIN);
    await tick();
    await tick();
    expect(sent()).toMatchObject([
      { title: 'Claude in Colony on Office PC: needs your permission', severity: 'warning' },
    ]);
    await hooks('UserPromptSubmit');
    pass(10 * MIN);
    await hooks('StopFailure', { error: 'rate_limit' });
    pass(3 * MIN);
    await hooks('UserPromptSubmit');
    await tick();
    expect(sent()).toEqual([]);
    settings.notifyWaiting = false;
    await core.stop();
    core = make();
    await core.start();
    box = await connect('Office PC');
    await hooks('StopFailure', { error: 'rate_limit' });
    pass(3 * MIN);
    await tick();
    expect(sent()).toEqual([]);
    expect(await one()).toMatchObject({ state: 'failed', what: 'Reached a usage limit' });
  });

  it('adds tokens up by day, project and model, each request once', async () => {
    const at = (iso: string) => ({ 'event.timestamp': iso });
    const again = reply({ ...at('2026-12-23T18:00:00Z'), request_id: 'same' });
    await logs(
      again,
      // 23:30 on the 21st in New York.
      reply({
        ...at('2026-12-22T04:30:00Z'),
        'vcs.repository.name': 'Riskwatch',
        model: 'claude-haiku-5-5',
      }),
      reply({ ...at('2026-11-01T12:00:00Z') }),
    );
    await logs(again, reply({ ...at('2026-12-23T18:30:00Z'), 'vcs.repository.name': 'Colony' }));
    const u = (await core.widget('usage', { days: 7 })) as UsageData;
    expect(u.days).toHaveLength(7);
    expect(u.days.map((d) => [d.day.slice(8), d.fresh])).toEqual([
      ['17', 0],
      ['18', 0],
      ['19', 0],
      ['20', 0],
      ['21', 600],
      ['22', 0],
      ['23', 1200],
    ]);
    expect(u.total).toEqual({ fresh: 1800, cached: 15000, cost: 36000 });
    expect(u.projects.map((p) => [p.name.toLowerCase(), p.fresh])).toEqual([
      ['colony', 1200],
      ['riskwatch', 600],
    ]);
    expect(u.models.map((m) => m.name)).toEqual(['claude-opus-5-6', 'claude-haiku-5-5']);
  });

  it('keeps the highest reading of a limit until it starts over', async () => {
    const status = (used: number, resetsAt: number) =>
      core.receive(
        box,
        {
          session_id: 's1',
          model: { id: 'claude-opus-5-6', display_name: 'Opus 5.6' },
          rate_limits: { five_hour: { used_percentage: used, resets_at: resetsAt / 1000 } },
        },
        'status',
      );
    const limits = async () => ((await core.widget('limits')) as LimitsData).limits;
    const end = NOW + 60 * MIN;
    expect(String(await status(92, end))).toBe('Opus 5.6 · 5 hours 92%');
    await status(40, end); // an idle session's old number
    expect(await limits()).toMatchObject([{ id: 'five_hour', used: 92, resetsAt: end }]);
    expect(await attention()).toMatchObject([{ title: "Claude's 5-hour limit is 92% used" }]);
    pass(61 * MIN);
    expect(await attention()).toEqual([]);
    await status(3, end + 300 * MIN);
    await status(92, end);
    expect(await limits()).toMatchObject([{ used: 3 }]);
  });

  it('answers whatever is sent without failing', async () => {
    for (const path of ['', 'hook', 'status', 'v1/logs', 'v1/metrics'])
      for (const body of [null, 'x', [], {}, { session_id: 'x'.repeat(500) }] as Json[])
        await core.receive(box, body, path);
    expect((await agents()).length).toBeLessThanOrEqual(1);
  });

  it('gives a new key to an admin only, for a while, and never in the action’s answer', async () => {
    const r = await core.action('connect', null, { name: 'Laptop' });
    const token = core.inboxes.get((r as { data: { id: string } }).data.id)!.token;
    expect(JSON.stringify(r)).not.toContain(token);
    const id = (r as { data: { id: string } }).data.id;
    const load = async () => ((await core.page('setup', { token: id })) as { token: string }).token;
    expect(await load()).toBe(token);
    core.as(KIM);
    expect(await load()).toBeNull();
    core.as(SAM);
    pass(11 * MIN);
    expect(await load()).toBeNull();
  });

  it('lists what is connected, and disconnects it', async () => {
    await logs(reply());
    await hooks('Stop');
    const list = async () => ((await core.page('setup')) as SetupData).computers;
    expect(await list()).toMatchObject([{ name: 'Office PC', reports: ['usage', 'status'] }]);
    await core.action('disconnect', null, { id: box });
    expect(await list()).toEqual([]);
    expect(((await core.widget('agents')) as AgentsData).connected).toBe(false);
  });
});
