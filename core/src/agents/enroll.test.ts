import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../test/app.js';
import { TEST_DB_URL } from '../test/db.js';

describe.runIf(TEST_DB_URL)('agent enrollment (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;

  beforeAll(async () => {
    t = await createTestApp();
    await t.startHub();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: 'correct horse battery staple 9',
    });
  });
  afterAll(() => t?.close());

  type Enrolled = { agentId: string; credential: string };
  async function enroll(extra: Record<string, unknown> = {}, deviceId?: number) {
    const tok = await admin.post('/api/v1/agents/tokens', deviceId ? { deviceId } : {});
    const res = await t.app.inject({
      method: 'POST',
      url: '/agent/enroll',
      payload: { token: tok.body.token, hostname: 'again-1', os: 'linux', ...extra },
    });
    expect(res.statusCode).toBe(200);
    return res.json<Enrolled>();
  }
  const mine = async () => {
    const agents = (await admin.get('/api/v1/agents')).body.items as {
      id: string;
      hostname: string;
      version: string | null;
      deviceId: number | null;
    }[];
    const devices = (await admin.get('/api/v1/devices')).body.items as { name: string }[];
    return {
      agents: agents.filter((a) => a.hostname === 'again-1'),
      devices: devices.filter((d) => d.name === 'again-1'),
    };
  };

  it('keeps the agent and device of a host that enrolls again with its credential', async () => {
    const first = await enroll({ version: '1.0.0' });
    const again = await enroll({ version: '1.1.0', ...first });
    expect(again).toEqual(first);
    const now = await mine();
    expect(now.agents).toHaveLength(1);
    expect(now.agents[0]).toMatchObject({ id: first.agentId, version: '1.1.0' });
    expect(now.devices).toHaveLength(1);

    // With a token made on a device page, the same agent moves to that device.
    const dev = await admin.post('/api/v1/devices', { name: 'Rack 2', typeId: 'core.server' });
    const moved = await enroll(first, dev.body.id as number);
    expect(moved.agentId).toBe(first.agentId);
    expect((await mine()).agents[0]!.deviceId).toBe(dev.body.id);
  });

  it('enrolls a new agent when the credential is wrong or the agent was revoked', async () => {
    const first = await enroll();
    const wrong = await enroll({ agentId: first.agentId, credential: 'x'.repeat(43) });
    expect(wrong.agentId).not.toBe(first.agentId);

    await admin.post(`/api/v1/agents/${first.agentId}/revoke`, {});
    const revoked = await enroll(first);
    expect(revoked.agentId).not.toBe(first.agentId);
    expect(revoked.credential).not.toBe(first.credential);
  });

  it('never keeps an agent without a valid token', async () => {
    const first = await enroll();
    const res = await t.app.inject({
      method: 'POST',
      url: '/agent/enroll',
      payload: { token: 'cet_' + 'x'.repeat(32), hostname: 'again-1', ...first },
    });
    expect(res.statusCode).toBe(401);
  });
});
