import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

describe.runIf(TEST_DB_URL)('devices API (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  beforeAll(async () => {
    t = await createTestApp();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    const r = await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: 'correct horse battery staple 9',
    });
    expect(r.status).toBe(200);
  });
  afterAll(async () => t?.close());

  it('needs a session', async () => {
    expect((await new TestClient(t.app).get('/api/v1/devices')).status).toBe(401);
    expect((await new TestClient(t.app).get('/api/v1/metrics?key=x&from=2026-01-01')).status).toBe(
      401,
    );
  });

  it('creates, lists, updates and deletes devices', async () => {
    const sw = await admin.post('/api/v1/devices', {
      name: 'switch',
      typeId: 'core.network',
      tags: ['rack'],
    });
    expect(sw.status).toBe(200);
    const nas = await admin.post('/api/v1/devices', { name: 'nas', parentId: sw.body.id });
    expect(
      (await admin.get('/api/v1/devices?tag=rack')).body.items.map((d: { name: string }) => d.name),
    ).toEqual(['switch']);
    expect(
      (await admin.get('/api/v1/devices?parentId=none')).body.items.map(
        (d: { name: string }) => d.name,
      ),
    ).toEqual(['switch']);

    const loop = await admin.req('PATCH', `/api/v1/devices/${sw.body.id}`, {
      parentId: nas.body.id,
    });
    expect(loop.status).toBe(400);
    expect(loop.body.error).toBe('device_cycle');
    expect(
      (await admin.req('PATCH', `/api/v1/devices/${nas.body.id}`, { address: '10.0.0.9' })).body
        .address,
    ).toBe('10.0.0.9');
    expect((await admin.req('DELETE', `/api/v1/devices/${nas.body.id}`)).status).toBe(204);
    expect((await admin.get(`/api/v1/devices/${nas.body.id}`)).status).toBe(404);
    expect(
      (await admin.get('/api/v1/device-types')).body.items.some(
        (x: { id: string }) => x.id === 'core.nas',
      ),
    ).toBe(true);
  });

  it('queries metrics', async () => {
    await t.deps.hub.metrics.write('core', [{ key: 'core.requests', value: 3 }]);
    const from = new Date(Date.now() - 600_000).toISOString();
    const r = await admin.get(`/api/v1/metrics?key=core.requests&from=${encodeURIComponent(from)}`);
    expect(r.body.points).toMatchObject([{ value: 3 }]);
    expect(
      (await admin.get(`/api/v1/metrics?key=bad%20key&from=${encodeURIComponent(from)}`)).body
        .error,
    ).toBe('metric_invalid');
  });
});
