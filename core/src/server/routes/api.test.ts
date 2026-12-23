import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { API_KEY_ACTIONS, API_KEY_DENIED, API_KEY_GLANCE } from '../../auth/apiKeys.js';
import type { ColonyEvent } from '@colony/sdk';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const PASSWORD = 'correct horse battery staple 9';

describe.runIf(TEST_DB_URL)('API keys, OpenAPI and incoming webhooks (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;

  /** A request the way a script sends it: no cookie, no Origin, no CSRF token. */
  const call = async (method: string, url: string, token: string, body?: unknown) => {
    const res = await t.app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { payload: body as object }),
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : {} };
  };

  beforeAll(async () => {
    t = await createTestApp();
    await t.startHub();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: PASSWORD,
    });
  }, 60_000);
  afterAll(async () => t?.close());

  it('shows a key once and enforces its scopes', async () => {
    const made = await admin.post('/api/v1/api-keys', { name: 'Read only', scopes: ['read'] });
    expect(made.status).toBe(200);
    const token = made.body.token as string;
    expect(token).toMatch(/^colony_[0-9a-f]{12}_[A-Za-z0-9_-]{32}$/);
    const list = await admin.get('/api/v1/api-keys');
    expect(JSON.stringify(list.body)).not.toContain(token.slice('colony_000000000000_'.length));
    expect(list.body.items[0]).toMatchObject({ name: 'Read only', scopes: ['read'] });

    expect((await call('GET', '/api/v1/devices', token)).status).toBe(200);
    const write = await call('POST', '/api/v1/devices', token, { name: 'nope' });
    expect(write).toMatchObject({ status: 403, body: { error: 'api_key_scope' } });
    // Never: accounts, keys, settings, whatever the scopes.
    for (const url of ['/api/v1/users', '/api/v1/api-keys', '/api/v1/settings'])
      expect((await call('GET', url, token)).body.error, url).toBe('api_key_not_allowed');
    expect((await call('GET', '/api/v1/auth/me', token)).body.error).toBe('api_key_not_allowed');

    // Change the last character (to something else: the secret may already end in x).
    const wrong = `${token.slice(0, -1)}${token.endsWith('x') ? 'y' : 'x'}`;
    const bad = await call('GET', '/api/v1/devices', wrong);
    expect(bad).toMatchObject({ status: 401, body: { error: 'invalid_api_key' } });
    // A bad key is refused even when a valid session cookie comes along.
    const both = await admin.req('GET', '/api/v1/devices', undefined, {
      authorization: 'Bearer colony_000000000000_' + 'x'.repeat(32),
    });
    expect(both.status).toBe(401);

    const id = list.body.items[0].id as string;
    expect((await admin.req('DELETE', `/api/v1/api-keys/${id}`)).status).toBe(204);
    expect((await call('GET', '/api/v1/devices', token)).status).toBe(401);
  });

  it('writes without cookies or CSRF, logs every change, and needs "actions" to run one', async () => {
    const { token } = (
      await admin.post('/api/v1/api-keys', { name: 'Script', scopes: ['read', 'write'] })
    ).body as { token: string };
    const made = await call('POST', '/api/v1/devices', token, { name: 'from-a-script' });
    expect(made.status).toBe(200);
    const run = await call('POST', '/api/v1/actions/hello.greet/run', token, {});
    expect(run).toMatchObject({ status: 403, body: { error: 'api_key_scope' } });
    const restore = await call('POST', '/api/v1/backups/x/restore', token, { password: 'x' });
    expect(restore.body.error).toBe('api_key_not_allowed');

    // Logged after the response is sent, so it can arrive a moment later.
    await vi.waitFor(async () => {
      const activity = await admin.get('/api/v1/activity?action=api.request');
      const rows = activity.body.items as { action: string; details: Record<string, unknown> }[];
      const logged = rows.filter((r) => r.action === 'api.request').map((r) => r.details);
      expect(logged).toContainEqual(
        expect.objectContaining({ key: 'Script', method: 'POST', route: '/api/v1/devices' }),
      );
    });
  });

  it('a phone widget key opens the glance and nothing else', async () => {
    const make = async (scopes: string[]) =>
      (await admin.post('/api/v1/api-keys', { name: 'Phone', scopes })).body.token as string;
    const phone = await make(['glance']);
    const seen = await call('GET', '/api/v1/glance', phone);
    expect(seen.status).toBe(200);
    expect(seen.body).toMatchObject({ home: { problems: 0 }, next: null, drive: null });
    for (const r of t.app.colonyRoutes) {
      if (r.method !== 'GET' || r.access === 'public' || r.url === '/api/v1/glance') continue;
      if (['agent', 'token'].includes(r.access) || !r.url.startsWith('/api/')) continue;
      const url = r.url.replace(/:[a-zA-Z]+/g, '1');
      expect((await call('GET', url, phone)).status, url).toBe(403);
    }
    const act = await call('POST', '/api/v1/actions/hello.greet/run', phone, {});
    expect(act).toMatchObject({ status: 403, body: { error: 'api_key_scope' } });
    expect((await call('GET', '/api/v1/glance', await make(['read']))).status).toBe(200);
    expect((await call('GET', '/api/v1/glance', await make(['actions']))).status).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/api/v1/glance' })).statusCode).toBe(401);
  });

  it('expires keys', async () => {
    const { token } = (
      await admin.post('/api/v1/api-keys', { name: 'Short', scopes: ['read'], expiresInDays: 1 })
    ).body as { token: string };
    expect((await call('GET', '/api/v1/devices', token)).status).toBe(200);
    const real = Date.now;
    const svc = t.deps.hub.apiKeys as unknown as { now: () => number };
    svc.now = () => real() + 2 * 86_400_000;
    try {
      expect((await call('GET', '/api/v1/devices', token)).status).toBe(401);
    } finally {
      svc.now = real;
    }
  });

  it('every deny and actions rule names routes that exist', () => {
    const urls = t.app.colonyRoutes.map((r) => r.url);
    for (const rule of [...API_KEY_DENIED, ...API_KEY_ACTIONS, ...API_KEY_GLANCE])
      expect(
        urls.some((u) => rule.test(u)),
        String(rule),
      ).toBe(true);
  });

  it('publishes the OpenAPI document', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(res.statusCode).toBe(200);
    const doc = res.json();
    expect(doc.openapi).toMatch(/^3\.1/);
    expect(doc.paths['/api/v1/devices'].post).toBeDefined();
    expect(doc.components.securitySchemes.apiKey).toMatchObject({ scheme: 'bearer' });
    expect(Object.keys(doc.paths).some((p) => !p.startsWith('/api/v1/'))).toBe(false);
  });

  it('turns an incoming webhook into an event, with its token in a header only', async () => {
    const made = await admin.post('/api/v1/webhooks', { name: 'Uptime' });
    const { hook, token } = made.body as { hook: { id: string }; token: string };
    const seen: ColonyEvent[] = [];
    const off = t.deps.hub.bus.subscribe('webhook.received', (e) => void seen.push(e));
    const hit = (
      headers: Record<string, string>,
      payload: string,
      url = `/api/v1/hooks/${hook.id}`,
    ) => t.app.inject({ method: 'POST', url, headers, payload });
    try {
      const ok = await hit(
        { 'x-colony-token': token, 'content-type': 'application/json' },
        '{"status":"down"}',
      );
      expect(ok.statusCode).toBe(202);
      const text = await hit(
        { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
        'hi',
      );
      expect(text.statusCode).toBe(202);
      expect(
        (
          await hit(
            { 'content-type': 'text/plain' },
            'x',
            `/api/v1/hooks/${hook.id}?token=${token}`,
          )
        ).statusCode,
      ).toBe(401);
      expect((await hit({ 'x-colony-token': 'wrong' }, 'x')).statusCode).toBe(401);
      await new Promise((r) => setTimeout(r, 50));
      expect(seen.map((e) => e.payload)).toEqual([
        expect.objectContaining({ hookId: hook.id, name: 'Uptime', body: { status: 'down' } }),
        expect.objectContaining({ body: 'hi' }),
      ]);

      await admin.patch(`/api/v1/webhooks/${hook.id}`, { enabled: false });
      expect((await hit({ 'x-colony-token': token }, 'x')).statusCode).toBe(409);
      await admin.patch(`/api/v1/webhooks/${hook.id}`, { enabled: true });
      const rotated = await admin.post(`/api/v1/webhooks/${hook.id}/rotate`);
      expect((await hit({ 'x-colony-token': token }, 'x')).statusCode).toBe(401);
      expect((await hit({ 'x-colony-token': rotated.body.token }, 'x')).statusCode).toBe(202);
      const list = await admin.get('/api/v1/webhooks');
      expect(list.body.items[0]).toMatchObject({ name: 'Uptime', received: 3 });
      expect(JSON.stringify(list.body)).not.toContain(rotated.body.token);
    } finally {
      off();
    }
  });
});
