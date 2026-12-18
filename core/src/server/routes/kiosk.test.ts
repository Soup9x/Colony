import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readPackage } from '../../modules/package.js';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';
import { makePackage, testManifest } from '../../test/packages.js';

/** Phase 3.8 done-when: a kiosk board loads signed out. */
describe.runIf(TEST_DB_URL)('public kiosk boards (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let guest: TestClient;
  let home: { id: number; revision: number };
  let script = '';

  beforeAll(async () => {
    t = await createTestApp();
    await t.startHub();
    admin = new TestClient(t.app);
    guest = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: 'correct horse battery staple 9',
    });
    const manifest = testManifest({
      id: 'wall',
      widgets: [
        {
          id: 'temp',
          name: 'Temperature',
          element: 'colony-wall-temp',
          sizes: ['2x1'],
          data: { provider: 'temp', intervalSec: 60 },
        },
      ],
    });
    await t.deps.hub.modules.install(
      readPackage(
        makePackage(manifest, {
          'backend.js': 'export default { widgets: { temp: async () => ({ c: 21 }) } };',
          'frontend.js': 'export function register() {}',
        }),
      ),
      { source: 'upload', approve: true, actor: { actorType: 'system' } },
    );
    home = (await admin.get('/api/v1/boards/home')).body as typeof home;
    const put = await admin.req('PUT', `/api/v1/boards/${home.id}/content`, {
      revision: home.revision,
      items: [
        {
          id: 'w1',
          kind: 'widget',
          widget: 'wall.temp',
          options: {},
          layout: { lg: { x: 0, y: 0, w: 2, h: 1 } },
        },
      ],
    });
    expect(put.status).toBe(200);
    home.revision = put.body.revision;
    script = (await admin.get('/api/v1/widgets')).body.items[0].script;
  }, 60_000);
  afterAll(async () => t?.close());

  it("doesn't show private boards or their module code signed out", async () => {
    expect((await guest.get('/api/v1/kiosk/home')).body.error).toBe('board_not_found');
    expect((await guest.get('/api/v1/kiosk/nope')).status).toBe(404);
    expect((await guest.get(script)).status).toBe(401);
    expect((await guest.get('/api/v1/boards/home')).status).toBe(401);
  });

  it('serves a public board, its widget types, code and live data signed out', async () => {
    const r = await admin.patch(`/api/v1/boards/${home.id}`, {
      public: true,
      options: { title: 'Hallway', header: false, clock: true },
    });
    expect(r.status).toBe(200);
    const k = await guest.get('/api/v1/kiosk/home');
    expect(k.status).toBe(200);
    expect(k.body.board).toMatchObject({
      public: true,
      options: { title: 'Hallway', header: false, clock: true },
      items: [expect.objectContaining({ id: 'w1', widget: 'wall.temp' })],
    });
    expect(k.body.format).toEqual({
      timezone: 'UTC',
      timeFormat: '24h',
      dateFormat: 'YYYY-MM-DD',
      temperatureUnit: 'C',
      dataUnit: 'iec',
    });
    expect(k.body.widgets).toEqual([expect.objectContaining({ key: 'wall.temp', script })]);
    const js = await t.app.inject({ url: script, headers: { host: 'colony.test' } });
    expect(js.statusCode).toBe(200);
    expect(js.body).toContain('register');

    const ws = await t.app.injectWS('/api/v1/live', {
      headers: { host: 'colony.test', origin: 'http://colony.test' },
    });
    const seen: Record<string, unknown>[] = [];
    ws.on('message', (m: Buffer) => seen.push(JSON.parse(String(m)) as Record<string, unknown>));
    const until = async (pred: (m: Record<string, unknown>) => boolean) => {
      for (let i = 0; i < 100 && !seen.some(pred); i++) await new Promise((r) => setTimeout(r, 50));
      return seen.find(pred);
    };
    ws.send(JSON.stringify({ type: 'sub', topics: [`widget:${home.id}:w1`, `board:${home.id}`] }));
    expect(await until((m) => m.status === 'ok')).toMatchObject({ data: { c: 21 } });

    // Made private again: the kiosk loses it at once.
    await admin.patch(`/api/v1/boards/${home.id}`, { public: false });
    expect(await until((m) => m.error === 'forbidden')).toMatchObject({
      topic: `board:${home.id}`,
    });
    ws.terminate();
    expect((await guest.get('/api/v1/kiosk/home')).status).toBe(404);
  });

  it("can't do anything else signed out", async () => {
    for (const [method, url] of [
      ['PATCH', `/api/v1/boards/${home.id}`],
      ['POST', '/api/v1/actions/wall.x/run'],
      ['GET', '/api/v1/widgets'],
      ['GET', '/api/v1/search?q=a'],
    ] as const)
      expect((await guest.req(method, url, {})).status, url).toBe(401);
  });
});
