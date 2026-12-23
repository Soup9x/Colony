import { generateKeyPairSync } from 'node:crypto';
import { exportJWK, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { forgetAccessKeys } from '../../auth/external/cloudflareAccess.js';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';
import { fakeRadius } from '../../test/directory.js';

const PASSWORD = 'correct horse battery';
const AUD = 'c'.repeat(64);
const access = {
  teamDomain: 'team',
  audience: AUD,
  trustMfa: false,
  createViewers: false,
};

describe.runIf(TEST_DB_URL)('outside sign-in (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let adminId = '';
  let radius: Awaited<ReturnType<typeof fakeRadius>>;
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });

  const jwt = (email: string) =>
    new SignJWT({ type: 'app', email })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer('https://team.cloudflareaccess.com')
      .setAudience([AUD])
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(keys.privateKey);
  const put = (method: string, body: unknown) =>
    admin.req('PUT', `/api/v1/auth/sign-in-methods/${method}`, body);
  const viaAccess = async (email: string, headers: Record<string, string> = {}) => {
    const c = new TestClient(t.app);
    const r = await c.post(
      '/api/v1/auth/access',
      {},
      { 'cf-access-jwt-assertion': await jwt(email), ...headers },
    );
    return { c, r };
  };
  const radiusConfig = () => ({ host: '127.0.0.1', port: radius.port, timeoutSec: 3 });
  const viaRadius = async (username: string, password: string) => {
    const c = new TestClient(t.app);
    const r = await c.post('/api/v1/auth/directory', { method: 'radius', username, password });
    return { c, r };
  };

  beforeAll(async () => {
    const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    vi.stubGlobal('fetch', async () => Response.json({ keys: [jwk] }));
    radius = await fakeRadius({ admin: 'radius pass', wall: 'wall pass' });
    t = await createTestApp();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    const made = await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: PASSWORD,
    });
    adminId = made.body.user.id;
  }, 60_000);
  afterAll(async () => {
    vi.unstubAllGlobals();
    forgetAccessKeys();
    await radius?.close();
    await t?.close();
  });

  it('is off until the admin sets it up', async () => {
    const { r } = await viaAccess('nolan@example.com');
    expect([r.status, r.body.error]).toEqual([409, 'method_off']);
    expect((await viaRadius('admin', 'radius pass')).r.body.error).toBe('method_off');
    const methods = await new TestClient(t.app).get('/api/v1/auth/methods');
    expect(methods.body).toEqual({ access: null, ldap: false, radius: false });
  });

  it('Cloudflare Access: signs in to the linked account only', async () => {
    expect((await put('cloudflare-access', { enabled: true, config: access })).status).toBe(200);
    // A valid token alone isn't enough, and the same name isn't either.
    const stranger = await viaAccess('admin@example.com');
    expect([stranger.r.status, stranger.r.body.error]).toEqual([403, 'not_linked']);

    const link = { method: 'cloudflare-access', subject: 'Nolan@Example.com', userId: adminId };
    expect((await admin.post('/api/v1/auth/sign-in-people', link)).status).toBe(201);
    expect((await admin.post('/api/v1/auth/sign-in-people', link)).body.error).toBe(
      'identity_exists',
    );
    const { c, r } = await viaAccess('nolan@example.com');
    expect(r.body).toMatchObject({ state: 'ok', user: { username: 'admin', role: 'admin' } });
    expect((await c.get('/api/v1/auth/sign-in-methods')).status).toBe(200);
  });

  it('never believes the e-mail header, and needs our own Origin', async () => {
    const forged = await new TestClient(t.app).post(
      '/api/v1/auth/access',
      {},
      { 'cf-access-authenticated-user-email': 'nolan@example.com' },
    );
    expect(forged.body.error).toBe('access_refused');
    const crossSite = await viaAccess('nolan@example.com', { origin: 'https://evil.example' });
    expect(crossSite.r.body.error).toBe('bad_origin');
  });

  it("asks for Colony's code unless the admin trusts the method's own", async () => {
    await t.deps.settings.update({ require2fa: true });
    try {
      expect((await viaAccess('nolan@example.com')).r.body.state).toBe('mfa_enroll');
      // Off for a moment: the admin's own session would owe 2FA too.
      await t.deps.settings.update({ require2fa: false });
      await put('cloudflare-access', { enabled: true, config: { ...access, trustMfa: true } });
      await t.deps.settings.update({ require2fa: true });
      expect((await viaAccess('nolan@example.com')).r.body.state).toBe('ok');
    } finally {
      await t.deps.settings.update({ require2fa: false });
    }
  });

  it('makes viewers only when allowed, and never uses an account with the same name', async () => {
    await put('cloudflare-access', { enabled: true, config: { ...access, createViewers: true } });
    const { c, r } = await viaAccess('admin@example.com');
    expect(r.body).toMatchObject({
      state: 'ok',
      user: { username: 'admin-2', role: 'viewer', hasPassword: false },
    });
    expect((await c.post('/api/v1/users', { username: 'nope' })).status).toBe(403);
    // The account has no Colony password, so none works.
    const local = await new TestClient(t.app).post('/api/v1/auth/login', {
      username: 'admin-2',
      password: 'x',
    });
    expect(local.status).toBe(401);
    // Coming back finds the same account.
    expect((await viaAccess('admin@example.com')).r.body.user.id).toBe(r.body.user.id);
  });

  it('RADIUS: right and wrong passwords, and the secret stays put', async () => {
    const noSecret = await put('radius', { enabled: true, config: radiusConfig() });
    expect(noSecret.body.error).toBe('secret_required');
    const saved = await put('radius', {
      enabled: true,
      config: radiusConfig(),
      secret: 'radius-secret',
    });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain('radius-secret');
    await admin.post('/api/v1/auth/sign-in-people', {
      method: 'radius',
      subject: 'admin',
      userId: adminId,
    });
    expect((await viaRadius('Admin', 'radius pass')).r.body.error).toBe('invalid_credentials');
    expect((await viaRadius('admin', 'radius pass')).r.body.state).toBe('ok');
    expect((await viaRadius('admin', 'wrong')).r.body.error).toBe('invalid_credentials');
    expect((await viaRadius('wall', 'wall pass')).r.body.error).toBe('not_linked');

    // Saved again without typing it: kept. Sent somewhere else: asked for again.
    expect((await put('radius', { enabled: true, config: radiusConfig() })).status).toBe(200);
    const moved = { ...radiusConfig(), host: '127.0.0.2' };
    expect((await put('radius', { enabled: true, config: moved })).body.error).toBe(
      'secret_required',
    );
    const test = await admin.post('/api/v1/auth/sign-in-methods/radius/test', { config: moved });
    expect(test.body.error).toBe('secret_required');
  });

  it('unlinking or turning a method off ends its sessions, not the others', async () => {
    const first = (await viaRadius('admin', 'radius pass')).c;
    expect((await first.get('/api/v1/boards')).status).toBe(200);
    const link = { method: 'radius', subject: 'admin' };
    await admin.post('/api/v1/auth/sign-in-people/remove', link);
    expect((await first.get('/api/v1/boards')).status).toBe(401);

    const second = (await viaAccess('nolan@example.com')).c;
    await put('cloudflare-access', { enabled: false, config: access });
    expect((await second.get('/api/v1/boards')).status).toBe(401);
    expect((await admin.get('/api/v1/boards')).status).toBe(200);
  });

  it('a Colony password works while the outside methods are down', async () => {
    await put('radius', {
      enabled: true,
      config: { ...radiusConfig(), port: 9 },
      secret: 'radius-secret',
    });
    const down = await viaRadius('admin', 'radius pass');
    expect([down.r.status, down.r.body.error]).toEqual([503, 'method_unavailable']);
    const local = await new TestClient(t.app).post('/api/v1/auth/login', {
      username: 'admin',
      password: PASSWORD,
    });
    expect(local.body.state).toBe('ok');
  }, 15_000);

  it('writes every sign-in down with its method and address', async () => {
    const log = await admin.get('/api/v1/activity?action=auth.login&limit=200');
    const seen = (log.body.items as { result: string; ip: string; details: { method: string } }[])
      .filter((i) => i.details.method !== 'password')
      .map((i) => `${i.details.method} ${i.result} ${i.ip}`);
    expect(new Set(seen)).toEqual(
      new Set([
        'cloudflare-access ok 127.0.0.1',
        'cloudflare-access denied 127.0.0.1',
        'radius ok 127.0.0.1',
        'radius denied 127.0.0.1',
      ]),
    );
  });
});
