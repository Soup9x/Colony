import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordActivity } from '../../activity/activity.js';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

describe.runIf(TEST_DB_URL)('activity API (integration)', () => {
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
    for (let i = 0; i < 3; i++) {
      await recordActivity(t.deps.db, {
        actorType: 'system',
        action: 'module.install',
        subject: `module:m${i}`,
        result: 'ok',
        details: { version: '1.0.0' },
      });
    }
  });
  afterAll(async () => t?.close());

  it('is for signed-in admins only', async () => {
    expect((await new TestClient(t.app).get('/api/v1/activity')).status).toBe(401);
  });

  it('searches and pages', async () => {
    const p1 = await admin.get('/api/v1/activity?action=module.&limit=2');
    expect(p1.status).toBe(200);
    expect(p1.body.items.map((i: { subject: string }) => i.subject)).toEqual([
      'module:m2',
      'module:m1',
    ]);
    const p2 = await admin.get(`/api/v1/activity?action=module.&limit=2&before=${p1.body.next}`);
    expect(p2.body).toMatchObject({ items: [{ subject: 'module:m0' }], next: null });
    const q = await admin.get('/api/v1/activity?q=m1');
    expect(q.body.items.map((i: { subject: string }) => i.subject)).toEqual(['module:m1']);
    expect((await admin.get('/api/v1/activity?limit=999')).status).toBe(400);
  });
});
