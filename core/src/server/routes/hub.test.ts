import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { searchActivity } from '../../activity/activity.js';
import { readPackage } from '../../modules/package.js';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';
import { makePackage, testManifest } from '../../test/packages.js';

const backend = `export default {
  actions: {
    greet: async (target, params) => ({ ok: true, message: 'Hello, ' + params.name + '!', data: { length: params.name.length } }),
    reboot: async (target) => ({ ok: true, message: 'Rebooting ' + target }),
    broken: async () => { throw new Error('the frobnicator is jammed'); },
    soft: async () => ({ ok: false, message: 'Nothing to do' }),
    note: async (_t, params, { actor, agents }) => {
      const act = await agents.act('a', 'docker', 'restart').then(() => 'ran', () => 'refused');
      return { ok: true, message: 'private ' + params.text, data: { actor, act } };
    },
  },
  widgets: {
    clock: async (options, { params, actor }) => ({
      now: 'noon', tz: options.tz ?? 'UTC', ...(params.ask ? { asked: params.ask, by: actor?.id } : {}),
    }),
  },
  search: async (q) => [
    { title: 'Greeting for ' + q, actionId: 'greet' },
    { title: 'Evil link', href: 'javascript:alert(1)' },
    { title: 'Docs', href: 'https://example.com/docs' },
  ],
};`;

describe.runIf(TEST_DB_URL)('actions, widgets and search API (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let deviceId: number;
  beforeAll(async () => {
    t = await createTestApp();
    await t.startHub();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    expect(
      (
        await admin.post('/api/v1/setup/admin', {
          code: t.setupCode,
          username: 'admin',
          password: 'correct horse battery staple 9',
        })
      ).status,
    ).toBe(200);
    const manifest = testManifest({
      id: 'greeter',
      permissions: { actions: true },
      search: true,
      actions: [
        {
          id: 'greet',
          name: 'Say hello',
          target: 'none',
          paramsSchema: {
            type: 'object',
            required: ['name'],
            properties: { name: { type: 'string', minLength: 1 } },
          },
        },
        { id: 'reboot', name: 'Reboot', target: 'device', confirm: true },
        { id: 'broken', name: 'Broken', target: 'none' },
        { id: 'soft', name: 'Soft failure', target: 'none', hidden: true, logParams: false },
        { id: 'note', name: 'Keep a note', target: 'none', access: 'user' },
        { id: 'missing', name: 'Not implemented', target: 'none' },
      ],
      widgets: [
        {
          id: 'clock',
          name: 'Clock',
          element: 'colony-greeter-clock',
          sizes: ['2x1'],
          data: { provider: 'clock', intervalSec: 60 },
        },
      ],
    });
    await t.deps.hub.modules.install(
      readPackage(makePackage(manifest, { 'backend.js': backend, 'frontend.js': '' })),
      {
        source: 'upload',
        approve: true,
        actor: { actorType: 'system' },
      },
    );
    deviceId = (await t.deps.hub.devices.create({ name: 'pi-hole' }, { actorType: 'system' })).id;
  });
  afterAll(async () => t?.close());

  it('lists actions with availability', async () => {
    const r = await admin.get('/api/v1/actions');
    const byKey = Object.fromEntries(r.body.items.map((a: { key: string }) => [a.key, a]));
    expect(byKey['greeter.greet']).toMatchObject({ name: 'Say hello', available: true });
    expect(byKey['greeter.missing']).toMatchObject({
      available: false,
      reason: expect.stringMatching(/doesn't implement/),
    });
  });

  it('runs an action and logs it', async () => {
    const r = await admin.post('/api/v1/actions/greeter.greet/run', { params: { name: 'Ada' } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'ok', message: 'Hello, Ada!', data: { length: 3 } });
    const log = await admin.get('/api/v1/actions/log?action=greeter.greet');
    expect(log.body.items[0]).toMatchObject({
      id: r.body.logId,
      state: 'ok',
      params: { name: 'Ada' },
      via: 'api',
    });
    const audit = await searchActivity(t.deps.db, { action: 'action.run' });
    expect(audit.items[0]?.details).toMatchObject({ action: 'greeter.greet', logId: r.body.logId });
  });

  it('validates params, targets and availability', async () => {
    expect(
      (await admin.post('/api/v1/actions/greeter.greet/run', { params: {} })).body,
    ).toMatchObject({
      error: 'action_invalid',
      message: expect.stringMatching(/must have required property 'name'/),
    });
    expect((await admin.post('/api/v1/actions/greeter.reboot/run', {})).body.error).toBe(
      'action_invalid',
    );
    expect(
      (await admin.post('/api/v1/actions/greeter.reboot/run', { target: 'device:999999' })).body
        .message,
    ).toMatch(/doesn't exist/);
    expect((await admin.post('/api/v1/actions/greeter.missing/run', {})).status).toBe(409);
    expect((await admin.post('/api/v1/actions/nope.nope/run', {})).status).toBe(404);
  });

  it('records handler errors and soft failures', async () => {
    expect((await admin.post('/api/v1/actions/greeter.broken/run', {})).body).toMatchObject({
      status: 'error',
      message: expect.stringMatching(/frobnicator is jammed/),
    });
    expect((await admin.post('/api/v1/actions/greeter.soft/run', {})).body).toMatchObject({
      status: 'error',
      message: 'Nothing to do',
    });
  });

  it('asks for confirmation with a one-time token bound to the request', async () => {
    const target = `device:${deviceId}`;
    const first = await admin.post('/api/v1/actions/greeter.reboot/run', { target });
    expect(first.body).toMatchObject({ status: 'confirm', message: 'Run "Reboot" on pi-hole?' });
    const other = await admin.post('/api/v1/actions/greeter.reboot/run', {
      target: `device:${deviceId + 0}`,
      confirmToken: 'made-up',
    });
    expect(other.body.error).toBe('action_bad_confirmation');
    const ok = await admin.post('/api/v1/actions/greeter.reboot/run', {
      target,
      confirmToken: first.body.token,
    });
    expect(ok.body).toMatchObject({ status: 'ok', message: `Rebooting ${target}` });
    const replay = await admin.post('/api/v1/actions/greeter.reboot/run', {
      target,
      confirmToken: first.body.token,
    });
    expect(replay.body.error).toBe('action_bad_confirmation');
  });

  it('refuses viewers', async () => {
    await expect(
      t.deps.hub.actions.run({ type: 'user', id: 'v', role: 'viewer' }, 'greeter.greet', {
        params: { name: 'x' },
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('lets a viewer run an action for their own data, without logging what it says', async () => {
    const { password } = (await admin.post('/api/v1/users', { username: 'vera' })).body;
    const vera = new TestClient(t.app);
    await vera.post('/api/v1/auth/login', { username: 'vera', password });
    await vera.post('/api/v1/auth/password', {
      currentPassword: password,
      newPassword: 'another long password 7',
    });
    const r = await vera.post('/api/v1/actions/greeter.note/run', { params: { text: 'gift' } });
    expect(r.body).toMatchObject({
      status: 'ok',
      message: 'private gift',
      data: { actor: { type: 'user', role: 'viewer', name: 'vera' }, act: 'refused' },
    });
    const log = await admin.get('/api/v1/actions/log?action=greeter.note');
    expect(log.body.items[0]).toMatchObject({ state: 'ok', params: {}, message: null });
    expect(JSON.stringify(log.body)).not.toContain('gift');
    const audit = await searchActivity(t.deps.db, { action: 'action.run' });
    expect(JSON.stringify(audit)).not.toContain('greeter.note');
    // Everything else stays with the admins.
    const greet = await vera.post('/api/v1/actions/greeter.greet/run', { params: { name: 'V' } });
    expect(greet.status).toBe(403);
    expect(greet.body.error).toBe('action_forbidden');
  });

  it('serves widget types and data', async () => {
    expect((await admin.get('/api/v1/widgets')).body.items).toMatchObject([
      {
        key: 'greeter.clock',
        element: 'colony-greeter-clock',
        script: expect.stringMatching(
          /^\/modules\/greeter\/1\.0\.0\/frontend\.js\?h=[0-9a-f]{12}$/,
        ),
      },
    ]);
    const r = await admin.post('/api/v1/widgets/greeter.clock/data', {
      widgetId: 'w1',
      options: { tz: 'Europe/Oslo' },
    });
    expect(r.body).toEqual({ data: { now: 'noon', tz: 'Europe/Oslo' } });
    expect((await admin.post('/api/v1/widgets/greeter.nope/data', { widgetId: 'w1' })).status).toBe(
      404,
    );
  });

  it('answers what a widget on a board asks for itself, as the signed-in user', async () => {
    const board = (await admin.get('/api/v1/boards')).body.items[0];
    const doc = (await admin.get(`/api/v1/boards/${board.id}`)).body;
    const item = {
      id: 'clock-1',
      kind: 'widget',
      widget: 'greeter.clock',
      options: { tz: 'Asia/Tokyo' },
      layout: { lg: { x: 0, y: 40, w: 2, h: 1 } },
    };
    const items = [...doc.items.map(({ effective: _e, ...i }: { effective: unknown }) => i), item];
    const saved = await admin.req('PUT', `/api/v1/boards/${board.id}/content`, {
      revision: doc.revision,
      items,
    });
    expect(saved.status).toBe(200);
    const ask = (at: string, params: unknown) =>
      `/api/v1/widget-items/${at}/data?params=${encodeURIComponent(JSON.stringify(params))}`;
    const me = (await admin.get('/api/v1/auth/me')).body.user.id;
    expect((await admin.get(ask(`${board.id}/clock-1`, { ask: 'date' }))).body).toEqual({
      data: { now: 'noon', tz: 'Asia/Tokyo', asked: 'date', by: me },
    });
    expect((await admin.get(ask(`${board.id}/nope`, {}))).status).toBe(404);
    expect((await admin.get(ask(`${board.id}/clock-1`, { ask: { no: 1 } }))).status).toBe(400);
    expect((await new TestClient(t.app).get(ask(`${board.id}/clock-1`, {}))).status).toBe(401);
  });

  it('keeps private parameters out of the log, and hidden actions out of search', async () => {
    const r = await admin.post('/api/v1/actions/greeter.soft/run', { params: { text: 'secret' } });
    const log = await admin.get('/api/v1/actions/log?action=greeter.soft');
    expect(log.body.items[0]).toMatchObject({ id: r.body.logId, params: {} });
    const hits = (await admin.get('/api/v1/search?q=soft')).body.items;
    expect(hits.filter((h: { kind: string }) => h.kind === 'action')).toEqual([]);
  });

  it('searches devices, actions and modules, dropping unsafe links', async () => {
    const r = await admin.get('/api/v1/search?q=pi');
    expect(r.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'device', title: 'pi-hole', href: `/devices/${deviceId}` }),
        expect.objectContaining({
          kind: 'module',
          title: 'Greeting for pi',
          actionId: 'greeter.greet',
        }),
        expect.objectContaining({
          kind: 'module',
          title: 'Docs',
          href: 'https://example.com/docs',
        }),
      ]),
    );
    const evil = r.body.items.find((i: { title: string }) => i.title === 'Evil link');
    expect(evil.href).toBeUndefined();
    expect((await admin.get('/api/v1/search?q=hello')).body.items).toEqual(
      expect.arrayContaining([
        // With what the palette needs to ask for params and confirmation.
        expect.objectContaining({
          kind: 'action',
          actionId: 'greeter.greet',
          confirm: false,
          paramsSchema: expect.objectContaining({ required: ['name'] }),
        }),
      ]),
    );
    // Boards are found by everyone; the default board links to /.
    expect((await admin.get('/api/v1/search?q=home')).body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'board', title: 'Home', href: '/' }),
      ]),
    );
  });
});
