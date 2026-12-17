import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DB_URL, createTestDatabase } from '../test/db.js';
import { runMigrations } from './migrate.js';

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
    const r = await runMigrations({ databaseUrl: db.url, dataDir, coreVersion: '1.0.0', log });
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

  it('is idempotent and records the previous version', async () => {
    const r = await runMigrations({ databaseUrl: db.url, dataDir, coreVersion: '1.1.0', log });
    expect(r.applied).toBe(0);
    expect(r.backupFile).toBeNull();
    expect(r.previousVersion).toBe('1.0.0');
  });

  it('takes a pg_dump backup before applying pending migrations to an existing DB', async () => {
    // Simulate an older install by forgetting the newest applied migration.
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    await c.query(
      `delete from drizzle.__drizzle_migrations where id = (select max(id) from drizzle.__drizzle_migrations)`,
    );
    // Make the forgotten migration re-runnable.
    await c.query('drop table core.meta; drop table core.settings; drop schema core');
    await c.end();

    const r = await runMigrations({ databaseUrl: db.url, dataDir, coreVersion: '1.2.0', log });
    expect(r.applied).toBe(1);
    expect(r.backupFile).toMatch(/pre-migrate-.*-to-1\.2\.0\.dump$/);
    expect(await readdir(join(dataDir, 'backups'))).toHaveLength(1);
  });

  it('serializes concurrent migrators with the advisory lock', async () => {
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        runMigrations({ databaseUrl: db.url, dataDir, coreVersion: '1.2.0', log }),
      ),
    );
    expect(results.every((r) => r.applied === 0)).toBe(true);
  });
});
