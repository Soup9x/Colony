import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { users } from '../../db/schema/index.js';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const PASSWORD = 'correct horse battery';

/** Writes a viewer may make: only to their own account. */
const SELF_SERVICE = new Set([
  // What their own full screen boards show (screens.test.ts).
  'POST /api/v1/screens/:id/command',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/access',
  'POST /api/v1/auth/directory',
  'POST /api/v1/auth/logout',
  'POST /api/v1/auth/active',
  'DELETE /api/v1/auth/sessions/:id',
  'POST /api/v1/auth/sessions/end-others',
  'POST /api/v1/auth/2fa/verify',
  'POST /api/v1/auth/password',
  'POST /api/v1/auth/2fa/setup',
  'POST /api/v1/auth/2fa/enable',
  'POST /api/v1/auth/2fa/disable',
  'POST /api/v1/auth/2fa/backup-codes',
  'POST /api/v1/auth/passkeys/options',
  'POST /api/v1/auth/passkeys',
  'DELETE /api/v1/auth/passkeys/:id',
  'POST /api/v1/auth/2fa/passkey/options',
  'POST /api/v1/auth/2fa/passkey/verify',
  'POST /api/v1/setup/verify-code',
  'POST /api/v1/setup/admin',
]);

describe.runIf(TEST_DB_URL)('viewer accounts', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let viewer: TestClient;
  let viewerId = '';

  beforeAll(async () => {
    t = await createTestApp();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: PASSWORD,
    });
  });
  afterAll(() => t?.close());

  it('creates a viewer with a one-time password that must be changed', async () => {
    const r = await admin.post('/api/v1/users', { username: 'Wall' });
    expect(r.status).toBe(201);
    expect(r.body.user).toMatchObject({
      username: 'wall',
      role: 'viewer',
      mustChangePassword: true,
    });
    expect(r.body.password).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
    viewerId = r.body.user.id;
    expect((await admin.post('/api/v1/users', { username: 'wall' })).body.error).toBe(
      'user_exists',
    );

    viewer = new TestClient(t.app);
    const login = await viewer.post('/api/v1/auth/login', {
      username: 'wall',
      password: r.body.password,
    });
    expect(login.body.state).toBe('password_change');
    // Not fully signed in until the password is changed.
    expect((await viewer.get('/api/v1/boards')).status).toBe(403);
    const changed = await viewer.post('/api/v1/auth/password', {
      currentPassword: r.body.password,
      newPassword: PASSWORD,
    });
    expect(changed.status).toBeLessThan(300);
    expect((await viewer.get('/api/v1/boards')).status).toBe(200);
  });

  it("can read but can't change anything: every other write route answers 403", async () => {
    const routes = t.app.colonyRoutes.filter(
      (r) =>
        r.url.startsWith('/api/') &&
        r.access !== 'token' &&
        !['GET', 'HEAD', 'OPTIONS'].includes(r.method) &&
        !SELF_SERVICE.has(`${r.method} ${r.url}`),
    );
    expect(routes.length).toBeGreaterThan(30);
    const refused: string[] = [];
    for (const r of routes) {
      const url = r.url
        .replace(/:id\b/g, '00000000-0000-4000-8000-000000000000')
        // Well-formed, so that it's the permission check that answers.
        .replace(/:key\b/g, 'docker.restart')
        .replace(/:[a-zA-Z]+/g, '1');
      const res = await viewer.req(r.method as 'POST', url, {});
      if (res.status !== 403) refused.push(`${r.method} ${r.url} → ${res.status}`);
    }
    expect(refused).toEqual([]);
    // Admin-only reads too.
    for (const url of [
      '/api/v1/users',
      '/api/v1/modules',
      '/api/v1/integrations',
      '/api/v1/activity',
    ])
      expect((await viewer.get(url)).status, url).toBe(403);
  });

  it('resets a password: new one-time password, signed out everywhere', async () => {
    const r = await admin.post(`/api/v1/users/${viewerId}/reset-password`);
    expect(r.body.user.mustChangePassword).toBe(true);
    expect((await viewer.get('/api/v1/boards')).status).toBe(401);
    const old = new TestClient(t.app);
    expect(
      (await old.post('/api/v1/auth/login', { username: 'wall', password: PASSWORD })).status,
    ).toBe(401);
  });

  it("doesn't let an admin remove, reset or demote themselves", async () => {
    const me = (await admin.get('/api/v1/users')).body.items.find(
      (u: { role: string }) => u.role === 'admin',
    );
    for (const r of [
      await admin.req('DELETE', `/api/v1/users/${me.id}`),
      await admin.patch(`/api/v1/users/${me.id}`, { role: 'viewer' }),
      await admin.post(`/api/v1/users/${me.id}/reset-password`),
    ])
      expect(r).toMatchObject({ status: 409, body: { error: 'user_self' } });
  });

  it('deletes a viewer', async () => {
    expect((await admin.req('DELETE', `/api/v1/users/${viewerId}`)).status).toBe(204);
    expect((await admin.req('DELETE', `/api/v1/users/${viewerId}`)).status).toBe(404);
    expect((await admin.get('/api/v1/users')).body.items).toHaveLength(1);
  });
});

describe.runIf(TEST_DB_URL)('several admins', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let ann: TestClient;
  let bob: TestClient;
  let annId = '';
  let bobId = '';

  /** Create an account and sign it in with a password of its own. */
  async function join(username: string, role: string) {
    const r = await ann.post('/api/v1/users', { username, role });
    expect(r.body.user.role).toBe(role);
    const c = new TestClient(t.app);
    await c.post('/api/v1/auth/login', { username, password: r.body.password });
    await c.post('/api/v1/auth/password', {
      currentPassword: r.body.password,
      newPassword: PASSWORD,
    });
    return { client: c, id: r.body.user.id as string };
  }

  beforeAll(async () => {
    t = await createTestApp();
    ann = new TestClient(t.app);
    const r = await ann.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'ann',
      password: PASSWORD,
    });
    annId = r.body.user.id;
  });
  afterAll(() => t?.close());

  it('adds an admin, who can do what the first one can', async () => {
    ({ client: bob, id: bobId } = await join('bob', 'admin'));
    expect((await bob.get('/api/v1/users')).body.items).toHaveLength(2);
    expect((await bob.post('/api/v1/boards', { name: 'Bobs' })).status).toBe(200);
  });

  it('demotes at once, and takes the API keys along', async () => {
    const { token } = (await bob.post('/api/v1/api-keys', { name: 'k', scopes: ['read'] })).body;
    const withKey = () =>
      t.app.inject({ url: '/api/v1/boards', headers: { authorization: `Bearer ${token}` } });
    expect((await withKey()).statusCode).toBe(200);
    expect((await ann.patch(`/api/v1/users/${bobId}`, { role: 'viewer' })).body.role).toBe(
      'viewer',
    );
    expect((await bob.get('/api/v1/users')).status).toBe(403);
    expect((await withKey()).statusCode).toBe(401);
    // And back, without signing in again.
    expect((await ann.patch(`/api/v1/users/${bobId}`, { role: 'admin' })).status).toBe(200);
    expect((await bob.get('/api/v1/users')).status).toBe(200);
    expect((await ann.patch(`/api/v1/users/${bobId}`, { role: 'owner' })).status).toBe(400);
  });

  it('two admins demoting each other at once leave one', async () => {
    for (let i = 0; i < 5; i++) {
      const rs = await Promise.all([
        ann.patch(`/api/v1/users/${bobId}`, { role: 'viewer' }),
        bob.patch(`/api/v1/users/${annId}`, { role: 'viewer' }),
      ]);
      expect(rs.map((r) => r.status).sort()).toEqual([200, 403]);
      const [winner, loser] = rs[0]!.status === 200 ? [ann, bobId] : [bob, annId];
      expect((await winner.patch(`/api/v1/users/${loser}`, { role: 'admin' })).status).toBe(200);
    }
  });

  it('keeps the last admin who has a password', async () => {
    // Bob signs in some other way: his account has no password.
    await t.deps.db.update(users).set({ passwordHash: '' }).where(eq(users.id, bobId));
    for (const r of [
      await bob.patch(`/api/v1/users/${annId}`, { role: 'viewer' }),
      await bob.req('DELETE', `/api/v1/users/${annId}`),
    ])
      expect(r).toMatchObject({ status: 409, body: { error: 'last_admin' } });
    expect((await ann.req('DELETE', `/api/v1/users/${bobId}`)).status).toBe(204);
    expect((await bob.get('/api/v1/boards')).status).toBe(401);
  });
});

describe.runIf(TEST_DB_URL)('first-run setup', () => {
  it('makes one admin when two browsers finish at the same moment', async () => {
    const t = await createTestApp();
    try {
      const rs = await Promise.all(
        ['one', 'two', 'three'].map((username) =>
          new TestClient(t.app).post('/api/v1/setup/admin', {
            code: t.setupCode,
            username,
            password: PASSWORD,
          }),
        ),
      );
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
      expect(await t.deps.db.$count(users)).toBe(1);
    } finally {
      await t.close();
    }
  });
});
