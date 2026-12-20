import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { pgEnv } from '../db/backup.js';

const run = promisify(execFile);

/**
 * Full backups (ARCHITECTURE §5.11): the database (`pg_dump` custom format) plus the files in
 * the data folder that belong with it, under `<data>/backups/<id>/` with a manifest. The
 * pre-update backup (Phase 6) and later scheduled backups (Phase 8) use the same format.
 *
 * Restoring happens only at startup, before migrations and before anything else touches the
 * database: something writes `<data>/restore/pending.json` naming a backup, and the next start
 * restores it (`restorePending`). That's how the updater rolls back a failed upgrade.
 */

/** Files and folders in the data folder that a backup carries. Not: `backups/` (itself),
 * `secrets/` (the master key never sits next to the data it opens), `cache/` (rebuilt). */
export const DATA_ENTRIES = ['modules', 'uploads', 'certs', 'setup-code.txt'] as const;

export const BACKUP_KINDS = ['pre-update', 'manual', 'scheduled'] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];

const ID = /^[0-9]{8}T[0-9]{6}Z-(pre-update|manual|scheduled)-[0-9a-f]{6}$/;
export const isBackupId = (id: string) => ID.test(id);

const Manifest = z.object({
  format: z.literal(1),
  id: z.string().regex(ID),
  kind: z.enum(BACKUP_KINDS),
  createdAt: z.string(),
  coreVersion: z.string(),
  /** e.g. "1.2.0 → 1.3.0" for a pre-update backup. */
  label: z.string().max(200),
  files: z.object({
    db: z.object({ name: z.literal('db.dump'), size: z.number(), sha256: z.string() }),
    data: z.object({ name: z.literal('data.tar.gz'), size: z.number(), sha256: z.string() }),
  }),
  dataEntries: z.array(z.string()),
});
export type BackupManifest = z.infer<typeof Manifest>;

const backupsDir = (dataDir: string) => join(dataDir, 'backups');
const restoreDir = (dataDir: string) => join(dataDir, 'restore');
export const PENDING_RESTORE = 'pending.json';

async function sha256(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

/** Make a full backup. Keeps the newest `keep` backups of the same kind. */
export async function createBackup(opts: {
  databaseUrl: string;
  dataDir: string;
  kind: BackupKind;
  label: string;
  coreVersion: string;
  keep?: number;
  /** Backups that making room for this one must not delete (the one about to be restored). */
  protect?: string[];
  now?: Date;
}): Promise<BackupManifest> {
  const now = opts.now ?? new Date();
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  const id = `${stamp}-${opts.kind}-${randomBytes(3).toString('hex')}`;
  const root = backupsDir(opts.dataDir);
  const dir = join(root, id);
  // Written under a temporary name: a half-written backup is never listed or restored.
  const tmp = join(root, `.tmp-${id}`);
  await mkdir(tmp, { recursive: true, mode: 0o700 });
  try {
    const db = join(tmp, 'db.dump');
    await run('pg_dump', ['--format=custom', '--no-owner', `--file=${db}`], {
      env: pgEnv(opts.databaseUrl),
      maxBuffer: 16 * 1024 * 1024,
    });
    // tar won't write an empty archive; uploads/ is made on the first upload anyway.
    await mkdir(join(opts.dataDir, 'uploads'), { recursive: true });
    const present: string[] = [];
    for (const e of DATA_ENTRIES) if (await exists(join(opts.dataDir, e))) present.push(e);
    const data = join(tmp, 'data.tar.gz');
    await run('tar', ['-czf', data, '-C', opts.dataDir, ...present]);
    const manifest: BackupManifest = {
      format: 1,
      id,
      kind: opts.kind,
      createdAt: now.toISOString(),
      coreVersion: opts.coreVersion,
      label: opts.label.slice(0, 200),
      files: {
        db: { name: 'db.dump', size: (await stat(db)).size, sha256: await sha256(db) },
        data: { name: 'data.tar.gz', size: (await stat(data)).size, sha256: await sha256(data) },
      },
      dataEntries: present,
    };
    await writeFile(join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    await rename(tmp, dir);
    await prune(opts.dataDir, opts.kind, opts.keep ?? 3, [id, ...(opts.protect ?? [])]);
    return manifest;
  } catch (err) {
    await rm(tmp, { recursive: true, force: true });
    throw err;
  }
}

/** Every complete backup, newest first. */
export async function listBackups(dataDir: string): Promise<BackupManifest[]> {
  const names = await readdir(backupsDir(dataDir)).catch(() => [] as string[]);
  const out: BackupManifest[] = [];
  for (const n of names.filter(isBackupId)) {
    const m = await readManifest(dataDir, n).catch(() => null);
    if (m) out.push(m);
  }
  // Newest first: by time (ms), then id (two backups can share a second).
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

export async function readManifest(dataDir: string, id: string): Promise<BackupManifest> {
  if (!isBackupId(id)) throw new Error(`not a backup id: ${id}`);
  const raw = await readFile(join(backupsDir(dataDir), id, 'manifest.json'), 'utf8');
  const m = Manifest.parse(JSON.parse(raw));
  if (m.id !== id) throw new Error(`backup ${id}: manifest names ${m.id}`);
  return m;
}

/**
 * Keep the newest `keep` of a kind. Never deleted: the one just made (first in `spare`,
 * whatever the clock says) and any other backup named there.
 */
async function prune(dataDir: string, kind: BackupKind, keep: number, spare: string[]) {
  const mine = (await listBackups(dataDir)).filter((b) => b.kind === kind && !spare.includes(b.id));
  for (const b of mine.slice(Math.max(keep - 1, 0)))
    await rm(join(backupsDir(dataDir), b.id), { recursive: true });
}

// ---- restore ------------------------------------------------------------------------------

const PendingRestore = z.object({
  backup: z.string().regex(ID),
  reason: z.string().max(500),
  requestedAt: z.string(),
});
export type PendingRestore = z.infer<typeof PendingRestore>;

/** Ask the next start to restore `backup`. (The updater writes the same file.) */
export async function requestRestore(dataDir: string, backup: string, reason: string) {
  await readManifest(dataDir, backup); // must exist and be complete
  await mkdir(restoreDir(dataDir), { recursive: true, mode: 0o700 });
  const body: PendingRestore = { backup, reason, requestedAt: new Date().toISOString() };
  const tmp = join(restoreDir(dataDir), `.${PENDING_RESTORE}.tmp`);
  await writeFile(tmp, JSON.stringify(body), { mode: 0o600 });
  await rename(tmp, join(restoreDir(dataDir), PENDING_RESTORE));
}

export type RestoreResult = PendingRestore & { manifest: BackupManifest; restoredAt: string };

/**
 * At startup, before migrations: restore the backup named in `restore/pending.json`, if any.
 * The database is restored into a new database that replaces the current one only once the
 * restore has fully worked, so a failed restore leaves the current database as it was. A
 * failure throws: the core must not start on data it was told to replace. The request stays,
 * so the next start tries again.
 */
export async function restorePending(opts: {
  databaseUrl: string;
  dataDir: string;
  log: { info: (o: object, msg: string) => void; warn: (o: object, msg: string) => void };
}): Promise<RestoreResult | null> {
  const file = join(restoreDir(opts.dataDir), PENDING_RESTORE);
  const raw = await readFile(file, 'utf8').catch(() => null);
  if (raw === null) return null;
  const req = PendingRestore.parse(JSON.parse(raw));
  const manifest = await readManifest(opts.dataDir, req.backup);
  const dir = join(backupsDir(opts.dataDir), manifest.id);
  for (const f of [manifest.files.db, manifest.files.data]) {
    if ((await sha256(join(dir, f.name))) !== f.sha256) {
      throw new Error(`backup ${manifest.id}: ${f.name} is damaged (checksum mismatch)`);
    }
  }
  opts.log.info({ backup: manifest.id, reason: req.reason }, 'restoring backup');
  await restoreDatabase(opts.databaseUrl, join(dir, manifest.files.db.name));
  await restoreData(opts.dataDir, join(dir, manifest.files.data.name));
  const result: RestoreResult = { ...req, manifest, restoredAt: new Date().toISOString() };
  // Kept as a record (the activity log entry is written once the database is up).
  await writeFile(
    join(restoreDir(opts.dataDir), `done-${manifest.id}.json`),
    JSON.stringify(result),
    {
      mode: 0o600,
    },
  );
  await rm(file);
  opts.log.info({ backup: manifest.id }, 'backup restored');
  return result;
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

/**
 * pg_restore into `<db>_restore` (TimescaleDB's procedure: extension, pre_restore, restore,
 * post_restore), then swap it in place of `<db>` and drop the old one.
 */
export async function restoreDatabase(databaseUrl: string, dumpFile: string) {
  const url = new URL(databaseUrl);
  const name = decodeURIComponent(url.pathname.slice(1));
  const temp = `${name}_restore`;
  const old = `${name}_replaced`;
  const maintenance = new URL(databaseUrl);
  maintenance.pathname = '/postgres';
  const pg = (await import('pg')).default;
  const admin = new pg.Client({ connectionString: maintenance.toString() });
  await admin.connect();
  try {
    await admin.query(`drop database if exists ${ident(temp)} with (force)`);
    await admin.query(`create database ${ident(temp)}`);
    const target = new URL(databaseUrl);
    target.pathname = `/${encodeURIComponent(temp)}`;
    const c = new pg.Client({ connectionString: target.toString() });
    await c.connect();
    try {
      await c.query('create extension if not exists timescaledb');
      await c.query('select timescaledb_pre_restore()');
    } finally {
      await c.end();
    }
    try {
      await run('pg_restore', ['--no-owner', '--exit-on-error', `--dbname=${temp}`, dumpFile], {
        env: { ...pgEnv(target.toString()), PGOPTIONS: '--client-min-messages=warning' },
        maxBuffer: 16 * 1024 * 1024,
      });
    } catch (err) {
      await admin.query(`drop database if exists ${ident(temp)} with (force)`).catch(() => {});
      const e = err as { stderr?: string; message: string };
      throw new Error(`pg_restore failed: ${(e.stderr || e.message).trim().slice(0, 2000)}`, {
        cause: err,
      });
    }
    const c2 = new pg.Client({ connectionString: target.toString() });
    await c2.connect();
    try {
      await c2.query('select timescaledb_post_restore()');
    } finally {
      await c2.end();
    }
    // The swap. Nothing else may be connected (the core hasn't started its pool yet).
    await admin.query(`drop database if exists ${ident(old)} with (force)`);
    await admin.query(
      `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`,
      [name],
    );
    await admin.query(`alter database ${ident(name)} rename to ${ident(old)}`);
    await admin.query(`alter database ${ident(temp)} rename to ${ident(name)}`);
    await admin.query(`drop database ${ident(old)} with (force)`);
  } finally {
    await admin.end();
  }
}

/** Put the backed-up data entries back exactly: each is removed, then extracted. */
async function restoreData(dataDir: string, archive: string) {
  for (const e of DATA_ENTRIES) await rm(join(dataDir, e), { recursive: true, force: true });
  await run('tar', ['-xzf', archive, '-C', dataDir]);
}

/** Restores done at earlier starts, not yet written to the activity log. */
export async function takeRestoreRecords(dataDir: string): Promise<RestoreResult[]> {
  const dir = restoreDir(dataDir);
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) =>
    /^done-.*\.json$/.test(n),
  );
  const out: RestoreResult[] = [];
  for (const n of names.sort()) {
    const raw = await readFile(join(dir, n), 'utf8').catch(() => null);
    if (raw) out.push(JSON.parse(raw) as RestoreResult);
    await rm(join(dir, n), { force: true });
  }
  return out;
}
