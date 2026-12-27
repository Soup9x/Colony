import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { TEST_DB_URL, createTestDatabase } from '../test/db.js';
import {
  createBackup,
  listBackups,
  readManifest,
  requestRestore,
  restorePending,
  takeRestoreRecords,
} from './backups.js';

const log = { info: () => {}, warn: () => {} };

async function query<T = Record<string, unknown>>(
  url: string,
  sql: string,
  params: unknown[] = [],
) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(sql, params)).rows as T[];
  } finally {
    await c.end();
  }
}

describe.runIf(TEST_DB_URL)('backups (integration)', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let dataDir: string;

  beforeAll(async () => {
    db = await createTestDatabase();
    dataDir = await mkdtemp(join(tmpdir(), 'colony-backup-'));
    await runMigrations({ databaseUrl: db.url, dataDir, coreVersion: '1.0.0', log });
  });
  afterAll(async () => {
    await db?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('backs up, and a restore at startup puts the database and data files back', async () => {
    // Before: a setting, metrics in the hypertable, a module file and an upload.
    await query(db.url, `insert into core.settings (key, value) values ('theme', '"dark"')`);
    await query(
      db.url,
      `insert into metrics.samples (time, module_id, key, value)
       select now() - (i || ' minutes')::interval, 'm', 'cpu', i from generate_series(1, 50) i`,
    );
    await mkdir(join(dataDir, 'modules', 'apps', '1.0.0'), { recursive: true });
    await writeFile(join(dataDir, 'modules', 'apps', '1.0.0', 'manifest.json'), '{"v":"1.0.0"}');
    await mkdir(join(dataDir, 'uploads'), { recursive: true });
    await writeFile(join(dataDir, 'uploads', 'bg.png'), 'png');
    await mkdir(join(dataDir, 'secrets'), { recursive: true });
    await writeFile(join(dataDir, 'secrets', 'master.key'), 'key');

    const b = await createBackup({
      databaseUrl: db.url,
      dataDir,
      kind: 'pre-update',
      label: '1.0.0 → 1.1.0',
      coreVersion: '1.0.0',
    });
    expect(b.dataEntries).toEqual(['modules', 'uploads']);
    expect(b.files.data.size).toBeGreaterThan(0);
    expect(await readManifest(dataDir, b.id)).toEqual(b);
    expect((await listBackups(dataDir)).map((x) => x.id)).toEqual([b.id]);
    // No half-written leftovers, and the master key isn't in it.
    expect((await readdir(join(dataDir, 'backups'))).filter((n) => n.startsWith('.'))).toEqual([]);

    // After: the "new version" changes everything.
    await query(db.url, `update core.settings set value = '"light"' where key = 'theme'`);
    await query(db.url, `delete from metrics.samples`);
    await query(db.url, `create table core.from_the_new_version (x int)`);
    await rm(join(dataDir, 'modules', 'apps', '1.0.0'), { recursive: true });
    await mkdir(join(dataDir, 'modules', 'apps', '2.0.0'), { recursive: true });
    await writeFile(join(dataDir, 'modules', 'apps', '2.0.0', 'manifest.json'), '{"v":"2.0.0"}');
    await writeFile(join(dataDir, 'secrets', 'master.key'), 'key, untouched by a restore');
    // Someone still connected (the restore must not be blocked by it).
    const lingering = new pg.Client({ connectionString: db.url });
    await lingering.connect();
    lingering.on('error', () => {});

    expect(await restorePending({ databaseUrl: db.url, dataDir, log })).toBeNull();
    await requestRestore(dataDir, b.id, 'update to 1.1.0 failed');
    const r = await restorePending({ databaseUrl: db.url, dataDir, log });
    await lingering.end().catch(() => {});
    expect(r?.manifest.id).toBe(b.id);

    const theme = await query(db.url, `select value from core.settings where key = 'theme'`);
    expect(theme[0]?.value).toBe('dark');
    const n = await query<{ n: string }>(db.url, 'select count(*) as n from metrics.samples');
    expect(Number(n[0]?.n)).toBe(50);
    const extra = await query(db.url, `select to_regclass('core.from_the_new_version') as t`);
    expect(extra[0]?.t).toBeNull();
    // TimescaleDB is out of restore mode and the hypertable is still one.
    const restoring = await query<{ r: string }>(
      db.url,
      `select current_setting('timescaledb.restoring') as r`,
    );
    expect(restoring[0]?.r).toBe('off');
    const ht = await query(
      db.url,
      `select 1 from timescaledb_information.hypertables where hypertable_name = 'samples'`,
    );
    expect(ht).toHaveLength(1);
    // Only one database of that name remains (the temporary and replaced ones are gone).
    const name = new URL(db.url).pathname.slice(1);
    const dbs = await query<{ datname: string }>(
      TEST_DB_URL!,
      `select datname from pg_database where datname like $1`,
      [`${name}%`],
    );
    expect(dbs.map((d) => d.datname)).toEqual([name]);

    expect(await readdir(join(dataDir, 'modules', 'apps'))).toEqual(['1.0.0']);
    expect(await readFile(join(dataDir, 'uploads', 'bg.png'), 'utf8')).toBe('png');
    expect(await readFile(join(dataDir, 'secrets', 'master.key'), 'utf8')).toBe(
      'key, untouched by a restore',
    );

    // Done once: the request is gone; the record is handed over once.
    expect(await restorePending({ databaseUrl: db.url, dataDir, log })).toBeNull();
    const records = await takeRestoreRecords(dataDir);
    expect(records.map((x) => [x.backup, x.reason])).toEqual([[b.id, 'update to 1.1.0 failed']]);
    expect(await takeRestoreRecords(dataDir)).toEqual([]);
    // A whole dump and restore: seconds on a busy machine.
  }, 30_000);

  it('refuses a damaged backup and leaves the database and the request alone', async () => {
    const b = await createBackup({
      databaseUrl: db.url,
      dataDir,
      kind: 'manual',
      label: 'test',
      coreVersion: '1.0.0',
    });
    await query(db.url, `update core.settings set value = '"blue"' where key = 'theme'`);
    await writeFile(join(dataDir, 'backups', b.id, 'db.dump'), 'not a dump');
    await requestRestore(dataDir, b.id, 'test');
    await expect(restorePending({ databaseUrl: db.url, dataDir, log })).rejects.toThrow(/damaged/);
    const theme = await query(db.url, `select value from core.settings where key = 'theme'`);
    expect(theme[0]?.value).toBe('blue');
    expect(await readdir(join(dataDir, 'restore'))).toContain('pending.json');
    await rm(join(dataDir, 'restore', 'pending.json'));
  });

  it('keeps only the newest backups of a kind and never lists a bad id', async () => {
    for (let i = 0; i < 4; i++) {
      await createBackup({
        databaseUrl: db.url,
        dataDir,
        kind: 'pre-update',
        label: `n${i}`,
        coreVersion: '1.0.0',
        keep: 2,
        now: new Date(Date.UTC(2030, 0, 1, 0, 0, i)),
      });
    }
    const pre = (await listBackups(dataDir)).filter((b) => b.kind === 'pre-update');
    expect(pre.map((b) => b.label)).toEqual(['n3', 'n2']);
    await expect(requestRestore(dataDir, '../../etc', 'x')).rejects.toThrow(/not a backup id/);
  });
});
