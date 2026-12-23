import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../test/app.js';
import { TEST_DB_URL } from '../test/db.js';
import { adminNames, resetAdmin } from './resetAdmin.js';

describe.runIf(TEST_DB_URL)('reset-admin (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t?.close());

  it('does nothing before setup', async () => {
    expect(await resetAdmin(t.deps.db, 'root')).toBeNull();
  });

  it('signs out, clears 2FA, and forces a password change', async () => {
    const admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'root',
      password: 'old password 123',
    });
    await admin.post('/api/v1/auth/2fa/setup');

    const r = await resetAdmin(t.deps.db, 'Root');
    expect(r?.username).toBe('root');
    expect(r?.password).toMatch(/^([a-z2-9]{4}-){3}[a-z2-9]{4}$/);
    expect((await admin.get('/api/v1/auth/me')).status).toBe(401);

    const c = new TestClient(t.app);
    const login = await c.post('/api/v1/auth/login', { username: 'root', password: r!.password });
    expect(login.body.state).toBe('password_change');
    expect(login.body.user.twoFactorEnabled).toBe(false);
    expect((await c.get('/api/v1/settings')).status).toBe(403);
    const changed = await c.post('/api/v1/auth/password', {
      currentPassword: r!.password,
      newPassword: 'brand new password',
    });
    expect(changed.body.state).toBe('ok');
    expect((await c.get('/api/v1/settings')).status).toBe(200);

    // Only the admin who was named, and only admins.
    await c.post('/api/v1/users', { username: 'second', role: 'admin' });
    await c.post('/api/v1/users', { username: 'wall' });
    expect(await adminNames(t.deps.db)).toEqual(['root', 'second']);
    expect((await resetAdmin(t.deps.db, 'second'))?.username).toBe('second');
    expect((await c.get('/api/v1/settings')).status).toBe(200);
    expect(await resetAdmin(t.deps.db, 'wall')).toBeNull();
  });
});
