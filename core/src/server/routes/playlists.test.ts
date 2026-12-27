import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const PASSWORD = 'correct horse battery';

describe.runIf(TEST_DB_URL)('playlists (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let viewer: TestClient;
  let home: number;
  let lab: number;
  const url = '/api/v1/playlists';
  const names = async (c: TestClient) =>
    (await c.get(url)).body.items.map((p: { name: string }) => p.name);

  beforeAll(async () => {
    t = await createTestApp();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: PASSWORD,
    });
    const v = await admin.post('/api/v1/users', { username: 'vera' });
    viewer = new TestClient(t.app);
    await viewer.post('/api/v1/auth/login', { username: 'vera', password: v.body.password });
    await viewer.post('/api/v1/auth/password', {
      currentPassword: v.body.password,
      newPassword: PASSWORD,
    });
    home = (await admin.get('/api/v1/boards/home')).body.id;
    lab = (await admin.post('/api/v1/boards', { name: 'Lab' })).body.id;
  }, 60_000);
  afterAll(async () => t?.close());

  it('keeps boards in order, each with its time, and the same one twice', async () => {
    const items = [
      { boardId: lab, seconds: 30 },
      { boardId: home, seconds: 60 },
      { boardId: lab, seconds: 5 },
    ];
    const made = await admin.post(url, { name: ' Evening ', items });
    expect(made).toMatchObject({ status: 200, body: { name: 'Evening', items } });
    const changed = { name: 'Night', items: items.slice(0, 2) };
    expect((await admin.req('PUT', `${url}/${made.body.id}`, changed)).status).toBe(200);
    expect((await admin.get(url)).body.items).toEqual([{ id: made.body.id, ...changed }]);
    expect((await admin.get('/api/v1/search?q=nigh')).body.items).toContainEqual({
      kind: 'playlist',
      title: 'Night',
      href: `/play/${made.body.id}`,
    });
  });

  it('refuses what cannot be played', async () => {
    for (const items of [
      [],
      [{ boardId: home, seconds: 4 }],
      [{ boardId: home, seconds: 86_401 }],
      [{ boardId: 9999, seconds: 30 }],
    ]) {
      expect((await admin.post(url, { name: 'X', items })).status).toBe(400);
    }
    const body = { name: 'X', items: [{ boardId: home, seconds: 30 }] };
    expect(await admin.req('PUT', `${url}/9999`, body)).toMatchObject({
      status: 404,
      body: { error: 'playlist_not_found' },
    });
  });

  it('lets viewers play, not change, and never shows a board they may not see', async () => {
    const only = await admin.post(url, {
      name: 'Secret lab',
      items: [{ boardId: lab, seconds: 30 }],
    });
    expect(await names(viewer)).toEqual(['Night', 'Secret lab']);
    await admin.req('PUT', `/api/v1/boards/${lab}/access`, { restricted: true, grants: [] });
    const seen = (await viewer.get(url)).body.items;
    expect(seen).toMatchObject([{ name: 'Night', items: [{ boardId: home, seconds: 60 }] }]);
    expect((await viewer.get('/api/v1/search?q=secret')).body.items).toEqual([]);
    expect(await names(admin)).toEqual(['Night', 'Secret lab']);

    const body = { name: 'Mine', items: [{ boardId: home, seconds: 30 }] };
    expect((await viewer.post(url, body)).status).toBe(403);
    expect((await viewer.req('PUT', `${url}/${only.body.id}`, body)).status).toBe(403);
    expect((await viewer.req('DELETE', `${url}/${only.body.id}`)).status).toBe(403);
    expect((await new TestClient(t.app).get(url)).status).toBe(401);
  });

  it('goes on without a deleted board, and can be deleted itself', async () => {
    expect((await admin.req('DELETE', `/api/v1/boards/${lab}`)).status).toBe(204);
    const [night, secret] = (await admin.get(url)).body.items;
    expect(night.items).toEqual([{ boardId: home, seconds: 60 }]);
    expect(secret.items).toEqual([]);
    expect((await admin.req('DELETE', `${url}/${secret.id}`)).status).toBe(204);
    expect((await admin.req('DELETE', `${url}/${secret.id}`)).status).toBe(404);
    expect(await names(admin)).toEqual(['Night']);
  });
});
