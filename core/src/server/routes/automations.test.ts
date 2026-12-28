import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const PASSWORD = 'correct horse battery';
const url = '/api/v1/automations';

describe.runIf(TEST_DB_URL)('automations API (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  const rule = {
    name: 'Morning',
    trigger: { kind: 'time', at: '07:30', days: [1, 2] },
    steps: [{ kind: 'notify', title: 'Good morning' }],
  };

  beforeAll(async () => {
    t = await createTestApp();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: PASSWORD,
    });
  }, 60_000);
  afterAll(async () => t?.close());

  it('keeps, changes, runs and deletes one', async () => {
    const made = await admin.post(url, rule);
    expect(made).toMatchObject({ status: 200, body: { name: 'Morning', lastRun: null } });
    const one = `${url}/${made.body.id}`;
    expect((await admin.req('PUT', one, { ...rule, name: 'Early' })).status).toBe(204);
    // Nobody set up a channel here.
    expect((await admin.post(`${one}/run`)).body).toMatchObject({
      status: 'error',
      cause: 'Run by admin',
    });
    expect((await admin.get(`${one}/runs`)).body.items).toHaveLength(1);
    expect((await admin.get(url)).body.items[0]).toMatchObject({
      name: 'Early',
      lastRun: { status: 'error' },
    });
    expect((await admin.req('DELETE', one)).status).toBe(204);
    expect((await admin.get(`${one}/runs`)).body.error).toBe('automation_not_found');
  });

  it('refuses what it can’t run', async () => {
    const bad = { ...rule, trigger: { kind: 'time', at: '25:00', days: [1] } };
    expect((await admin.post(url, bad)).status).toBe(400);
    const steps = [{ kind: 'action', action: 'docker.stop', target: 'container:a/b' }];
    expect((await admin.post(url, { ...rule, steps })).body.error).toBe('automation_not_approved');
  });

  it('is not for API keys, whatever their scopes', async () => {
    const key = await admin.post('/api/v1/api-keys', {
      name: 'script',
      scopes: ['read', 'write', 'actions'],
    });
    const res = await t.app.inject({
      method: 'POST',
      url,
      payload: rule,
      headers: { authorization: `Bearer ${key.body.token}` },
    });
    expect(res.statusCode).toBe(403);
  });
});
