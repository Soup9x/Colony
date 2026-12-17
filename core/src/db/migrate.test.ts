import { cp, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DB_URL, createTestDatabase } from '../test/db.js';
import { MIGRATIONS_DIR, runMigrations } from './migrate.js';

/** A copy of the migrations folder without the newest migration: an "older release". */
async function olderRelease(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'colony-mig-'));
  await cp(MIGRATIONS_DIR, dir, { recursive: true });
  const journalPath = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalPath, 'utf8'));
  journal.entries.pop();
  await writeFile(journalPath, JSON.stringify(journal));
  return dir;
}

const log = { info: () => {} };

describe.runIf(TEST_DB_URL)('runMigrations (integration)', () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let dataDir: string;

  beforeAll(async () => {
    db = await createTestDatabase();
    dataDir = await mkdtemp(join(tmpdir(), 'colony-data-'));
  });
  afterAll(async () => db?.drop());

  it('migrates a fresh database without taking a backup', async () => {
    const r = await runMigrations({
      databaseUrl: db.url,
      dataDir,
      coreVersion: '1.0.0',
      log,
      migrationsFolder: await olderRelease(),
    });
    expect(r.applied).toBeGreaterThan(0);
    expect(r.backupFile).toBeNull();
    expect(r.previousVersion).toBeNull();

    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    const ext = await c.query(`select 1 from pg_extension where extname = 'timescaledb'`);
    expect(ext.rowCount).toBe(1);
    const tables = await c.query(`select to_regclass('core.settings') as t`);
    expect(tables.rows[0].t).toBe('core.settings');
    await c.end();
  });

  it('takes a pg_dump backup before applying pending migrations to an existing DB', async () => {
    const r = await runMigrations({ databaseUrl: db.url, dataDir, coreVersion: '1.1.0', log });
    expect(r.applied).toBe(1);
    expect(r.previousVersion).toBe('1.0.0');
    expect(r.backupFile).toMatch(/pre-migrate-.*-1\.0\.0-to-1\.1\.0\.dump$/);
    expect(await readdir(join(dataDir, 'backups'))).toHaveLength(1);
  });

  it('is idempotent: nothing pending means no backup', async () => {
    const r = await runMigrations({ databaseUrl: db.url, dataDir, coreVersion: '1.1.0', log });
    expect(r.applied).toBe(0);
    expect(r.backupFile).toBeNull();
  });

  it('serializes concurrent migrators with the advisory lock', async () => {
    const fresh = await createTestDatabase();
    try {
      const results = await Promise.all(
        [1, 2, 3].map(() =>
          runMigrations({ databaseUrl: fresh.url, dataDir, coreVersion: '1.0.0', log }),
        ),
      );
      // Exactly one of them did the work; the others found nothing pending.
      expect(results.filter((r) => r.applied > 0)).toHaveLength(1);
    } finally {
      await fresh.drop();
    }
  });
});
