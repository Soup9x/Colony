/**
 * Contract suite for colonyApi 1: builds the `hello` reference module exactly as module
 * authors do (`colony module pack`), installs it into a real core (Postgres, workers, pg-boss)
 * and drives every SDK feature through the public API. If this fails, a module that worked
 * before would break: fix the core, don't change the test (see docs/MODULES.md, "Stability").
 */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pack } from '@colony/sdk/devtools';
import type { ColonyEvent } from '@colony/sdk';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { searchActivity } from '../activity/activity.js';
import { createTestApp, TestClient } from '../test/app.js';
import { TEST_DB_URL } from '../test/db.js';
import { makePackage, testManifest } from '../test/packages.js';

const helloDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'modules',
  'hello',
);
const helloVersion = (
  JSON.parse(readFileSync(join(helloDir, 'manifest.json'), 'utf8')) as { version: string }
).version;
const TOKEN = 'contract-s3cret';
// Workers, pg-boss and schedules make some steps take a few seconds.
vi.setConfig({ testTimeout: 30_000 });

async function until<T>(fn: () => Promise<T | undefined | false>, what: string, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe.runIf(TEST_DB_URL)('contract: hello reference module (colonyApi 1)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let tmp: string;
  let zip: Buffer;
  let server: Server;
  let base: string;
  const events: ColonyEvent[] = [];
  const hub = () => t.deps.hub;
  const q = <R>(sql: string, params: unknown[] = []) =>
    t.deps.pool.query(sql, params).then((r) => r.rows as R[]);

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'colony-contract-'));
    const packed = await pack({ dir: helloDir, outDir: join(tmp, 'dist'), zipDir: tmp });
    zip = await readFile(packed.zipPath);

    // The service hello checks: /health wants the API token, /open answers anyone.
    server = createServer((req, res) => {
      const authed = req.headers.authorization === `Bearer ${TOKEN}`;
      res.writeHead(req.url === '/open' || authed ? 200 : 401).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;

    t = await createTestApp();
    await t.startHub();
    hub().bus.subscribe('hello.*', (e) => void events.push(e));
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: 'correct horse battery staple 9',
    });
  }, 120_000);

  afterAll(async () => {
    await t?.close();
    server?.close();
    await rm(tmp, { recursive: true, force: true });
  });

  it('installs from the packed zip after permission approval', async () => {
    const r = await admin.req('POST', '/api/v1/modules/upload?approve=0', zip, {
      'content-type': 'application/zip',
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: 'hello', state: 'pending_approval', source: 'upload' });
    const loopback = r.body.pendingPermissions.find(
      (p: { key: string }) => p.key === 'network:localhost',
    );
    expect(loopback).toMatchObject({ caution: expect.stringContaining('Colony host') });

    const a = await admin.post('/api/v1/modules/hello/approve', {});
    expect(a.body).toMatchObject({ state: 'enabled', run: { state: 'running' } });
    // onInstall: secret sealed by the core, kv written. onEnable: status reported.
    const [secret] = await q<{ value: string }>(
      `SELECT value FROM core.secrets WHERE owner = 'module:hello' AND name = 'instance-token'`,
    );
    expect(secret?.value).toBeTruthy();
    expect(secret!.value).not.toMatch(/^[0-9a-f-]{36}$/);
    const [kv] = await q(
      `SELECT key FROM core.module_kv WHERE module_id = 'hello' AND key = 'installedAt'`,
    );
    expect(kv).toBeTruthy();
    await until(async () => (await hub().status.get('module:hello'))?.state === 'up', 'status up');
    // Migrations ran in the module's own schema.
    expect(
      await q(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = 'mod_hello' AND table_name = 'greetings'`,
      ),
    ).toHaveLength(1);
  });

  it('registers its widget, page, integration and device types', async () => {
    expect((await admin.get('/api/v1/widgets')).body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'hello.greeting',
          element: 'colony-hello-greeting',
          script: expect.stringMatching(
            new RegExp(
              `^/modules/hello/${helloVersion.replace(/\./g, '\\.')}/frontend\\.js\\?h=[0-9a-f]{12}$`,
            ),
          ),
        }),
      ]),
    );
    expect((await admin.get('/api/v1/pages')).body.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ element: 'colony-hello-page' })]),
    );
    expect((await admin.get('/api/v1/integration-types')).body.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'hello.endpoint' })]),
    );
    expect((await admin.get('/api/v1/device-types')).body.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'hello.gadget' })]),
    );
  });

  it('runs an action: db write, kv, event, metric', async () => {
    const r = await admin.post('/api/v1/actions/hello.greet/run', { params: { name: 'Ada' } });
    expect(r.body).toMatchObject({ status: 'ok', data: { count: 1 } });
    expect(r.body.message).toBe('Said hello to Ada (greeting #1).');
    await until(async () => events.some((e) => e.type === 'hello.greeted'), 'event');
    expect(events[0]).toMatchObject({
      source: 'module:hello',
      payload: { name: 'Ada', count: 1 },
    });
    const m = await admin.get(
      `/api/v1/metrics?key=hello.greetings&module=hello&resolution=raw&from=${new Date(Date.now() - 60_000).toISOString()}`,
    );
    expect(m.body.points.at(-1)).toMatchObject({ value: 1 });
    // Invalid params never reach the module.
    expect((await admin.post('/api/v1/actions/hello.greet/run', { params: {} })).status).toBe(400);
  });

  it('serves widget data from the provider', async () => {
    const r = await admin.post('/api/v1/widgets/hello.greeting/data', {
      widgetId: 'w1',
      options: { name: 'Linus' },
    });
    expect(r.body.data).toMatchObject({
      text: 'Hello, Linus!',
      count: 1,
      lastName: 'Ada',
      gadgets: 0,
    });
  });

  it('acts on devices it may read', async () => {
    const d = await admin.post('/api/v1/devices', {
      name: 'Lamp',
      address: '10.0.0.7',
      typeId: 'hello.gadget',
      fields: { color: 'red' },
    });
    expect(d.status).toBe(200);
    // Its subscription to core device.* events saw the new device.
    await until(
      async () =>
        (
          await q<{ value: number }>(
            `SELECT value FROM core.module_kv WHERE module_id = 'hello' AND key = 'deviceEvents'`,
          )
        )[0]?.value === 1,
      'device event',
    );
    const r = await admin.post('/api/v1/actions/hello.inspect/run', {
      target: `device:${d.body.id}`,
    });
    expect(r.body).toMatchObject({ status: 'ok', message: 'Lamp (hello.gadget) at 10.0.0.7.' });
  });

  it('adds a section with data to device pages', async () => {
    expect((await admin.get('/api/v1/device-sections')).body.items).toEqual([
      expect.objectContaining({
        key: 'hello.hello',
        element: 'colony-hello-device',
        provider: 'device',
      }),
    ]);
    const lamp = (await admin.get('/api/v1/devices')).body.items[0] as { id: number };
    const r = await admin.get(`/api/v1/device-sections/hello.hello/data?deviceId=${lamp.id}`);
    expect(r.body).toEqual({ data: { greeting: 'Hello', greetings: 1 } });
    // context.load(params): short strings only.
    const load = async (params: string) =>
      (
        await admin.get(
          `/api/v1/device-sections/hello.hello/data?deviceId=${lamp.id}&params=${encodeURIComponent(params)}`,
        )
      ).status;
    expect(await load('{"range":"7d"}')).toBe(200);
    for (const bad of ['nope', '[]', '{"range":7}', '{"a b":"c"}', `{"a":"${'x'.repeat(301)}"}`])
      expect(await load(bad)).toBe(400);
    expect(
      (await admin.get('/api/v1/device-sections/hello.hello/data?deviceId=999999')).status,
    ).toBe(404);
    expect(
      (await admin.get(`/api/v1/device-sections/hello.nope/data?deviceId=${lamp.id}`)).status,
    ).toBe(404);
  });

  it('answers settings lookups (x-colony-lookup)', async () => {
    const r = await admin.get('/api/v1/lookups/hello.greeted?q=ad');
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ label: 'Ada', value: { name: 'Ada' } })]),
    );
    expect((await admin.get('/api/v1/lookups/hello.greeted?q=a')).body.items).toEqual([]);
    expect((await admin.get('/api/v1/lookups/hello.nope?q=ada')).status).toBe(404);
  });

  it('contributes search results', async () => {
    const r = await admin.get('/api/v1/search?q=ad');
    expect(r.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'module',
          title: 'Greet Ada again',
          actionId: 'hello.greet',
          params: { name: 'Ada' },
        }),
      ]),
    );
  });

  it('runs a durable job with progress', async () => {
    const id = await hub().jobs.enqueue('module.hello.tally', null, { title: 'Tally' });
    const job = await until(async () => {
      const j = await hub().jobs.get(id);
      return j?.state === 'completed' || j?.state === 'failed' ? j : undefined;
    }, 'job');
    expect(job).toMatchObject({ state: 'completed', progress: 1, result: { names: 1 } });
  });

  it('keeps write-only settings secret and reacts to changes', async () => {
    const put = await admin.req('PUT', '/api/v1/modules/hello/settings', {
      greeting: 'Hi',
      statusUrl: `${base}/health`,
      apiToken: TOKEN,
    });
    expect(put.status).toBe(200);
    const view = await admin.get('/api/v1/modules/hello');
    expect(JSON.stringify(view.body)).not.toContain(TOKEN);
    expect(view.body.secretSettings).toEqual({ apiToken: true });
    // settings.onChange → http.fetch with the token → up.
    const widget = await admin.post('/api/v1/widgets/hello.greeting/data', { widgetId: 'w1' });
    expect(widget.body.data.text).toBe('Hi, world!');
    await until(async () => (await hub().status.get('module:hello'))?.state === 'up', 'up');

    // PUT replaces the settings; only write-only fields keep their value when left out.
    await admin.req('PUT', '/api/v1/modules/hello/settings', {
      greeting: 'Hi',
      statusUrl: `${base}/health`,
      apiToken: 'wrong',
    });
    const s = await until(async () => {
      const st = await hub().status.get('module:hello');
      return st?.state === 'degraded' ? st : undefined;
    }, 'degraded');
    expect(s.reason).toBe('Status URL answered 401');
  });

  it('tests integrations through its own http access', async () => {
    const c = hub().contributions;
    expect(await c.testIntegration('hello.endpoint', { url: `${base}/open` }, {})).toMatchObject({
      state: 'up',
    });
    expect(await c.testIntegration('hello.endpoint', { url: `${base}/health` }, {})).toMatchObject({
      state: 'down',
      reason: 'HTTP 401',
    });
    // Not in permissions.network: refused by the core, not by the module.
    expect(
      await c.testIntegration('hello.endpoint', { url: 'http://192.0.2.1/' }, {}),
    ).toMatchObject({
      state: 'down',
      reason: expect.stringMatching(/may not connect/),
    });
  });

  it('provides a service another module consumes', async () => {
    const client = makePackage(
      testManifest({
        id: 'greeter-client',
        name: 'Greeter client',
        consumes: ['hello-greeter@1'],
        permissions: { actions: true },
        actions: [{ id: 'call', name: 'Call hello', target: 'none' }],
      }),
      {
        'backend.js': `export default { actions: { async call(t, p, { sdk }) {
          return { ok: true, data: await sdk.services.call('hello-greeter@1', 'greet', { name: 'Client' }) };
        } } };`,
      },
    );
    const up = await admin.req('POST', '/api/v1/modules/upload?approve=1', Buffer.from(client), {
      'content-type': 'application/zip',
    });
    expect(up.body).toMatchObject({ state: 'enabled' });
    const r = await admin.post('/api/v1/actions/greeter-client.call/run', {});
    expect(r.body).toMatchObject({ status: 'ok', data: { count: 2 } });
  });

  it('asks for confirmation, then notifies', async () => {
    const first = await admin.post('/api/v1/actions/hello.reset/run', {});
    expect(first.body).toMatchObject({ status: 'confirm' });
    const r = await admin.post('/api/v1/actions/hello.reset/run', {
      confirmToken: first.body.token,
    });
    expect(r.body).toMatchObject({ status: 'ok', message: 'Removed 2 greetings.' });
    const sent = await searchActivity(t.deps.db, { action: 'notification.sent' });
    expect(sent.items[0]).toMatchObject({
      actorType: 'module',
      actorId: 'module:hello',
      details: { title: 'Hello greetings were reset' },
    });
  });

  it('logs through sdk.log and cleans up on uninstall', async () => {
    const logs = await admin.get('/api/v1/modules/hello/logs');
    expect(logs.body.items.map((l: { message: string }) => l.message)).toEqual(
      expect.arrayContaining(['installed', 'enabled']),
    );
    await admin.req('DELETE', '/api/v1/modules/greeter-client');
    const del = await admin.req('DELETE', '/api/v1/modules/hello');
    expect(del.status, JSON.stringify(del.body)).toBeLessThan(300);
    // onUninstall deleted its secret; the core dropped the rest.
    expect(await q(`SELECT 1 FROM core.secrets WHERE owner = 'module:hello'`)).toHaveLength(0);
    expect(
      await q(`SELECT 1 FROM information_schema.schemata WHERE schema_name = 'mod_hello'`),
    ).toHaveLength(0);
  });
});
