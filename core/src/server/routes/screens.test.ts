import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const PASSWORD = 'correct horse battery';
type Msg = { topic: string; data: Record<string, unknown> };

/** Full screen boards controlled from a phone: who sees and controls which screen. */
describe.runIf(TEST_DB_URL)('screens (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let vera: TestClient;
  let veraId: string;
  let home: { id: number };
  let secret: { id: number };
  const open: { terminate(): void }[] = [];

  const report = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    name: '',
    browser: 'Chrome',
    system: 'Windows',
    width: 1080,
    height: 1920,
    boardId: home.id,
    playlist: null,
    ...over,
  });
  /** A tab in full screen: what it was told, and a way to say what it shows. */
  const connect = async (c: TestClient | null) => {
    const ws = await t.app.injectWS('/api/v1/live', {
      headers: { host: 'colony.test', origin: 'http://colony.test', cookie: c?.cookie ?? '' },
    });
    open.push(ws);
    const told: Record<string, unknown>[] = [];
    ws.on('message', (m: Buffer) => {
      const msg = JSON.parse(String(m)) as Msg;
      if (msg.topic === 'screen') told.push(msg.data);
    });
    return {
      told,
      ws,
      say: (screen: unknown) => ws.send(JSON.stringify({ type: 'screen', screen })),
    };
  };
  const seen = async (c: TestClient) =>
    (await c.get('/api/v1/screens')).body.items as { id: string; username: string | null }[];
  const command = (c: TestClient, id: string, body: unknown) =>
    c.post(`/api/v1/screens/${id}/command`, body);

  beforeAll(async () => {
    t = await createTestApp();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: PASSWORD,
    });
    const r = await admin.post('/api/v1/users', { username: 'vera' });
    veraId = r.body.user.id;
    vera = new TestClient(t.app);
    await vera.post('/api/v1/auth/login', { username: 'vera', password: r.body.password });
    await vera.post('/api/v1/auth/password', {
      currentPassword: r.body.password,
      newPassword: PASSWORD,
    });
    home = (await admin.get('/api/v1/boards/home')).body as typeof home;
    secret = (await admin.post('/api/v1/boards', { name: 'Secret' })).body as typeof secret;
    await admin.req('PUT', `/api/v1/boards/${secret.id}/access`, { restricted: true, grants: [] });
  }, 60_000);
  afterEach(() => open.splice(0).forEach((ws) => ws.terminate()));
  afterAll(async () => t?.close());

  it('lists a screen while it is there, and tells it what to do', async () => {
    const s = await connect(admin);
    s.say(report('screen-0001', { name: 'Vert' }));
    await expect.poll(() => seen(admin)).toHaveLength(1);
    expect((await seen(admin))[0]).toMatchObject({ name: 'Vert', username: null, width: 1080 });

    expect((await command(admin, 'screen-0001', { type: 'show', boardId: secret.id })).status).toBe(
      204,
    );
    await expect.poll(() => s.told).toEqual([{ type: 'show', boardId: secret.id }]);
    expect((await command(admin, 'screen-0001', { type: 'show', boardId: 9999 })).status).toBe(404);
    expect((await command(admin, 'screen-0001', { type: 'reboot' })).status).toBe(400);

    s.say(null); // left full screen
    await expect.poll(() => seen(admin)).toEqual([]);
    const gone = await command(admin, 'screen-0001', { type: 'show', boardId: home.id });
    expect(gone).toMatchObject({ status: 404, body: { error: 'screen_not_found' } });
  });

  it('pauses only a screen that plays a playlist', async () => {
    const s = await connect(admin);
    s.say(report('screen-0002'));
    await expect.poll(() => seen(admin)).toHaveLength(1);
    expect((await command(admin, 'screen-0002', { type: 'pause' })).body.error).toBe(
      'screen_not_playing',
    );
    const playlist = { id: 1, name: 'Evening', position: 0, count: 3, paused: false };
    s.say(report('screen-0002', { playlist }));
    await expect.poll(() => seen(admin)).toMatchObject([{ playlist }]);
    expect((await command(admin, 'screen-0002', { type: 'pause' })).status).toBe(204);
    await expect.poll(() => s.told).toEqual([{ type: 'pause' }]);
  });

  it('keeps people to their own screens, and boards to those who may see them', async () => {
    const mine = await connect(admin);
    mine.say(report('screen-admin'));
    const hers = await connect(vera);
    hers.say(report('screen-vera'));
    await expect.poll(() => seen(admin)).toHaveLength(2);

    expect((await seen(vera)).map((s) => s.id)).toEqual(['screen-vera']);
    expect((await seen(admin)).find((s) => s.id === 'screen-vera')?.username).toBe('vera');
    expect((await command(vera, 'screen-admin', { type: 'rename', name: 'x' })).status).toBe(404);

    // Neither the person asking nor the one signed in on the screen may be shown a hidden board.
    const show = { type: 'show', boardId: secret.id };
    expect((await command(vera, 'screen-vera', show)).body.error).toBe('board_not_found');
    expect((await command(admin, 'screen-vera', show)).body.error).toBe('screen_board_hidden');
    expect(hers.told).toEqual([]);
    await admin.req('PUT', `/api/v1/boards/${secret.id}/access`, {
      restricted: true,
      grants: [{ userId: veraId, level: 'view' }],
    });
    expect((await command(admin, 'screen-vera', show)).status).toBe(204);
    await expect.poll(() => hers.told).toEqual([show]);
  });

  it('gives a duplicated tab its own id, and ignores screens that are signed out', async () => {
    const guest = await connect(null);
    guest.say(report('screen-guest'));
    const a = await connect(admin);
    a.say(report('screen-0003'));
    await expect.poll(() => seen(admin)).toHaveLength(1);
    const b = await connect(admin);
    b.say(report('screen-0003', { name: 'copy' }));
    await expect.poll(() => a.told).toEqual([{ type: 'new-id' }]);
    a.say(report('screen-0004'));
    await expect
      .poll(async () => (await seen(admin)).map((s) => s.id).sort())
      .toEqual(['screen-0003', 'screen-0004']);
  });
});
