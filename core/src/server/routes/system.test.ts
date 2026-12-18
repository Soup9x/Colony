import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const PASSWORD = 'correct horse battery staple 9';

describe.runIf(TEST_DB_URL)('backups and system API (integration)', () => {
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
      password: PASSWORD,
    });
  }, 60_000);
  afterAll(async () => t?.close());

  it('is for admins only', async () => {
    const anon = new TestClient(t.app);
    expect((await anon.get('/api/v1/backups')).status).toBe(401);
    expect((await anon.get('/api/v1/system')).status).toBe(401);
  });

  it('backs up now as a job and restores only with the password', async () => {
    const before = await admin.get('/api/v1/backups');
    expect(before.body.settings).toMatchObject({ backupSchedule: 'daily', backupKeep: 7 });
    const queued = await admin.post('/api/v1/backups');
    expect(queued.status).toBe(202);
    let items: { id: string; kind: string }[] = [];
    await vi.waitFor(
      async () => {
        items = (await admin.get('/api/v1/backups')).body.items;
        expect(items.length).toBeGreaterThan(0);
      },
      { timeout: 30_000, interval: 250 },
    );
    expect(items[0]!.kind).toBe('manual');

    const restart = vi.fn();
    t.deps.hub.backups.restart = restart;
    const wrong = await admin.post(`/api/v1/backups/${items[0]!.id}/restore`, { password: 'nope' });
    expect(wrong.status).toBe(401);
    const ok = await admin.post(`/api/v1/backups/${items[0]!.id}/restore`, { password: PASSWORD });
    expect(ok.status).toBe(202);
    expect(ok.body).toMatchObject({ restarting: true });
    await vi.waitFor(() => expect(restart).toHaveBeenCalledOnce());
    expect((await admin.get('/api/v1/backups')).body.pendingRestore).toBe(items[0]!.id);

    const bad = await admin.patch('/api/v1/backups/settings', { backupCopyDir: '/etc' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('backup_invalid');
  }, 60_000);

  it('keeps the heartbeat URL to itself and reports Colony health', async () => {
    const bad = await admin.patch('/api/v1/system/heartbeat', { url: 'ftp://x' });
    expect(bad.status).toBe(400);
    const r = await admin.patch('/api/v1/system/heartbeat', {
      url: 'http://127.0.0.1:9/ping/secret-uuid',
      intervalSec: 120,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ configured: true, intervalSec: 120, ok: false });
    const sys = await admin.get('/api/v1/system');
    expect(JSON.stringify(sys.body)).not.toContain('secret-uuid');
    expect(sys.body).toMatchObject({
      heartbeat: { configured: true },
      backup: { state: expect.any(String) },
      modules: { failed: 0 },
      firingAlerts: 0,
    });
    const values = await t.deps.hub.selfmon.collect();
    expect(values['core.memory_rss_bytes']).toBeGreaterThan(0);
    expect(values['core.db_size_bytes']).toBeGreaterThan(0);
    const pts = await admin.get(
      `/api/v1/metrics?key=core.memory_rss_bytes&module=core&from=${encodeURIComponent(new Date(Date.now() - 60_000).toISOString())}`,
    );
    expect(pts.body.points.length).toBe(1);
    expect((await admin.patch('/api/v1/system/heartbeat', { url: null })).body.configured).toBe(
      false,
    );
  });
});
