import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const PASSWORD = 'correct horse battery';
const item = (id: string) => ({
  id,
  kind: 'section',
  title: id,
  layout: { lg: { x: 0, y: 0, w: 4, h: 2 } },
});

/** Who may see and change each board, enforced by the server (SPEC: Access). */
describe.runIf(TEST_DB_URL)('board access (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  const people: Record<string, { c: TestClient; id: string }> = {};
  type B = { id: number; slug: string; revision: number };
  let home: B;
  let lab: B;

  const slugs = async (c: TestClient) =>
    (await c.get('/api/v1/boards')).body.items.map((b: { slug: string }) => b.slug);
  const share = async (b: B, restricted: boolean, grants: Record<string, 'view' | 'edit'> = {}) => {
    const r = await admin.req('PUT', `/api/v1/boards/${b.id}/access`, {
      restricted,
      grants: Object.entries(grants).map(([n, level]) => ({ userId: people[n]!.id, level })),
    });
    expect(r.status).toBe(200);
    return r.body;
  };
  const revision = async (b: B) =>
    (await admin.get(`/api/v1/boards/${b.id}`)).body.revision as number;

  beforeAll(async () => {
    t = await createTestApp();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: PASSWORD,
    });
    for (const username of ['vera', 'eddy']) {
      const r = await admin.post('/api/v1/users', { username });
      const c = new TestClient(t.app);
      await c.post('/api/v1/auth/login', { username, password: r.body.password });
      await c.post('/api/v1/auth/password', {
        currentPassword: r.body.password,
        newPassword: PASSWORD,
      });
      people[username] = { c, id: r.body.user.id };
    }
    home = (await admin.get('/api/v1/boards/home')).body as B;
    lab = (await admin.post('/api/v1/boards', { name: 'Lab' })).body as B;
  }, 60_000);
  afterAll(async () => t?.close());

  it('starts as before: everyone signed in sees every board, only admins edit', async () => {
    const vera = people.vera!.c;
    expect(await slugs(vera)).toEqual(['home', 'lab']);
    const doc = (await vera.get('/api/v1/boards/lab')).body;
    expect(doc).toMatchObject({ restricted: false, canEdit: false });
    expect((await admin.get('/api/v1/boards/lab')).body.canEdit).toBe(true);
    expect((await vera.patch(`/api/v1/boards/${lab.id}`, { name: 'X' })).status).toBe(403);
    // Only admins look at or change who has access.
    expect((await vera.get(`/api/v1/boards/${lab.id}/access`)).status).toBe(403);
    expect((await admin.get(`/api/v1/boards/${lab.id}/access`)).body.users).toEqual([
      { id: people.eddy!.id, username: 'eddy', level: null },
      { id: people.vera!.id, username: 'vera', level: null },
    ]);
  });

  it('hides a restricted board everywhere, as if it did not exist', async () => {
    const r = await admin.req('PUT', `/api/v1/boards/${lab.id}/content`, {
      revision: await revision(lab),
      items: [item('s1')],
    });
    expect(r.status).toBe(200);
    await share(lab, true, { eddy: 'view' });
    const vera = people.vera!.c;
    expect(await slugs(vera)).toEqual(['home']);
    expect(await slugs(people.eddy!.c)).toEqual(['home', 'lab']);
    expect(await slugs(admin)).toEqual(['home', 'lab']);
    const missing = await vera.get('/api/v1/boards/nope');
    for (const ref of ['lab', lab.id]) {
      const hidden = await vera.get(`/api/v1/boards/${ref}`);
      expect(hidden.status).toBe(404);
      expect(hidden.body.error).toBe(missing.body.error);
    }
    expect((await vera.get('/api/v1/search?q=lab')).body.items).toEqual([]);
    expect((await people.eddy!.c.get('/api/v1/search?q=lab')).body.items).toHaveLength(1);
    expect((await vera.get(`/api/v1/widget-items/${lab.id}/s1/data`)).status).toBe(404);
    // Changing one answers the same as changing a board that isn't there.
    const writes = [lab.id, 9999].map((id) => vera.patch(`/api/v1/boards/${id}`, { name: 'X' }));
    for (const w of await Promise.all(writes)) expect(w.status).toBe(403);
  });

  it('lets an editor change the content and look, and nothing that decides who sees it', async () => {
    await share(lab, true, { eddy: 'edit' });
    const eddy = people.eddy!.c;
    const url = `/api/v1/boards/${lab.id}`;
    const saved = await eddy.req('PUT', `${url}/content`, {
      revision: await revision(lab),
      items: [item('s1'), { ...item('s2'), layout: { lg: { x: 4, y: 0, w: 4, h: 2 } } }],
    });
    expect(saved).toMatchObject({ status: 200, body: { canEdit: true } });
    expect((await eddy.patch(url, { name: 'Lab 2', options: { clock: true } })).status).toBe(200);
    const history = await eddy.get(`${url}/revisions`);
    expect(history.status).toBe(200);
    expect(
      (await eddy.post(`${url}/revisions/${history.body.items[1].revision}/restore`)).status,
    ).toBe(200);

    for (const body of [
      { public: true },
      { isDefault: true },
      { slug: 'mine' },
      { customCss: 'body{}' },
      { name: 'Y', public: true },
    ])
      expect((await eddy.patch(url, body)).body.error).toBe('board_admin_only');
    expect((await admin.get(url)).body).toMatchObject({ name: 'Lab 2', public: false });
    expect((await eddy.req('PUT', `${url}/access`, { restricted: false, grants: [] })).status).toBe(
      403,
    );
    expect((await eddy.req('DELETE', url)).status).toBe(403);
    expect((await eddy.post(`${url}/duplicate`)).status).toBe(403);
    expect((await eddy.post('/api/v1/boards', { name: 'New' })).status).toBe(403);
    // Another board stays read-only, also as the target of a copy.
    expect(
      (await eddy.req('PUT', `/api/v1/boards/${home.id}/content`, { revision: 1, items: [] }))
        .status,
    ).toBe(403);
    expect((await eddy.post(`${url}/copy-items`, { to: home.id, itemIds: ['s1'] })).status).toBe(
      403,
    );
    expect((await eddy.post(`${url}/copy-items`, { to: lab.id, itemIds: ['s1'] })).status).toBe(
      200,
    );
  });

  it("gives editors the widget editor's lists, without integration settings", async () => {
    expect((await people.eddy!.c.get('/api/v1/integration-choices')).status).toBe(200);
    expect((await people.eddy!.c.get('/api/v1/integrations')).status).toBe(403);
    expect((await people.vera!.c.get('/api/v1/integration-choices')).status).toBe(403);
    expect((await people.vera!.c.get('/api/v1/lookups/a.b')).status).toBe(403);
  });

  it('keeps a copy as closed as the original', async () => {
    const copy = (await admin.post(`/api/v1/boards/${lab.id}/duplicate`)).body as B;
    expect(copy).toMatchObject({ restricted: true });
    expect((await people.vera!.c.get(`/api/v1/boards/${copy.id}`)).status).toBe(404);
    expect((await people.eddy!.c.get(`/api/v1/boards/${copy.id}`)).body.canEdit).toBe(true);
    await admin.req('DELETE', `/api/v1/boards/${copy.id}`);
  });

  it('exports that a board is restricted, and an import never opens one', async () => {
    const yaml = String(
      (
        await t.app.inject({
          url: '/api/v1/export',
          headers: { host: 'colony.test', cookie: admin.cookie },
        })
      ).body,
    );
    expect(yaml).toContain('restricted: true');
    await t.deps.hub.configIO.import(yaml.replace('restricted: true', 'restricted: false'), true, {
      actorType: 'user',
      actorId: '00000000-0000-4000-8000-000000000000',
    });
    expect((await people.vera!.c.get('/api/v1/boards/lab')).status).toBe(404);
    expect((await people.eddy!.c.get('/api/v1/boards/lab')).status).toBe(200);
  });

  it('opens on the first board someone may see when the default is not for them', async () => {
    const vera = people.vera!.c;
    await share(home, true);
    expect((await vera.get('/api/v1/boards/default')).body.error).toBe('board_none');
    await share(lab, false);
    expect((await vera.get('/api/v1/boards/default')).body.slug).toBe('lab');
    expect((await admin.get('/api/v1/boards/default')).body.slug).toBe('home');
    await share(home, false);
  });

  it('a public board stays public: kiosks and everyone signed in see it, restricted or not', async () => {
    await share(lab, true);
    await admin.patch(`/api/v1/boards/${lab.id}`, { public: true });
    expect((await new TestClient(t.app).get('/api/v1/kiosk/lab')).status).toBe(200);
    expect((await people.vera!.c.get('/api/v1/boards/lab')).body.canEdit).toBe(false);
    await admin.patch(`/api/v1/boards/${lab.id}`, { public: false });
    expect((await new TestClient(t.app).get('/api/v1/kiosk/lab')).status).toBe(404);
    expect((await people.vera!.c.get('/api/v1/boards/lab')).status).toBe(404);
  });

  it('the live socket follows only boards the user may see, and loses them at once', async () => {
    const connect = async (c: TestClient) => {
      const ws = await t.app.injectWS('/api/v1/live', {
        headers: { host: 'colony.test', origin: 'http://colony.test', cookie: c.cookie },
      });
      const seen: Record<string, unknown>[] = [];
      ws.on('message', (m: Buffer) => seen.push(JSON.parse(String(m)) as Record<string, unknown>));
      const until = async (pred: (m: Record<string, unknown>) => boolean) => {
        for (let i = 0; i < 60 && !seen.some(pred); i++)
          await new Promise((r) => setTimeout(r, 50));
        return seen.find(pred);
      };
      return { ws, seen, until };
    };
    const topic = `board:${lab.id}`;
    const denied = (m: Record<string, unknown>) => m.topic === topic && m.error === 'forbidden';
    const sub = JSON.stringify({ type: 'sub', topics: [topic, `widget:${lab.id}:s1`] });

    await share(lab, true, { eddy: 'view' });
    const vera = await connect(people.vera!.c);
    const eddy = await connect(people.eddy!.c);
    vera.ws.send(sub);
    eddy.ws.send(sub);
    expect(await vera.until(denied)).toBeTruthy();
    // Following: he hears of the next change.
    expect(await eddy.until((m) => m.topic === `widget:${lab.id}:s1`)).toBeTruthy();
    await admin.patch(`/api/v1/boards/${lab.id}`, { name: 'Lab 3' });
    expect(await eddy.until((m) => m.topic === topic && m.status === 'ok')).toBeTruthy();
    expect(eddy.seen.some(denied)).toBe(false);
    await share(lab, true);
    expect(await eddy.until(denied)).toBeTruthy();
    vera.ws.terminate();
    eddy.ws.terminate();

    // An admin who stops being one.
    const { id } = people.vera!;
    await admin.patch(`/api/v1/users/${id}`, { role: 'admin' });
    const was = await connect(people.vera!.c);
    was.ws.send(sub);
    expect(await was.until((m) => m.topic === `widget:${lab.id}:s1`)).toBeTruthy();
    expect(was.seen.some(denied)).toBe(false);
    await admin.patch(`/api/v1/users/${id}`, { role: 'viewer' });
    expect(await was.until(denied)).toBeTruthy();
    was.ws.terminate();
  });

  it('refuses access for accounts that are gone, and forgets it with the account', async () => {
    const gone = await admin.req('PUT', `/api/v1/boards/${lab.id}/access`, {
      restricted: true,
      grants: [{ userId: '00000000-0000-4000-8000-000000000000', level: 'view' }],
    });
    expect(gone.body.error).toBe('board_invalid');
    await share(lab, true, { eddy: 'edit' });
    await admin.req('DELETE', `/api/v1/users/${people.eddy!.id}`);
    expect((await admin.get(`/api/v1/boards/${lab.id}/access`)).body.users).toHaveLength(1);
  });
});
