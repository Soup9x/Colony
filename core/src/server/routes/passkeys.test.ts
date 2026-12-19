import { generate } from 'otplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';
import { SoftPasskey } from '../../test/webauthn.js';

const PASSWORD = 'correct horse battery staple 9';
const LOCAL = { host: 'localhost', origin: 'http://localhost' };
const totpAt = (secret: string, offsetSteps = 0) =>
  generate({ secret, epoch: Math.floor(Date.now() / 1000) + offsetSteps * 30 });

describe.runIf(TEST_DB_URL)('passkeys as a second factor (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let secret = '';
  const local = (c: TestClient, method: string, url: string, body?: unknown) =>
    c.req(method as 'POST', url, body, LOCAL);

  beforeAll(async () => {
    t = await createTestApp();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: PASSWORD,
    });
  }, 60_000);
  afterAll(async () => t?.close());

  it('needs 2FA on, a host name and HTTPS (or localhost)', async () => {
    const off = await local(admin, 'POST', '/api/v1/auth/passkeys/options');
    expect(off.body.error).toBe('passkey_not_enabled');
    secret = (await admin.post('/api/v1/auth/2fa/setup')).body.secret;
    await admin.post('/api/v1/auth/2fa/enable', { code: await totpAt(secret, -1) });

    const ip = await admin.req('POST', '/api/v1/auth/passkeys/options', undefined, {
      host: '192.168.1.20:8080',
      origin: 'http://192.168.1.20:8080',
    });
    expect(ip.body).toMatchObject({ error: 'passkey_unavailable' });
    expect(ip.body.message).toMatch(/host name/);
    const http = await admin.post('/api/v1/auth/passkeys/options');
    expect(http.body.message).toMatch(/HTTPS/);
  });

  it('registers a passkey and confirms a sign-in with it instead of a code', async () => {
    const key = new SoftPasskey();
    const options = await local(admin, 'POST', '/api/v1/auth/passkeys/options');
    expect(options.status).toBe(200);
    expect(options.body.rp).toMatchObject({ id: 'localhost', name: 'Colony' });
    const made = await local(admin, 'POST', '/api/v1/auth/passkeys', {
      name: 'Laptop',
      response: key.register(options.body as { challenge: string }),
    });
    expect(made.status).toBe(200);
    // A challenge answers once.
    const replay = await local(admin, 'POST', '/api/v1/auth/passkeys', {
      name: 'Again',
      response: key.register(options.body as { challenge: string }),
    });
    expect(replay.body.error).toBe('passkey_invalid');
    expect((await admin.get('/api/v1/auth/passkeys')).body.items).toMatchObject([
      { name: 'Laptop' },
    ]);
    expect((await admin.get('/api/v1/auth/me')).body.user.passkeys).toBe(1);

    const c = new TestClient(t.app);
    const login = await c.req(
      'POST',
      '/api/v1/auth/login',
      { username: 'admin', password: PASSWORD },
      LOCAL,
    );
    expect(login.body.state).toBe('mfa_required');
    const ask = await local(c, 'POST', '/api/v1/auth/2fa/passkey/options');
    expect(ask.status).toBe(200);
    // Signed for another site: refused.
    const phished = await local(c, 'POST', '/api/v1/auth/2fa/passkey/verify', {
      response: key.authenticate(ask.body as { challenge: string }, {
        origin: 'http://localhost.evil.test',
      }),
    });
    expect(phished.status).toBe(400);
    expect((await c.get('/api/v1/devices')).status).toBe(403);

    const again = await local(c, 'POST', '/api/v1/auth/2fa/passkey/options');
    const ok = await local(c, 'POST', '/api/v1/auth/2fa/passkey/verify', {
      response: key.authenticate(again.body as { challenge: string }),
    });
    expect(ok.status).toBe(200);
    expect(ok.body.state).toBe('ok');
    expect((await c.get('/api/v1/devices')).status).toBe(200);
  });

  it('a passkey of another account is refused', async () => {
    const stranger = new SoftPasskey();
    const c = new TestClient(t.app);
    await c.req('POST', '/api/v1/auth/login', { username: 'admin', password: PASSWORD }, LOCAL);
    const ask = await local(c, 'POST', '/api/v1/auth/2fa/passkey/options');
    const r = await local(c, 'POST', '/api/v1/auth/2fa/passkey/verify', {
      response: stranger.authenticate(ask.body as { challenge: string }),
    });
    expect(r.body.error).toBe('passkey_invalid');
  });

  it('turning 2FA off removes the passkeys', async () => {
    const off = await admin.post('/api/v1/auth/2fa/disable', { password: PASSWORD });
    expect(off.status).toBe(200);
    expect((await admin.get('/api/v1/auth/passkeys')).body.items).toEqual([]);
  });
});
