import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { agentImage } from './agents.js';
import { TEST_DB_URL } from '../../test/db.js';

type Msg = Record<string, unknown>;

/** A scripted agent over a real WebSocket (Node's built-in client accepts headers). */
async function connect(base: string, auth: string) {
  const messages: Msg[] = [];
  const waiters: ((m: Msg) => void)[] = [];
  const ws = new WebSocket(`${base.replace('http', 'ws')}/agent/connect`, {
    headers: { authorization: `Bearer ${auth}` },
  } as unknown as string[]);
  const closed = new Promise<{ code: number }>((resolve) =>
    ws.addEventListener('close', (e) => resolve({ code: e.code })),
  );
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data)) as Msg;
    const w = waiters.shift();
    if (w) w(m);
    else messages.push(m);
  });
  const opened = await new Promise<boolean>((resolve) => {
    ws.addEventListener('open', () => resolve(true));
    ws.addEventListener('error', () => resolve(false));
  });
  return {
    opened,
    closed,
    send: (m: Msg) => ws.send(JSON.stringify(m)),
    next: () =>
      new Promise<Msg>((resolve) => {
        const m = messages.shift();
        if (m) resolve(m);
        else waiters.push(resolve);
      }),
    close: () => ws.close(),
  };
}

const hello = {
  type: 'hello',
  protocol: 1,
  version: '1.0.0',
  os: 'linux',
  arch: 'amd64',
  hostname: 'nas-1',
  platform: 'linux-systemd',
  container: false,
  allowActions: false,
  canUpdate: true,
  collectors: [{ name: 'heartbeat', version: 1 }],
};

const until = async <T>(fn: () => Promise<T>, ok: (v: T) => boolean) => {
  for (let i = 0; i < 50; i++) {
    const v = await fn();
    if (ok(v)) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('condition not reached');
};

describe('agentImage', () => {
  it('pins releases to their version and everything else to :local', () => {
    expect(agentImage(false, '1.2.3')).toBe('ghcr.io/soup9x/colony-agent:1.2.3');
    expect(agentImage(false, '1.3.0-rc.1')).toBe('ghcr.io/soup9x/colony-agent:1.3.0-rc.1');
    expect(agentImage(true, '1.2.3')).toBe('ghcr.io/soup9x/colony-agent:local');
    expect(agentImage(false, '0.0.0-dev')).toBe('ghcr.io/soup9x/colony-agent:local');
    expect(agentImage(false, null)).toBe('ghcr.io/soup9x/colony-agent:local');
  });
});

describe.runIf(TEST_DB_URL)('agent gateway (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let base: string;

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
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(t.app.server.address() as AddressInfo).port}`;
  });
  afterAll(() => t?.close());

  let agentId = '';
  let credential = '';

  it('describes the connection: pinned Docker image, collectors modules need', async () => {
    const r = await admin.get('/api/v1/agents/connection');
    expect(r.status).toBe(200);
    // A test core isn't a release: the image is the locally built one, never `latest`.
    expect(r.body).toMatchObject({
      dockerImage: 'ghcr.io/soup9x/colony-agent:local',
      localBuild: false,
      collectors: [],
    });
  });

  it('enrolls with a one-time token and creates the device', async () => {
    const tok = await admin.post('/api/v1/agents/tokens', {});
    expect(tok.status).toBe(200);
    expect(tok.body.token).toMatch(/^cet_/);

    // Agents send no Origin and no cookie.
    const enroll = (token: string) =>
      t.app.inject({
        method: 'POST',
        url: '/agent/enroll',
        payload: { token, hostname: 'nas-1', os: 'linux', arch: 'amd64', version: '1.0.0' },
      });
    const res = await enroll(tok.body.token as string);
    expect(res.statusCode).toBe(200);
    ({ agentId, credential } = res.json<{ agentId: string; credential: string }>());
    expect(agentId).toMatch(/^ag_[0-9a-f]{16}$/);

    const again = await enroll(tok.body.token as string);
    expect(again.statusCode).toBe(401);
    expect(again.json()).toMatchObject({ error: 'agent_invalid_token' });

    const list = await admin.get('/api/v1/agents');
    const agent = list.body.items[0];
    expect(agent).toMatchObject({ id: agentId, name: 'nas-1', online: false, allowActions: false });
    const dev = await admin.get(`/api/v1/devices/${agent.deviceId}`);
    expect(dev.body).toMatchObject({ name: 'nas-1', typeId: 'core.server', agentId });
  });

  it('refuses a bad credential before the upgrade', async () => {
    const c = await connect(base, `${agentId}.${'x'.repeat(43)}`);
    expect(c.opened).toBe(false);
  });

  it('connects, gets its config, and reports heartbeats', async () => {
    const c = await connect(base, `${agentId}.${credential}`);
    expect(c.opened).toBe(true);
    c.send(hello);
    const config = await c.next();
    expect(config).toMatchObject({
      type: 'config',
      agentId,
      compatible: true,
      collectors: { heartbeat: { intervalSec: 30 } },
    });
    c.send({
      type: 'sample',
      collector: 'heartbeat',
      at: new Date().toISOString(),
      data: { hostname: 'nas-1', osName: 'Debian GNU/Linux 13', uptimeSec: 3600 },
    });
    const a = await until(
      () => admin.get(`/api/v1/agents/${agentId}`),
      (r) => r.body.uptimeSec === 3600,
    );
    expect(a.body).toMatchObject({ online: true, osName: 'Debian GNU/Linux 13', version: '1.0.0' });
    const st = await t.deps.hub.status.get(`agent:${agentId}`);
    expect(st.state).toBe('up');

    // Disconnecting marks it down.
    c.close();
    await until(
      () => t.deps.hub.status.get(`agent:${agentId}`),
      (s) => s.state === 'down',
    );
    expect((await admin.get(`/api/v1/agents/${agentId}`)).body.online).toBe(false);
  });

  it('a read-only agent answers actions with a refusal', async () => {
    const c = await connect(base, `${agentId}.${credential}`);
    c.send(hello);
    await c.next(); // config
    const pending = t.deps.hub.agents.act(agentId, 'heartbeat', 'reboot', {}, 5000);
    const req = await c.next();
    expect(req).toMatchObject({ type: 'action.request', collector: 'heartbeat', action: 'reboot' });
    c.send({ type: 'action.result', id: req.id, ok: false, error: 'read-only' });
    await expect(pending).resolves.toMatchObject({ ok: false, error: 'read-only' });
    c.close();
    await c.closed;
  });

  it('revoking drops the connection and refuses the credential', async () => {
    const c = await connect(base, `${agentId}.${credential}`);
    c.send(hello);
    await c.next();
    const r = await admin.post(`/api/v1/agents/${agentId}/revoke`);
    expect(r.status).toBe(200);
    expect(r.body.revokedAt).toBeTruthy();
    expect((await c.closed).code).toBe(4001);
    expect((await connect(base, `${agentId}.${credential}`)).opened).toBe(false);

    const del = await admin.req('DELETE', `/api/v1/agents/${agentId}`);
    expect(del.status).toBe(200);
    const devices = await admin.get('/api/v1/devices');
    expect(devices.body.items.find((d: { name: string }) => d.name === 'nas-1').agentId).toBeNull();
  });

  it('a token can link the agent to an existing device', async () => {
    const dev = await admin.post('/api/v1/devices', { name: 'Router', typeId: 'core.router' });
    const tok = await admin.post('/api/v1/agents/tokens', { deviceId: dev.body.id });
    const res = await t.app.inject({
      method: 'POST',
      url: '/agent/enroll',
      payload: { token: tok.body.token, hostname: 'opnsense', os: 'freebsd' },
    });
    const { agentId: id } = res.json<{ agentId: string }>();
    expect((await admin.get(`/api/v1/devices/${dev.body.id}`)).body.agentId).toBe(id);
  });

  it('viewers can read agents but not enroll or revoke', async () => {
    const routes = t.app.colonyRoutes.filter((r) => r.url.startsWith('/api/v1/agents'));
    for (const r of routes) {
      expect(r.access, `${r.method} ${r.url}`).toBe(
        ['GET', 'HEAD'].includes(r.method) && !r.url.endsWith('/connection') ? 'user' : 'admin',
      );
    }
  });
});
