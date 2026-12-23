import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

  it('saves a speed test schedule, only for a host that has the test turned on', async () => {
    const url = `/api/v1/agents/${agentId}/speedtest`;
    const schedule = { enabled: true, mode: 'times', everyHours: 3, times: ['20:00', '03:00'] };
    expect((await admin.req('PUT', url, schedule)).status).toBe(400);

    const c = await connect(base, `${agentId}.${credential}`);
    c.send({ ...hello, collectors: [...hello.collectors, { name: 'speedtest', version: 1 }] });
    await c.next(); // config
    const r = await admin.req('PUT', url, schedule);
    expect(r.status).toBe(200);
    expect(r.body.speedtest).toMatchObject({ mode: 'times', times: ['03:00', '20:00'] });
    expect((await admin.req('PUT', url, { ...schedule, times: [] })).status).toBe(400);
    const again = await admin.get(`/api/v1/agents/${agentId}`);
    expect(again.body.speedtest).toMatchObject({ enabled: true, times: ['03:00', '20:00'] });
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

describe.runIf(TEST_DB_URL)('agent self-updates (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let base: string;
  let dir: string;
  // A stand-in signature: Colony only passes it on; the agent verifies it.
  const signature = `${'A'.repeat(86)}==`;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'colony-agents-'));
    const file = (os: string, arch: string, signed: boolean) => ({
      os,
      arch,
      file: `colony-agent-${os}-${arch}`,
      sha256: 'a'.repeat(64),
      size: 1,
      ...(signed ? { signature } : {}),
    });
    await writeFile(
      join(dir, 'builds.json'),
      JSON.stringify({
        version: '2.0.0',
        files: [file('linux', 'amd64', true), file('freebsd', 'amd64', false)],
      }),
    );
    t = await createTestApp({ COLONY_AGENT_DIR: dir });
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
  afterAll(async () => {
    await t?.close();
    await rm(dir, { recursive: true, force: true });
  });

  /** Enrolls and connects an agent saying `extra` in its hello; returns it after its config. */
  async function agentWith(hostname: string, extra: Msg) {
    const tok = await admin.post('/api/v1/agents/tokens', {});
    const res = await t.app.inject({
      method: 'POST',
      url: '/agent/enroll',
      payload: { token: tok.body.token, hostname, os: 'linux', arch: 'amd64', version: '1.0.0' },
    });
    const { agentId, credential } = res.json<{ agentId: string; credential: string }>();
    const c = await connect(base, `${agentId}.${credential}`);
    c.send({ ...hello, hostname, ...extra });
    expect(await c.next()).toMatchObject({ type: 'config' });
    return { id: agentId, c };
  }

  it('offers a signed build, with its signature, and records a rejection', async () => {
    const a = await agentWith('signed-1', { selfUpdate: true });
    expect(await a.c.next()).toEqual({
      type: 'update.offer',
      version: '2.0.0',
      url: '/agent/download/linux/amd64',
      sha256: 'a'.repeat(64),
      signature,
    });
    const view = await admin.get(`/api/v1/agents/${a.id}`);
    expect(view.body).toMatchObject({
      selfUpdate: true,
      domainController: false,
      updateAvailable: '2.0.0',
      updateBlocked: null,
    });

    a.c.send({
      type: 'update.status',
      state: 'rejected',
      version: '2.0.0',
      error: 'the update signature does not match',
    });
    await until(
      () => admin.get(`/api/v1/agents/${a.id}`),
      (r) => r.body.update?.state === 'rejected',
    );
    // The activity entry is written after the agent's state, so it can be a moment behind.
    const log = await until(
      () => admin.get('/api/v1/activity?action=agent.update.rejected'),
      (r) => r.body.items.length > 0,
    );
    expect(log.body.items[0]).toMatchObject({
      subject: `agent:${a.id}`,
      result: 'error',
      details: { version: '2.0.0', error: 'the update signature does not match' },
    });
    a.c.close();
  });

  it("never offers an update to a host that turned self-update off (a domain controller's default)", async () => {
    const a = await agentWith('dc-1', { selfUpdate: false, domainController: true });
    const view = await admin.get(`/api/v1/agents/${a.id}`);
    expect(view.body).toMatchObject({
      selfUpdate: false,
      domainController: true,
      updateAvailable: null,
      updateBlocked: 'self_update_off',
    });
    const r = await admin.post(`/api/v1/agents/${a.id}/update`, {});
    expect(r.status).toBe(409);
    expect(r.body.message).toBe('Self-update is turned off on this host.');
    a.c.close();
  });

  it('does not offer unsigned builds', async () => {
    const a = await agentWith('bsd-1', { os: 'freebsd' });
    const view = await until(
      () => admin.get(`/api/v1/agents/${a.id}`),
      (r) => r.body.os === 'freebsd',
    );
    // Agents from before signed updates send no selfUpdate: it counts as on.
    expect(view.body).toMatchObject({
      selfUpdate: true,
      updateAvailable: null,
      updateBlocked: 'unsigned',
    });
    const r = await admin.post(`/api/v1/agents/${a.id}/update`, {});
    expect(r.body.message).toMatch(/aren't signed/);
    a.c.close();
  });
});
