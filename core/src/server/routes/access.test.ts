import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiKeyRule } from '../../auth/apiKeys.js';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

/**
 * The whole API, route by route: who may call what. New routes are covered automatically;
 * a new public route must be added to PUBLIC on purpose.
 */
const PUBLIC = new Set([
  'GET /api/v1/appearance',
  'GET /api/v1/auth/me', // 'session', checked separately below
  'GET /api/v1/kiosk/:slug',
  'GET /api/v1/live', // the WebSocket: signed out it only follows public boards (kiosks)
  // Live video, a WebSocket like it: public boards only, and then the module decides.
  'GET /api/v1/widget-items/:board/:item/video',
  'GET /api/v1/openapi.json',
  'GET /api/v1/setup/status',
  'GET /api/v1/auth/methods', // the sign-in page: which ways there are
  'POST /api/v1/auth/access',
  'POST /api/v1/auth/directory',
  'POST /api/v1/auth/login',
  'POST /api/v1/setup/admin',
  'POST /api/v1/setup/verify-code',
  'POST /api/v1/setup/wizard',
]);

const fill = (url: string) =>
  url.replace(/:id\b/g, '00000000-0000-4000-8000-000000000000').replace(/:[a-zA-Z]+/g, '1');

describe.runIf(TEST_DB_URL)('access to every API route (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let routes: { method: string; url: string; access: string }[];

  beforeAll(async () => {
    t = await createTestApp();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: 'correct horse battery staple 9',
    });
    routes = t.app.colonyRoutes.filter(
      (r) => r.url.startsWith('/api/') && !['HEAD', 'OPTIONS'].includes(r.method),
    );
  }, 60_000);
  afterAll(async () => t?.close());

  it('only the routes on the list are public', () => {
    const open = routes
      .filter((r) => r.access === 'public')
      .map((r) => `${r.method} ${r.url}`)
      .filter((k) => !PUBLIC.has(k));
    expect(open).toEqual([]);
  });

  it('signed out, every other route answers 401', async () => {
    const anon = new TestClient(t.app);
    const wrong: string[] = [];
    for (const r of routes) {
      if (['public', 'agent', 'token'].includes(r.access) || r.url.endsWith('/live')) continue;
      const res = await anon.req(
        r.method as 'GET',
        fill(r.url),
        r.method === 'GET' ? undefined : {},
      );
      if (res.status !== 401) wrong.push(`${r.method} ${r.url} → ${res.status}`);
    }
    expect(wrong).toEqual([]);
  });

  it('every change needs the CSRF token and our own Origin, even for the admin', async () => {
    const writes = routes.filter(
      (r) => r.method !== 'GET' && !['agent', 'token', 'public'].includes(r.access),
    );
    expect(writes.length).toBeGreaterThan(60);
    const noCsrf: string[] = [];
    const crossSite: string[] = [];
    for (const r of writes) {
      const url = fill(r.url);
      const a = await t.app.inject({
        method: r.method as 'POST',
        url,
        payload: {},
        headers: { host: 'colony.test', origin: 'http://colony.test', cookie: admin.cookie },
      });
      if (a.statusCode !== 403 || a.json().error !== 'bad_csrf')
        noCsrf.push(`${r.method} ${r.url}`);
      const b = await t.app.inject({
        method: r.method as 'POST',
        url,
        payload: {},
        headers: {
          host: 'colony.test',
          origin: 'https://evil.example',
          cookie: admin.cookie,
          'x-colony-csrf': admin.csrf,
        },
      });
      if (b.statusCode !== 403 || b.json().error !== 'bad_origin')
        crossSite.push(`${r.method} ${r.url}`);
    }
    expect(noCsrf).toEqual([]);
    expect(crossSite).toEqual([]);
  });

  it('an API key with every scope still gets nowhere on the denied routes', async () => {
    const { token } = (
      await admin.post('/api/v1/api-keys', { name: 'all', scopes: ['read', 'write', 'actions'] })
    ).body as { token: string };
    const denied = routes.filter(
      (r) => r.access !== 'public' && apiKeyRule(r.method, r.url) === 'denied',
    );
    expect(denied.length).toBeGreaterThan(20);
    const wrong: string[] = [];
    for (const r of denied) {
      const res = await t.app.inject({
        method: r.method as 'POST',
        url: fill(r.url),
        ...(r.method === 'GET' ? {} : { payload: {} }),
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.statusCode !== 403) wrong.push(`${r.method} ${r.url} → ${res.statusCode}`);
    }
    expect(wrong).toEqual([]);
    // Nor the live sockets, though they're public for kiosks: they would act as the admin.
    for (const url of ['/api/v1/live', '/api/v1/widget-items/1/w1/video']) {
      const live = await t.app.inject({
        method: 'GET',
        url,
        headers: {
          authorization: `Bearer ${token}`,
          connection: 'upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
          host: 'colony.test',
          origin: 'http://colony.test',
        },
      });
      expect(live.statusCode).toBe(403);
    }
  });
});
