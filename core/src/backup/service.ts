import { constants } from 'node:fs';
import { access, cp, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';
import { eq } from 'drizzle-orm';
import type { Json } from '@colony/sdk';
import { recordActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { meta } from '../db/schema/index.js';
import type { JobService } from '../hub/jobs.js';
import type { StatusService } from '../hub/status.js';
import type { Scheduler } from '../scheduler/scheduler.js';
import type { AllSettings, SettingsStore } from '../settings/settings.js';
import {
  createBackup,
  isBackupId,
  listBackups,
  PENDING_RESTORE,
  requestRestore,
  type BackupKind,
  type BackupManifest,
} from './backups.js';

/**
 * Scheduled and on-demand backups (ARCHITECTURE §5.11) on the Phase 6 engine: a job queue
 * (`core.backup`, one at a time, visible in Admin → Jobs), a cron schedule in Colony's time
 * zone, retention, an optional copy into a mounted folder, and the `backup` status subject.
 * Restores are requested here and happen at the next start (§4.3).
 */

export const QUEUE = 'core.backup';
/** Manual backups kept (scheduled ones follow the backupKeep setting). */
export const MANUAL_KEEP = 10;
/** Where a copy folder may be: mounts made for it, never Colony's own files or the system. */
export const COPY_ROOTS = ['/backups', '/mnt', '/media'];
const LAST_KEY = 'backup.last';

export class BackupError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid' | 'busy',
    message: string,
  ) {
    super(message);
  }
}

export interface LastBackup {
  at: string;
  ok: boolean;
  kind: BackupKind;
  id?: string;
  error?: string;
}

export interface BackupView extends BackupManifest {
  /** Total size in bytes. */
  size: number;
}

/** Check a copy folder: absolute, under one of COPY_ROOTS, an existing writable directory. */
export async function checkCopyDir(raw: string, roots: string[] = COPY_ROOTS): Promise<string> {
  const dir = normalize(raw.trim()).replace(/\/+$/, '');
  if (!isAbsolute(dir) || !roots.some((r) => dir === r || dir.startsWith(`${r}/`))) {
    throw new BackupError(
      'invalid',
      `Use a folder under ${roots.join(', ')} (mount your share there in docker-compose.yml).`,
    );
  }
  const s = await stat(dir).catch(() => null);
  if (!s?.isDirectory()) throw new BackupError('invalid', `${dir} isn't a folder Colony can see.`);
  try {
    await access(dir, constants.W_OK);
  } catch {
    throw new BackupError('invalid', `Colony can't write to ${dir}.`);
  }
  return dir;
}

export class BackupService {
  private scheduleId: string | null = null;
  private scheduled = '';

  constructor(
    private readonly d: {
      db: Db;
      databaseUrl: string;
      dataDir: string;
      coreVersion: string;
      settings: SettingsStore;
      jobs: JobService;
      status: StatusService;
      scheduler: Scheduler;
      log: { warn(o: object, m?: string): void; info(o: object, m?: string): void };
      now?: () => number;
      copyRoots?: string[];
    },
  ) {}

  /** Stop Colony so Docker's restart policy starts it again (tests replace this). */
  restart: () => void = () => process.kill(process.pid, 'SIGTERM');

  private now() {
    return this.d.now?.() ?? Date.now();
  }

  async start(): Promise<void> {
    await this.d.jobs.define(
      QUEUE,
      { owner: 'core', title: 'Backup', retries: 1, timeoutSec: 3600, concurrency: 1 },
      async (data, ctx) => {
        const kind = (data as { kind?: BackupKind }).kind === 'manual' ? 'manual' : 'scheduled';
        await ctx.progress(0.05, 'Backing up the database and data folder');
        return this.run(kind, (data as { label?: string }).label);
      },
    );
    this.d.settings.onChange((s) => this.schedule(s));
    this.schedule(await this.d.settings.get());
    await this.reportStatus();
  }

  stop(): void {
    if (this.scheduleId) this.d.scheduler.cancel(this.scheduleId);
    this.scheduleId = null;
  }

  private schedule(s: AllSettings) {
    // The zone is part of it: the hour is in Colony's time zone, fixed when the cron job is made.
    const key = `${s.backupSchedule}|${s.backupHour}|${s.timezone}`;
    if (key === this.scheduled) return;
    this.scheduled = key;
    if (this.scheduleId) this.d.scheduler.cancel(this.scheduleId);
    this.scheduleId = null;
    if (s.backupSchedule !== 'off') {
      const expr = `0 ${s.backupHour} * * ${s.backupSchedule === 'weekly' ? '0' : '*'}`;
      this.scheduleId = this.d.scheduler.cron(
        expr,
        () =>
          this.enqueue('scheduled').catch((err: unknown) =>
            this.d.log.warn({ err }, 'could not queue the scheduled backup'),
          ),
        { owner: 'core', name: 'scheduled-backup' },
      );
    }
    void this.reportStatus().catch(() => {});
  }

  /** Queue a backup; returns the job id. */
  async enqueue(
    kind: 'manual' | 'scheduled',
    actor?: { type: string; id?: string | null },
  ): Promise<string> {
    return this.d.jobs.enqueue(QUEUE, { kind } as Json, {
      title: kind === 'manual' ? 'Backup (manual)' : 'Backup (scheduled)',
      ...(actor ? { actor } : {}),
    });
  }

  /** Make a backup now (the job handler; also used before a restore). */
  async run(
    kind: 'manual' | 'scheduled',
    label?: string,
    protect?: string[],
  ): Promise<BackupManifest> {
    const s = await this.d.settings.get();
    const keep = kind === 'scheduled' ? s.backupKeep : MANUAL_KEEP;
    try {
      const b = await createBackup({
        databaseUrl: this.d.databaseUrl,
        dataDir: this.d.dataDir,
        kind,
        label: label ?? '',
        coreVersion: this.d.coreVersion,
        keep,
        protect,
      });
      let copyError: string | undefined;
      if (s.backupCopyDir) {
        try {
          await this.copy(b, s.backupCopyDir, keep);
        } catch (err) {
          copyError = `Copying to ${s.backupCopyDir} failed: ${(err as Error).message}`;
        }
      }
      await recordActivity(this.d.db, {
        actorType: 'system',
        action: 'backup.create',
        subject: b.id,
        result: copyError ? 'error' : 'ok',
        details: { kind, label: b.label, ...(copyError ? { error: copyError } : {}) },
      });
      await this.setLast({
        at: new Date(this.now()).toISOString(),
        ok: !copyError,
        kind,
        id: b.id,
        ...(copyError ? { error: copyError } : {}),
      });
      if (copyError) throw new Error(copyError);
      return b;
    } catch (err) {
      const message = (err as Error).message.slice(0, 500);
      if (!message.startsWith('Copying to')) {
        await recordActivity(this.d.db, {
          actorType: 'system',
          action: 'backup.create',
          result: 'error',
          details: { kind, error: message },
        });
        await this.setLast({
          at: new Date(this.now()).toISOString(),
          ok: false,
          kind,
          error: message,
        });
      }
      throw err;
    }
  }

  private async copy(b: BackupManifest, dir: string, keep: number) {
    const target = await checkCopyDir(dir, this.d.copyRoots);
    const tmp = join(target, `.tmp-${b.id}`);
    await rm(tmp, { recursive: true, force: true });
    await cp(join(this.d.dataDir, 'backups', b.id), tmp, { recursive: true });
    await rename(tmp, join(target, b.id));
    // Same retention as the data folder: keep what's kept there, plus older copies up to `keep`.
    const kept = new Set(
      (await listBackups(this.d.dataDir)).filter((x) => x.kind === b.kind).map((x) => x.id),
    );
    const others = (await readdir(target))
      .filter((n) => isBackupId(n) && n.includes(`-${b.kind}-`) && !kept.has(n))
      .sort()
      .reverse();
    for (const old of others.slice(Math.max(keep - kept.size, 0)))
      await rm(join(target, old), { recursive: true });
  }

  /** The status first: the Backups page stops asking once `last` changes. */
  private async setLast(last: LastBackup) {
    await this.reportStatus(last);
    await this.d.db
      .insert(meta)
      .values({ key: LAST_KEY, value: last })
      .onConflictDoUpdate({ target: meta.key, set: { value: last, updatedAt: new Date() } });
  }

  async last(): Promise<LastBackup | null> {
    const [r] = await this.d.db.select().from(meta).where(eq(meta.key, LAST_KEY));
    return (r?.value as LastBackup | undefined) ?? null;
  }

  /** The `backup` status subject: failed → down, overdue → degraded, off → unknown. */
  async reportStatus(result?: LastBackup): Promise<void> {
    const s = await this.d.settings.get();
    const last = result ?? (await this.last());
    const set = (state: 'up' | 'degraded' | 'down' | 'unknown', reason: string) =>
      this.d.status.set({ subject: 'backup', source: 'core', state, reason });
    if (last && !last.ok) return void (await set('down', `The last backup failed: ${last.error}`));
    if (s.backupSchedule === 'off') {
      return void (await set('unknown', 'Scheduled backups are off.'));
    }
    const period = (s.backupSchedule === 'weekly' ? 7 : 1) * 86_400_000;
    const lastOk = (await listBackups(this.d.dataDir))[0];
    const age = lastOk ? this.now() - Date.parse(lastOk.createdAt) : Infinity;
    // A schedule just turned on isn't overdue until its first run had a chance.
    if (age > period + 3 * 3_600_000 && last) {
      return void (await set('degraded', 'The scheduled backup is overdue.'));
    }
    await set('up', lastOk ? 'The last backup worked.' : 'Waiting for the first backup.');
  }

  async list(): Promise<{ items: BackupView[]; pendingRestore: string | null }> {
    const items = (await listBackups(this.d.dataDir)).map((b) => ({
      ...b,
      size: b.files.db.size + b.files.data.size,
    }));
    return { items, pendingRestore: await this.pendingRestore() };
  }

  private async pendingRestore(): Promise<string | null> {
    const raw = await readFile(join(this.d.dataDir, 'restore', PENDING_RESTORE), 'utf8').catch(
      () => null,
    );
    if (!raw) return null;
    try {
      return (JSON.parse(raw) as { backup?: string }).backup ?? null;
    } catch {
      return null;
    }
  }

  async delete(id: string, actor: { actorType: 'user'; actorId: string }): Promise<void> {
    if (!isBackupId(id)) throw new BackupError('not_found', `There's no backup ${id}.`);
    if ((await this.pendingRestore()) === id)
      throw new BackupError('busy', 'This backup is about to be restored.');
    const dir = join(this.d.dataDir, 'backups', id);
    if (!(await stat(dir).catch(() => null)))
      throw new BackupError('not_found', `There's no backup ${id}.`);
    await rm(dir, { recursive: true });
    await recordActivity(this.d.db, {
      ...actor,
      action: 'backup.delete',
      subject: id,
      result: 'ok',
    });
  }

  /**
   * Ask the next start to restore `id`. A backup of the current state is made first, so the
   * restore itself can be undone. The caller restarts Colony.
   */
  async requestRestore(
    id: string,
    actor: { actorType: 'user'; actorId: string },
  ): Promise<{ safetyBackup: string }> {
    if (!isBackupId(id) || !(await listBackups(this.d.dataDir)).some((b) => b.id === id))
      throw new BackupError('not_found', `There's no backup ${id}.`);
    // The safety backup is a manual one too: it must not push out the backup being restored.
    const safety = await this.run('manual', `Before restoring ${id}`, [id]);
    await requestRestore(
      this.d.dataDir,
      id,
      `Restore requested from the web UI (safety backup ${safety.id})`,
    );
    await recordActivity(this.d.db, {
      ...actor,
      action: 'backup.restore.request',
      subject: id,
      result: 'ok',
      details: { safetyBackup: safety.id },
    });
    return { safetyBackup: safety.id };
  }

  /** Settings for Admin → Backups; the copy folder is checked before it's saved. */
  async updateSettings(patch: {
    backupSchedule?: AllSettings['backupSchedule'];
    backupHour?: number;
    backupKeep?: number;
    backupCopyDir?: string | null;
  }): Promise<void> {
    const next = { ...patch };
    if (patch.backupCopyDir)
      next.backupCopyDir = await checkCopyDir(patch.backupCopyDir, this.d.copyRoots);
    if (patch.backupCopyDir === '') next.backupCopyDir = null;
    await this.d.settings.update(next);
  }
}
