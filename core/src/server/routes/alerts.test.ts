import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const URL_OK = 'https://discord.com/api/webhooks/42/s3cret-token';

describe.runIf(TEST_DB_URL)('alerts API (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;

  beforeAll(async () => {
    t = await createTestApp();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: 'correct horse battery staple 9',
    });
  });
  afterAll(async () => t?.close());

  it('is for admins only', async () => {
    const anon = new TestClient(t.app);
    for (const path of [
      '/notification-channels',
      '/maintenance-windows',
      '/alert-rules',
      '/alerts',
    ])
      expect((await anon.get(`/api/v1${path}`)).status).toBe(401);
  });

  it('never returns channel secrets', async () => {
    const bad = await admin.post('/api/v1/notification-channels', {
      name: 'Hook',
      type: 'discord',
      secrets: { url: 'http://10.0.0.5/api/webhooks/1/x' },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('alerts_invalid');
    const r = await admin.post('/api/v1/notification-channels', {
      name: 'Hook',
      type: 'discord',
      secrets: { url: URL_OK },
      minSeverity: 'warning',
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: 'Hook', secrets: { url: true }, minSeverity: 'warning' });
    const list = await admin.get('/api/v1/notification-channels');
    expect(JSON.stringify(list.body)).not.toContain('s3cret');
    const cleared = await admin.patch(`/api/v1/notification-channels/${r.body.id}`, {
      secrets: { url: null },
    });
    expect(cleared.status).toBe(400);
    expect((await admin.req('DELETE', `/api/v1/notification-channels/${r.body.id}`)).status).toBe(
      204,
    );
    expect((await admin.req('DELETE', `/api/v1/notification-channels/${r.body.id}`)).status).toBe(
      404,
    );
  });

  it('validates rules and windows', async () => {
    const rule = await admin.post('/api/v1/alert-rules', {
      name: 'Hot',
      kind: 'metric',
      condition: { key: 'cpu.percent', op: 'above', threshold: 90, forMin: 5 },
    });
    expect(rule.status).toBe(200);
    expect(rule.body).toMatchObject({ scope: { kind: 'all' }, severity: 'warning', enabled: true });
    expect(
      (
        await admin.post('/api/v1/alert-rules', {
          name: 'x',
          kind: 'metric',
          condition: { state: 'down', forMin: 1 },
        })
      ).status,
    ).toBe(400);
    const w = await admin.post('/api/v1/maintenance-windows', {
      name: 'Backwards',
      startsAt: '2026-12-18T10:00:00Z',
      endsAt: '2026-12-18T09:00:00Z',
    });
    expect(w.status).toBe(400);
    const opts = await admin.get('/api/v1/alert-rules/options');
    expect(opts.body.eventTypes.map((e: { type: string }) => e.type)).toContain('alert.fired');
    expect((await admin.get('/api/v1/alerts')).body).toEqual({ items: [] });
  });
});
