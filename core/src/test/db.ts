import { randomBytes } from 'node:crypto';
import pg from 'pg';

/**
 * Integration-test helper: creates a throwaway database on the server given by
 * COLONY_TEST_DATABASE_URL (the dev or CI TimescaleDB) and drops it afterwards.
 */
export const TEST_DB_URL = process.env.COLONY_TEST_DATABASE_URL;

export async function createTestDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  if (!TEST_DB_URL) throw new Error('COLONY_TEST_DATABASE_URL is not set');
  const name = `colony_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: TEST_DB_URL });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const url = new URL(TEST_DB_URL);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    drop: async () => {
      const c = new pg.Client({ connectionString: TEST_DB_URL });
      await c.connect();
      await c.query(`drop database if exists ${name} with (force)`);
      await c.end();
    },
  };
}

// In CI the integration suite must run; fail loudly instead of silently skipping it.
if (process.env.COLONY_REQUIRE_DB_TESTS === '1' && !TEST_DB_URL) {
  throw new Error('COLONY_REQUIRE_DB_TESTS=1 but COLONY_TEST_DATABASE_URL is not set');
}
