import { mkdir, mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { searchActivity } from '../activity/activity.js';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { EventBus } from '../hub/events.js';
import type { JobService } from '../hub/jobs.js';
import { StatusService } from '../hub/status.js';
import { Scheduler } from '../scheduler/scheduler.js';
import { SettingsStore } from '../settings/settings.js';
import { createTestDatabase, TEST_DB_URL } from '../test/db.js';
import { BackupService, checkCopyDir } from './service.js';

const user = { actorType: 'user' as const, actorId: 'u1' };

describe.runIf(TEST_DB_URL)('scheduled backups (integration)', () => {
  let drop: () => Promise<void>;
  let close: () => Promise<void>;
  let svc: BackupService;
  let status: StatusService;
  let settings: SettingsStore;
  let db: ReturnType<typeof createDb>['db'];
  let dataDir: string;
  let share: string;
  let now = Date.now();

  beforeAll(async () => {
    const t = await createTestDatabase();
    drop = t.drop;
    dataDir = await mkdtemp(join(tmpdir(), 'colony-bsvc-'));
    const root = await mkdtemp(join(tmpdir(), 'colony-share-'));
    share = join(root, 'nas');
    await mkdir(share);
    await runMigrations({ databaseUrl: t.url, dataDir, coreVersion: '1.0.0', log: { info() {} } });
    const c = createDb(t.url);
    db = c.db;
    close = () => c.pool.end();
    status = new StatusService(db, new EventBus(() => []));
    settings = new SettingsStore(db);
    svc = new BackupService({
      db,
      databaseUrl: t.url,
      dataDir,
      coreVersion: '1.2.3',
      settings,
      jobs: {} as JobService,
      status,
      scheduler: new Scheduler(() => 'UTC'),
      log: { warn() {}, info() {} },
      now: () => now,
      copyRoots: [root],
    });
  }, 60_000);
  afterAll(async () => {
    await close?.();
    await drop?.();
  });

  it('only copies into a folder under the allowed roots', async () => {
    await expect(checkCopyDir('/etc')).rejects.toThrow(/under \/backups, \/mnt, \/media/);
    await expect(checkCopyDir('/mnt/../etc')).rejects.toThrow(/under/);
    await expect(checkCopyDir('/backups/missing')).rejects.toThrow(/isn't a folder/);
    await expect(svc.updateSettings({ backupCopyDir: '/etc' })).rejects.toThrow(/under/);
    await svc.updateSettings({ backupCopyDir: `${share}/`, backupKeep: 2 });
    expect((await settings.get()).backupCopyDir).toBe(share);
  });

  it('backs up on schedule, keeps the newest, copies them and reports status', async () => {
    await svc.reportStatus();
    expect((await status.get('backup')).state).toBe('up');
    for (let i = 0; i < 3; i++) await svc.run('scheduled');
    const { items } = await svc.list();
    expect(items.filter((b) => b.kind === 'scheduled')).toHaveLength(2);
    expect(items[0]!.size).toBeGreaterThan(0);
    const copies = (await readdir(share)).filter((n) => !n.startsWith('.'));
    expect(copies.sort()).toEqual(items.map((b) => b.id).sort());
    expect(await svc.last()).toMatchObject({ ok: true, kind: 'scheduled' });
    expect(await status.get('backup')).toMatchObject({ state: 'up' });

    // Two days without a daily backup: overdue.
    now += 2 * 86_400_000;
    await svc.reportStatus();
    expect((await status.get('backup')).state).toBe('degraded');
    now = Date.now();

    // The copy folder disappears: the backup is kept, the failure shows.
    await svc.updateSettings({ backupCopyDir: null });
    await settings.update({ backupCopyDir: join(share, 'gone') });
    await expect(svc.run('scheduled')).rejects.toThrow(/Copying to .* failed/);
    expect(await status.get('backup')).toMatchObject({ state: 'down' });
    const log = await searchActivity(db, { action: 'backup.create' });
    expect(log.items[0]).toMatchObject({ result: 'error' });
    await settings.update({ backupCopyDir: null });
    await svc.run('manual');
    expect((await status.get('backup')).state).toBe('up');
  });

  it('has reported the status by the time the result can be read', async () => {
    const before = await svc.last();
    const seen: unknown[] = [];
    const set = vi.spyOn(status, 'set').mockImplementation(async () => {
      seen.push(await svc.last());
      return true;
    });
    await svc.run('manual');
    set.mockRestore();
    expect(seen).toEqual([before]);
    expect(await svc.last()).not.toEqual(before);
  });

  it('makes a safety backup before asking for a restore', async () => {
    const target = (await svc.list()).items.find((b) => b.kind === 'scheduled')!;
    await expect(svc.requestRestore('20260101T000000Z-manual-abcdef', user)).rejects.toThrow(
      /no backup/,
    );
    const r = await svc.requestRestore(target.id, user);
    const pending = JSON.parse(await readFile(join(dataDir, 'restore', 'pending.json'), 'utf8'));
    expect(pending.backup).toBe(target.id);
    const { items, pendingRestore } = await svc.list();
    expect(pendingRestore).toBe(target.id);
    expect(items.find((b) => b.id === r.safetyBackup)?.label).toBe(`Before restoring ${target.id}`);
    await expect(svc.delete(target.id, user)).rejects.toThrow(/about to be restored/);
    await svc.delete(r.safetyBackup, user);
    await expect(svc.delete(r.safetyBackup, user)).rejects.toThrow(/no backup/);
    await expect(svc.delete('../../etc', user)).rejects.toThrow(/no backup/);
  });
});
