import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { dumpDatabase } from './backup.js';

/** core/migrations — same relative path from src/db (dev) and dist/db (built). */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

/** Arbitrary constant: only one core process may migrate at a time. */
const MIGRATION_LOCK_ID = 7_265_481_001;

export type MigrationResult = {
  applied: number;
  backupFile: string | null;
  previousVersion: string | null;
};

/**
 * Apply pending core migrations under an advisory lock. If the database already has data
 * and something is pending, take a pg_dump first; if that dump fails, nothing is migrated.
 * Also records the running core version in core.meta and returns the previous one.
 */
export async function runMigrations(opts: {
  databaseUrl: string;
  dataDir: string;
  coreVersion: string;
  log: { info: (o: object, msg: string) => void };
  /** Override for tests. */
  migrationsFolder?: string;
}): Promise<MigrationResult> {
  const migrationsFolder = opts.migrationsFolder ?? MIGRATIONS_DIR;
  const client = new pg.Client({ connectionString: opts.databaseUrl });
  await client.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);

    const files = readMigrationFiles({ migrationsFolder });
    const last = await lastAppliedMillis(client);
    const pending = files.filter((m) => last === null || m.folderMillis > last);
    const previousVersion = await readMetaVersion(client);

    let backupFile: string | null = null;
    if (pending.length > 0 && last !== null) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      opts.log.info({ pending: pending.length }, 'backing up database before migrating');
      backupFile = await dumpDatabase(opts.databaseUrl, opts.dataDir, {
        prefix: 'pre-migrate',
        // Timestamp first so name order is chronological across versions.
        label: `${stamp}-${previousVersion ?? 'unknown'}-to-${opts.coreVersion}`,
      });
    }

    if (pending.length > 0) {
      await migrate(drizzle(client), { migrationsFolder });
      opts.log.info({ applied: pending.length }, 'database migrated');
    }

    await client.query(
      `insert into core.meta (key, value, updated_at) values ('core_version', $1, now())
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [JSON.stringify(opts.coreVersion)],
    );
    return { applied: pending.length, backupFile, previousVersion };
  } finally {
    await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => {});
    await client.end();
  }
}

async function lastAppliedMillis(client: pg.Client): Promise<number | null> {
  const exists = await client.query(`select to_regclass('drizzle.__drizzle_migrations') as t`);
  if (!exists.rows[0]?.t) return null;
  const r = await client.query(
    'select created_at from drizzle.__drizzle_migrations order by created_at desc limit 1',
  );
  return r.rows[0] ? Number(r.rows[0].created_at) : null;
}

async function readMetaVersion(client: pg.Client): Promise<string | null> {
  const exists = await client.query(`select to_regclass('core.meta') as t`);
  if (!exists.rows[0]?.t) return null;
  const r = await client.query(`select value from core.meta where key = 'core_version'`);
  return (r.rows[0]?.value as string | undefined) ?? null;
}
