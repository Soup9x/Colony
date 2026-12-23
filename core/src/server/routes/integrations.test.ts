import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { readPackage } from '../../modules/package.js';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';
import { makePackage, testManifest } from '../../test/packages.js';

// The test handler reports whether the core let it reach config.url (the "integration"
// network allowance) and whether the secret arrived.
const backend = `export default {
  integrations: {
    server: {
      test: async (config, secrets, { sdk }) => {
        let reach = 'allowed';
        try { await sdk.http.fetch(config.url, { timeoutMs: 1000 }); }
        catch (e) { if (/Permission denied|not in permissions/.test(e.message)) reach = 'denied'; }
        if (secrets.apiKey !== 'k3y') return { state: 'down', reason: 'bad key' };
        return { state: reach === 'allowed' ? 'up' : 'down', reason: reach };
      },
    },
  },
  widgets: {
    echo: async (options, ctx) => ({ integration: ctx.integration ?? null }),
    all: async (options, ctx) => ({
      one: ctx.integration?.name ?? null,
      all: ctx.integrations?.map((i) => [i.name, i.secrets.apiKey]) ?? null,
    }),
  },
  actions: {
    poke: async (target, params, ctx) => ({ ok: true, data: { got: ctx.integration ?? null } }),
    check: async (target, params, ctx) => ({
      ok: true,
      message: ctx.integration.name + ' ' + ctx.integration.secrets.apiKey.length,
    }),
  },
};`;

describe.runIf(TEST_DB_URL)('integrations API (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let id: number;

  beforeAll(async () => {
    t = await createTestApp();
    await t.startHub();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: 'correct horse battery staple 9',
    });
    const manifest = testManifest({
      id: 'svc',
      permissions: { network: ['integration'], actions: true },
      actions: [
        { id: 'poke', name: 'Poke', target: 'integration' },
        { id: 'check', name: 'Check', target: 'integration' },
      ],
      integrationTypes: [
        {
          id: 'server',
          name: 'Server',
          configSchema: {
            type: 'object',
            required: ['url', 'apiKey'],
            properties: {
              url: { type: 'string', format: 'uri' },
              linkUrl: { type: 'string', format: 'uri', 'x-colony-link': true },
              apiKey: { type: 'string', format: 'password' },
              verbose: { type: 'boolean' },
            },
          },
        },
      ],
      widgets: [
        {
          id: 'echo',
          name: 'Echo',
          element: 'colony-svc-echo',
          sizes: ['2x1'],
          integrationTypes: ['server'],
          data: { provider: 'echo', intervalSec: 60 },
        },
        {
          id: 'all',
          name: 'All',
          element: 'colony-svc-all',
          sizes: ['2x1'],
          integrationTypes: ['server'],
          combinesIntegrations: true,
          data: { provider: 'all', intervalSec: 60 },
        },
        { id: 'plain', name: 'Plain', element: 'colony-svc-plain', sizes: ['2x1'] },
      ],
    });
    await t.deps.hub.modules.install(
      readPackage(makePackage(manifest, { 'backend.js': backend, 'frontend.js': '' })),
      { source: 'upload', approve: true, actor: { actorType: 'system' } },
    );
  }, 60_000);
  afterAll(async () => t?.close());

  it('creates integrations with sealed, write-only secrets', async () => {
    expect((await admin.get('/api/v1/integrations')).body.items).toEqual([]);
    const missing = await admin.post('/api/v1/integrations', {
      type: 'svc.server',
      name: 'NAS',
      config: { url: 'http://127.0.0.1:9/' },
    });
    expect(missing).toMatchObject({ status: 400, body: { error: 'integration_invalid' } });

    const r = await admin.post('/api/v1/integrations', {
      type: 'svc.server',
      name: 'NAS',
      config: { url: 'http://127.0.0.1:9/', apiKey: 'k3y', verbose: true },
    });
    expect(r.status).toBe(200);
    id = r.body.id;
    expect(r.body).toMatchObject({
      type: 'svc.server',
      typeName: 'Server',
      moduleId: 'svc',
      config: { url: 'http://127.0.0.1:9/', verbose: true },
      secrets: { apiKey: true },
      available: true,
    });
    expect(JSON.stringify(r.body)).not.toContain('k3y');
    expect(JSON.stringify((await admin.get('/api/v1/integrations')).body)).not.toContain('k3y');
    const stored = await t.deps.db.execute(
      sql`select value from core.secrets where owner = ${`integration:${id}`}`,
    );
    expect(stored.rows).toHaveLength(1);
    expect(JSON.stringify(stored.rows)).not.toContain('k3y');
  });

  it('gives an action run on an integration its settings and secret', async () => {
    const run = (target: string) => admin.post('/api/v1/actions/svc.poke/run', { target });
    expect((await run(`integration:${id}`)).body.data.got).toMatchObject({
      id,
      type: 'svc.server',
      name: 'NAS',
      config: { url: 'http://127.0.0.1:9/' },
      secrets: { apiKey: 'k3y' },
    });
    expect((await run('integration:999999')).body.data.got).toBeNull();
    expect((await run('integration:99999999999999')).body.data.got).toBeNull();
  });

  it("keeps the integration's secret out of the actions log", async () => {
    const r = await admin.post('/api/v1/actions/svc.check/run', { target: `integration:${id}` });
    expect(r.body).toMatchObject({ status: 'ok', message: 'NAS 3' });
    const [entry] = (await admin.get('/api/v1/actions/log')).body.items;
    expect(entry).toMatchObject({ actionId: 'svc.check' });
    expect(JSON.stringify(entry)).not.toContain('k3y');
  });

  it('tests the connection: the module may reach the configured host, and gets the secret', async () => {
    const tested = await admin.post(`/api/v1/integrations/${id}/test`);
    expect(tested.body).toEqual({ state: 'up', reason: 'allowed' });
    const view = await admin.get(`/api/v1/integrations/${id}`);
    expect(view.body.status).toMatchObject({ state: 'up' });

    // Draft settings from the form: a new secret, or the stored one when it's left out.
    const draft = (config: object) =>
      admin.post('/api/v1/integrations/test', { type: 'svc.server', id, config });
    expect((await draft({ url: 'http://127.0.0.2:9/', apiKey: 'wrong' })).body).toEqual({
      state: 'down',
      reason: 'bad key',
    });
    expect((await draft({ url: 'http://127.0.0.1:9/', verbose: false })).body).toEqual({
      state: 'up',
      reason: 'allowed',
    });
    // The stored secret never goes to an address it wasn't saved for.
    expect(await draft({ url: 'http://127.0.0.2:9/' })).toMatchObject({
      status: 400,
      body: { error: 'integration_secret_required', details: { fields: ['apiKey'] } },
    });
    expect((await draft({ url: 'http://127.0.0.2:9/', apiKey: 'k3y' })).body).toEqual({
      state: 'up',
      reason: 'allowed',
    });
    // A draft test doesn't change the saved health or allow its host afterwards.
    expect(t.deps.hub.integrations.hostsFor('svc')).toEqual(['127.0.0.1:9']);
  });

  it("updates settings: secrets kept unless changed, required ones can't be cleared", async () => {
    // A new address needs the secret again; the same address keeps it.
    const moved = await admin.patch(`/api/v1/integrations/${id}`, {
      config: { url: 'http://127.0.0.3:9/' },
    });
    expect(moved).toMatchObject({ status: 400, body: { error: 'integration_secret_required' } });
    expect(t.deps.hub.integrations.hostsFor('svc')).toEqual(['127.0.0.1:9']);
    const withKey = await admin.patch(`/api/v1/integrations/${id}`, {
      config: { url: 'http://127.0.0.3:9/', apiKey: 'k3y' },
    });
    expect(withKey.status).toBe(200);
    const keep = await admin.patch(`/api/v1/integrations/${id}`, {
      name: 'NAS 2',
      config: { url: 'http://127.0.0.3:9/' },
    });
    expect(keep.body).toMatchObject({ name: 'NAS 2', secrets: { apiKey: true } });
    expect(t.deps.hub.integrations.hostsFor('svc')).toEqual(['127.0.0.3:9']);
    const clear = await admin.patch(`/api/v1/integrations/${id}`, {
      config: { url: 'http://127.0.0.3:9/', apiKey: null },
    });
    expect(clear).toMatchObject({ status: 400, body: { error: 'integration_invalid' } });
    expect((await admin.post(`/api/v1/integrations/${id}/test`)).body.state).toBe('up');
  });

  it('takes an address for links without the secret, and never lets the module reach it', async () => {
    const config = { url: 'http://127.0.0.3:9/', linkUrl: 'https://nas.example.com/' };
    const draft = await admin.post('/api/v1/integrations/test', { type: 'svc.server', id, config });
    expect(draft.body).toEqual({ state: 'up', reason: 'allowed' });
    const saved = await admin.patch(`/api/v1/integrations/${id}`, { config });
    expect(saved).toMatchObject({ status: 200, body: { config, secrets: { apiKey: true } } });
    expect(t.deps.hub.integrations.hostsFor('svc')).toEqual(['127.0.0.3:9']);
    // The address Colony itself calls still needs the secret again, also when the browser
    // already opens it.
    const moved = await admin.patch(`/api/v1/integrations/${id}`, {
      config: { ...config, url: 'https://nas.example.com/' },
    });
    expect(moved).toMatchObject({ status: 400, body: { error: 'integration_secret_required' } });
    await admin.patch(`/api/v1/integrations/${id}`, { config: { url: config.url } });
  });

  it('binds widgets of accepting types only, and their provider gets the integration', async () => {
    const home = (await admin.get('/api/v1/boards/home')).body;
    const item = (widget: string, integrationId: number | null) => ({
      id: 'w1',
      kind: 'widget',
      widget,
      integrationId,
      layout: { lg: { x: 0, y: 0, w: 2, h: 1 } },
    });
    const put = (items: unknown[]) =>
      admin.req('PUT', `/api/v1/boards/${home.id}/content`, { revision: home.revision, items });
    expect((await put([item('svc.plain', id)])).body.error).toBe('board_invalid');
    expect((await put([item('svc.echo', 999)])).body.error).toBe('board_invalid');
    const ok = await put([item('svc.echo', id)]);
    expect(ok.status).toBe(200);
    expect(ok.body.items[0]).toMatchObject({ integrationId: id });

    // Over the live socket, as the browser gets it.
    const ws = await t.app.injectWS('/api/v1/live', {
      headers: { host: 'colony.test', origin: 'http://colony.test', cookie: admin.cookie },
    });
    const got = new Promise<Record<string, unknown>>((resolve) => {
      ws.on('message', (m: Buffer) => {
        const msg = JSON.parse(String(m)) as Record<string, unknown>;
        if (msg.status === 'ok') resolve(msg);
      });
    });
    ws.send(JSON.stringify({ type: 'sub', topics: [`widget:${home.id}:w1`] }));
    const msg = await got;
    ws.terminate();
    expect(msg.data).toEqual({
      integration: {
        id,
        type: 'svc.server',
        name: 'NAS 2',
        config: { url: 'http://127.0.0.3:9/' }, // PATCH replaced the plain fields
        secrets: { apiKey: 'k3y' },
        // Its health, from the connection checks (down: nothing listens there).
        status: { state: expect.any(String), reason: expect.toBeOneOf([null, expect.any(String)]) },
      },
    });
  });

  it('gives a combining widget every integration, until one is chosen', async () => {
    const other = await admin.post('/api/v1/integrations', {
      type: 'svc.server',
      name: 'Backup NAS',
      config: { url: 'http://127.0.0.4:9/', apiKey: 'other' },
    });
    expect(other.status).toBe(200);
    const home = (await admin.get('/api/v1/boards/home')).body;
    const item = (y: number, integrationId: number | null) => ({
      id: `all${y}`,
      kind: 'widget',
      widget: 'svc.all',
      integrationId,
      layout: { lg: { x: 0, y, w: 2, h: 1 } },
    });
    const put = await admin.req('PUT', `/api/v1/boards/${home.id}/content`, {
      revision: home.revision,
      items: [...home.items, item(5, null), item(6, id)],
    });
    expect(put.status).toBe(200);

    const ws = await t.app.injectWS('/api/v1/live', {
      headers: { host: 'colony.test', origin: 'http://colony.test', cookie: admin.cookie },
    });
    const last = new Map<string, unknown>();
    ws.on('message', (m: Buffer) => {
      const msg = JSON.parse(String(m)) as { topic: string; status: string; data: unknown };
      if (msg.status === 'ok') last.set(msg.topic, msg.data);
    });
    const [both, chosen] = [`widget:${home.id}:all5`, `widget:${home.id}:all6`];
    ws.send(JSON.stringify({ type: 'sub', topics: [both, chosen] }));
    await vi.waitFor(() => {
      expect(last.get(both)).toEqual({
        one: null,
        all: [
          ['Backup NAS', 'other'],
          ['NAS 2', 'k3y'],
        ],
      });
      expect(last.get(chosen)).toEqual({ one: 'NAS 2', all: null });
    });

    // Removing one updates the widget at once, not at its next refresh.
    await admin.req('DELETE', `/api/v1/integrations/${other.body.id}`);
    await vi.waitFor(() => expect(last.get(both)).toEqual({ one: null, all: [['NAS 2', 'k3y']] }));
    ws.terminate();
  });

  it('refuses live sockets from other origins', async () => {
    await expect(
      t.app.injectWS('/api/v1/live', {
        headers: { host: 'colony.test', origin: 'http://evil.test', cookie: admin.cookie },
      }),
    ).rejects.toThrow();
  });

  it('deletes integrations: secrets and bindings go too', async () => {
    expect((await admin.req('DELETE', `/api/v1/integrations/${id}`)).status).toBe(204);
    const left = await t.deps.db.execute(
      sql`select count(*)::int as n from core.secrets where owner = ${`integration:${id}`}`,
    );
    expect(left.rows[0]).toEqual({ n: 0 });
    const home = (await admin.get('/api/v1/boards/home')).body;
    expect(home.items[0]).toMatchObject({ integrationId: null });
    expect(t.deps.hub.integrations.hostsFor('svc')).toEqual([]);
  });
});
