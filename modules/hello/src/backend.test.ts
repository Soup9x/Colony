import type { Manifest } from '@colony/sdk';
import { createFakeCore, type FakeCoreOptions } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
import manifestJson from '../manifest.json' with { type: 'json' };
import hello from './backend.ts';

const manifest = manifestJson as Manifest;

/** A tiny stand-in for the greetings table. The contract test runs the real SQL. */
function greetingsDb(): NonNullable<FakeCoreOptions['db']> {
  const rows: { name: string }[] = [];
  return (sql, params) => {
    if (sql.startsWith('INSERT')) rows.push({ name: String(params[0]) });
    else if (sql.startsWith('SELECT count')) return { rows: [{ count: String(rows.length) }] };
    else if (sql.startsWith('DELETE')) return { rows: [], rowCount: rows.splice(0).length };
    else if (sql.startsWith('SELECT DISTINCT')) {
      const q = String(params[0]).slice(1, -1).toLowerCase();
      return {
        rows: [...new Set(rows.map((r) => r.name))]
          .filter((n) => n.toLowerCase().includes(q))
          .map((name) => ({ name })),
      };
    } else if (sql.startsWith('SELECT name, count')) {
      const counts = new Map<string, number>();
      for (const r of rows) counts.set(r.name, (counts.get(r.name) ?? 0) + 1);
      return { rows: [...counts].map(([name, n]) => ({ name, n: String(n) })) };
    }
    return { rows: [] };
  };
}

const setup = (opts: Partial<FakeCoreOptions> = {}) =>
  createFakeCore(hello, {
    manifest,
    settings: { greeting: 'Hello' },
    db: greetingsDb(),
    devices: [
      {
        id: 7,
        name: 'Lamp',
        address: '10.0.0.7',
        icon: null,
        tags: [],
        parentId: null,
        typeId: 'hello.gadget',
        fields: { color: 'red' },
      },
    ],
    ...opts,
  });

describe('hello', () => {
  it('installs: stores a secret, schedules work and reports up', async () => {
    const core = setup();
    await core.start();
    expect(core.secrets.get('instance-token')).toMatch(/^[0-9a-f-]{36}$/);
    expect([...core.schedules.values()].map((s) => s.name).sort()).toEqual([
      'nightly-tally',
      'status-check',
    ]);
    expect(core.statuses.at(-1)).toMatchObject({ state: 'up', subject: 'module:hello' });
  });

  it('greets through the action: db, kv, event, metric', async () => {
    const core = setup();
    await core.start();
    const r = await core.action('greet', null, { name: 'Ada' });
    expect(r).toMatchObject({ ok: true, data: { count: 1 } });
    expect(core.published).toEqual([
      expect.objectContaining({ type: 'hello.greeted', payload: { name: 'Ada', count: 1 } }),
    ]);
    expect(core.metrics).toEqual([
      expect.objectContaining({ key: 'hello.greetings', value: 1, tags: { name: 'Ada' } }),
    ]);
    expect(await core.sdk.kv.get('last')).toMatchObject({ name: 'Ada' });
  });

  it('counts core device events, not its own', async () => {
    const core = setup();
    await core.start();
    await core.emit({ type: 'device.created', subject: 'device:7' });
    await core.emit({ type: 'hello.greeted', source: 'module:hello' });
    await core.emit({ type: 'status.changed' });
    expect(await core.sdk.kv.get('deviceEvents')).toBe(1);
  });

  it('serves data for its device page section', async () => {
    const core = setup();
    await core.start();
    await core.action('greet', null, { name: 'Grace' });
    expect(await core.deviceSection('device', { id: 3, agentId: 'ag_1' })).toEqual({
      greeting: 'Hello',
      greetings: 1,
    });
  });

  it('serves widget data, and fixtures in mock mode', async () => {
    const core = setup();
    await core.start();
    await core.action('greet', null, { name: 'Grace' });
    expect(await core.widget('greeting', { name: 'Linus' })).toMatchObject({
      text: 'Hello, Linus!',
      count: 1,
      lastName: 'Grace',
      gadgets: 1,
    });
    const mock = setup({ mock: true });
    expect(await mock.widget('greeting')).toMatchObject({ count: 42, text: 'Hello, world!' });
  });

  it('resets with a notification, inspects devices, searches', async () => {
    const core = setup();
    await core.start();
    await core.action('greet', null, { name: 'Ada' });
    expect(await core.search('ad')).toEqual([
      expect.objectContaining({
        title: 'Greet Ada again',
        actionId: 'greet',
        params: { name: 'Ada' },
      }),
    ]);
    expect(await core.lookup('greeted', 'ad')).toEqual([
      { label: 'Ada', detail: 'Greeted once', value: { name: 'Ada' } },
    ]);
    expect(await core.action('inspect', 'device:7')).toMatchObject({
      ok: true,
      message: 'Lamp (hello.gadget) at 10.0.0.7.',
    });
    expect(await core.action('inspect', 'device:99')).toMatchObject({ ok: false });
    expect(await core.action('reset')).toMatchObject({ ok: true, message: 'Removed 1 greetings.' });
    expect(core.notifications).toEqual([expect.objectContaining({ dedupKey: 'hello.reset' })]);
  });

  it('runs the tally job with progress, and the nightly schedule enqueues it', async () => {
    const core = setup();
    await core.start();
    await core.action('greet', null, { name: 'Ada' });
    await core.action('greet', null, { name: 'Ada' });
    const { result, progress } = await core.job('tally');
    expect(result).toEqual({ names: 1 });
    expect(progress.at(-1)).toEqual({ fraction: 1 });
    expect(await core.sdk.kv.get('tally')).toEqual({ Ada: 2 });
    await core.runSchedules('nightly-tally');
    expect(core.jobs.map((j) => j.type)).toEqual(['tally']);
  });

  it('checks the status URL with the secret token', async () => {
    const core = setup({
      settings: { greeting: 'Hello', statusUrl: 'http://localhost:9000/health', apiToken: 't0k' },
      http: (req) => ({ status: req.headers?.authorization === 'Bearer t0k' ? 200 : 401 }),
    });
    await core.start();
    expect(core.statuses.at(-1)).toMatchObject({ state: 'up' });
    core.setSettings({ greeting: 'Hello', statusUrl: 'http://localhost:9000/health' });
    await new Promise((r) => setTimeout(r, 0));
    expect(core.statuses.at(-1)).toMatchObject({
      state: 'degraded',
      reason: 'Status URL answered 401',
    });
  });

  it('may only reach the hosts it declares', async () => {
    const core = setup({ settings: { greeting: 'Hello', statusUrl: 'https://example.com/' } });
    await core.start();
    expect(core.statuses.at(-1)).toMatchObject({
      state: 'down',
      reason: expect.stringContaining('Permission denied'),
    });
    // "integration": the hosts of its endpoints, and of settings while they're being tested.
    const calls: string[] = [];
    const ok = setup({
      http: (req) => (
        calls.push(`${req.url} ${req.headers?.authorization ?? '-'}`),
        { status: 204 }
      ),
      integrationHosts: ['nas.lan:80'],
    });
    expect(
      await ok.integrationTest('endpoint', { url: 'http://router.lan/' }, { token: 's3cret' }),
    ).toMatchObject({ state: 'up' });
    expect(calls).toEqual(['http://router.lan/ Bearer s3cret']);
    // After the test, router.lan isn't allowed any more; the saved endpoint's host is.
    await ok.start();
    ok.setSettings({ greeting: 'Hello', statusUrl: 'http://router.lan/' });
    await new Promise((r) => setTimeout(r, 0));
    expect(ok.statuses.at(-1)).toMatchObject({ reason: expect.stringContaining('router.lan') });
    ok.setSettings({ greeting: 'Hello', statusUrl: 'http://nas.lan/' });
    await new Promise((r) => setTimeout(r, 0));
    expect(ok.statuses.at(-1)).toMatchObject({ state: 'up' });
  });

  it('shows the endpoint its Greeting widget is bound to', async () => {
    const core = setup();
    await core.start();
    expect(await core.widget('greeting', {})).toMatchObject({ endpoint: null });
    const bound = await core.widget(
      'greeting',
      { name: 'Ada' },
      {
        id: 3,
        type: 'hello.endpoint',
        name: 'Router',
        config: { url: 'http://router.lan/' },
        secrets: {},
      },
    );
    expect(bound).toMatchObject({ text: 'Hello, Ada!', endpoint: 'Router' });
  });

  it('provides the hello-greeter service and migrates old settings', async () => {
    const core = setup();
    await core.start();
    expect(await core.service('hello-greeter', 'greet', { name: 'Bob' })).toEqual({ count: 1 });
    expect(hello.migrateSettings!('0.9.0', '1.0.0', { word: 'Howdy' })).toEqual({
      greeting: 'Howdy',
    });
  });

  it('cleans up its secret on uninstall', async () => {
    const core = setup();
    await core.start();
    await core.hook('onUninstall');
    expect(core.secrets.size).toBe(0);
  });
});
