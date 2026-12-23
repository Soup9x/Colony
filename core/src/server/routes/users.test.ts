import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const PASSWORD = 'correct horse battery';

/** Writes a viewer may make: only to their own account. */
const SELF_SERVICE = new Set([
  'POST /api/v1/auth/login',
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

  it('deletes viewers only, never the admin', async () => {
    const list = await admin.get('/api/v1/users');
    const me = list.body.items.find((u: { role: string }) => u.role === 'admin');
    expect((await admin.req('DELETE', `/api/v1/users/${me.id}`)).status).toBe(404);
    expect((await admin.req('DELETE', `/api/v1/users/${viewerId}`)).status).toBe(204);
    expect((await admin.get('/api/v1/users')).body.items).toHaveLength(1);
  });
});
