import { generate } from 'otplib';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../auth/passwords.js';
import { activityLog, meta, users } from '../../db/schema/index.js';
import { unwrapMasterKey } from '../../secrets/secretBox.js';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const PASSWORD = 'correct horse battery';

/** A TOTP code for a time step other than "now", so replay protection doesn't interfere. */
const totpAt = (secret: string, offsetSteps = 0) =>
  generate({ secret, epoch: Math.floor(Date.now() / 1000) + offsetSteps * 30 });

describe.runIf(TEST_DB_URL)('auth + setup API (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let totpSecret = '';
  let backupCodes: string[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    admin = new TestClient(t.app);
  });
  afterAll(async () => t?.close());

  describe('first-run setup', () => {
    it('reports setup as pending', async () => {
      const r = await admin.get('/api/v1/setup/status');
      expect(r.body).toEqual({ setupComplete: false, wizardComplete: false });
    });

    it('rejects a wrong setup code and a weak password', async () => {
      expect(
        (await admin.post('/api/v1/setup/verify-code', { code: 'AAAA-AAAA-AAAA' })).status,
      ).toBe(401);
      const weak = await admin.post('/api/v1/setup/admin', {
        code: t.setupCode,
        username: 'admin',
        password: 'short',
      });
      expect(weak.status).toBe(400);
      expect(weak.body.error).toBe('weak_password');
    });

    it('blocks cross-site requests even on public routes', async () => {
      const r = await admin.post(
        '/api/v1/setup/verify-code',
        { code: t.setupCode },
        { origin: 'http://evil.test' },
      );
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('bad_origin');
    });

    it('creates the admin with the setup code and signs them in', async () => {
      expect(
        (await admin.post('/api/v1/setup/verify-code', { code: t.setupCode.toLowerCase() })).status,
      ).toBe(200);
      const r = await admin.post('/api/v1/setup/admin', {
        code: t.setupCode,
        username: 'Admin',
        password: PASSWORD,
      });
      expect(r.status).toBe(200);
      expect(r.body.user).toMatchObject({
        username: 'admin',
        role: 'admin',
        twoFactorEnabled: false,
      });
      expect(r.body.user.passwordHash).toBeUndefined();
      expect(admin.cookie).toMatch(/^colony_sid=/);
      expect((await admin.get('/api/v1/auth/me')).body.state).toBe('ok');
    });

    it('expires the setup code, so nobody can create a second admin', async () => {
      const intruder = new TestClient(t.app);
      const r = await intruder.post('/api/v1/setup/admin', {
        code: t.setupCode,
        username: 'mallory',
        password: PASSWORD,
      });
      expect(r.status).toBe(401);
      expect((await intruder.get('/api/v1/setup/status')).body.setupComplete).toBe(true);
    });

    it('issues a recovery kit whose code really unlocks the master key', async () => {
      const r = await admin.post('/api/v1/setup/recovery-kit');
      expect(r.status).toBe(200);
      expect(r.body.masterKey).toBe(t.deps.masterKey.toString('base64'));
      const [row] = await t.deps.db
        .select()
        .from(meta)
        .where(eq(meta.key, 'recovery_wrapped_master_key'));
      expect(
        unwrapMasterKey(row!.value as string, r.body.recoveryCode).equals(t.deps.masterKey),
      ).toBe(true);
    });

    it('needs the CSRF token for signed-in writes', async () => {
      const csrf = admin.csrf;
      admin.csrf = '';
      const r = await admin.post('/api/v1/setup/finish', { starterBoard: 'empty' });
      admin.csrf = csrf;
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('bad_csrf');
    });

    it('finishes the wizard, after which the recovery kit endpoint closes', async () => {
      expect((await admin.post('/api/v1/setup/finish', { starterBoard: 'empty' })).status).toBe(
        200,
      );
      expect((await admin.get('/api/v1/setup/status')).body.wizardComplete).toBe(true);
      expect((await admin.post('/api/v1/setup/recovery-kit')).status).toBe(409);
    });
  });

  describe('sign-in', () => {
    it('rejects bad passwords and rate-limits after 5 failures', async () => {
      const c = new TestClient(t.app);
      for (let i = 0; i < 5; i++) {
        expect(
          (await c.post('/api/v1/auth/login', { username: 'admin', password: 'nope-nope-nope' }))
            .status,
        ).toBe(401);
      }
      const locked = await c.post('/api/v1/auth/login', { username: 'admin', password: PASSWORD });
      expect(locked.status).toBe(429);
      expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
      t.deps.limiters.login.reset('127.0.0.1|admin');
    });

    it('does not reveal whether a username exists', async () => {
      const c = new TestClient(t.app);
      const r = await c.post('/api/v1/auth/login', { username: 'ghost', password: PASSWORD });
      expect(r.status).toBe(401);
      expect(r.body.error).toBe('invalid_credentials');
    });

    it('signs in, and signs out', async () => {
      const c = new TestClient(t.app);
      const r = await c.post('/api/v1/auth/login', { username: 'ADMIN', password: PASSWORD });
      expect(r.status).toBe(200);
      expect(r.body.state).toBe('ok');
      expect((await c.post('/api/v1/auth/logout')).status).toBe(200);
      expect((await c.get('/api/v1/auth/me')).status).toBe(401);
    });

    it('logs sign-ins to the activity log', async () => {
      const rows = await t.deps.db
        .select()
        .from(activityLog)
        .where(eq(activityLog.action, 'auth.login'));
      expect(rows.some((r) => r.result === 'ok')).toBe(true);
      expect(rows.some((r) => r.result === 'denied')).toBe(true);
    });
  });

  describe('two-factor (TOTP)', () => {
    it('enrolls from settings and returns 10 backup codes', async () => {
      const setup = await admin.post('/api/v1/auth/2fa/setup');
      expect(setup.status).toBe(200);
      totpSecret = setup.body.secret;
      expect(setup.body.uri).toMatch(/^otpauth:\/\/totp\//);
      expect((await admin.post('/api/v1/auth/2fa/enable', { code: '000000' })).status).toBe(401);
      const r = await admin.post('/api/v1/auth/2fa/enable', { code: await totpAt(totpSecret, -1) });
      expect(r.status).toBe(200);
      backupCodes = r.body.backupCodes;
      expect(backupCodes).toHaveLength(10);
      const [u] = await t.deps.db.select().from(users).where(eq(users.username, 'admin'));
      expect(u!.totpSecret).toMatch(/^v1:/); // sealed, not plaintext
      expect(u!.totpSecret).not.toContain(totpSecret);
    });

    it('requires the code at sign-in before anything else works', async () => {
      const c = new TestClient(t.app);
      const r = await c.post('/api/v1/auth/login', { username: 'admin', password: PASSWORD });
      expect(r.body.state).toBe('mfa_required');
      const blocked = await c.get('/api/v1/settings');
      expect(blocked.status).toBe(403);
      expect(blocked.body.error).toBe('mfa_required');
      expect((await c.post('/api/v1/auth/2fa/verify', { code: '123456' })).status).toBe(401);
      const ok = await c.post('/api/v1/auth/2fa/verify', { code: await totpAt(totpSecret, 0) });
      expect(ok.body.state).toBe('ok');
      expect((await c.get('/api/v1/settings')).status).toBe(200);
    });

    it('rejects a replayed code', async () => {
      const c = new TestClient(t.app);
      await c.post('/api/v1/auth/login', { username: 'admin', password: PASSWORD });
      expect(
        (await c.post('/api/v1/auth/2fa/verify', { code: await totpAt(totpSecret, 0) })).status,
      ).toBe(401);
    });

    it('accepts each backup code exactly once', async () => {
      const c = new TestClient(t.app);
      await c.post('/api/v1/auth/login', { username: 'admin', password: PASSWORD });
      expect((await c.post('/api/v1/auth/2fa/verify', { code: backupCodes[0] })).body.state).toBe(
        'ok',
      );
      const d = new TestClient(t.app);
      await d.post('/api/v1/auth/login', { username: 'admin', password: PASSWORD });
      expect((await d.post('/api/v1/auth/2fa/verify', { code: backupCodes[0] })).status).toBe(401);
    });
  });

  describe('admin settings and roles', () => {
    let viewer: TestClient;

    beforeAll(async () => {
      await t.deps.db.insert(users).values({
        username: 'viewer',
        passwordHash: await hashPassword(PASSWORD),
        role: 'viewer',
      });
      viewer = new TestClient(t.app);
      await viewer.post('/api/v1/auth/login', { username: 'viewer', password: PASSWORD });
    });

    it('validates settings and lets only the admin change them', async () => {
      expect((await admin.patch('/api/v1/settings', { timezone: 'Mars/Olympus' })).status).toBe(
        400,
      );
      expect((await admin.patch('/api/v1/settings', { bogus: 1 })).status).toBe(400);
      const ok = await admin.patch('/api/v1/settings', {
        timezone: 'Europe/Berlin',
        timeFormat: '12h',
      });
      expect(ok.body).toMatchObject({ timezone: 'Europe/Berlin', timeFormat: '12h' });
      expect((await viewer.patch('/api/v1/settings', { timeFormat: '24h' })).status).toBe(403);
      expect((await viewer.get('/api/v1/settings')).body.timezone).toBe('Europe/Berlin');
    });

    it('require2fa forces enrollment for users without 2FA', async () => {
      await admin.patch('/api/v1/settings', { require2fa: true });
      const me = await viewer.get('/api/v1/auth/me');
      expect(me.body.state).toBe('mfa_enroll');
      expect((await viewer.get('/api/v1/settings')).body.error).toBe('mfa_enroll');
      expect((await viewer.post('/api/v1/auth/2fa/setup')).status).toBe(200);
      // And 2FA can't be switched off while it's required.
      const off = await admin.post('/api/v1/auth/2fa/disable', { password: PASSWORD });
      expect(off.body.error).toBe('required');
      await admin.patch('/api/v1/settings', { require2fa: false });
    });
  });

  describe('password change', () => {
    it('checks the current password, enforces length, and signs out other sessions', async () => {
      const other = new TestClient(t.app);
      await other.post('/api/v1/auth/login', { username: 'viewer', password: PASSWORD });
      const viewer = new TestClient(t.app);
      await viewer.post('/api/v1/auth/login', { username: 'viewer', password: PASSWORD });

      expect(
        (
          await viewer.post('/api/v1/auth/password', {
            currentPassword: 'wrong',
            newPassword: 'x'.repeat(12),
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await viewer.post('/api/v1/auth/password', {
            currentPassword: PASSWORD,
            newPassword: 'short',
          })
        ).status,
      ).toBe(400);
      const ok = await viewer.post('/api/v1/auth/password', {
        currentPassword: PASSWORD,
        newPassword: 'a much longer password',
      });
      expect(ok.status).toBe(200);
      expect((await viewer.get('/api/v1/auth/me')).status).toBe(200);
      expect((await other.get('/api/v1/auth/me')).status).toBe(401);
    });
  });
});
