import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index.js';

export type Db = ReturnType<typeof createDb>['db'];
/** A db handle or a transaction from `db.transaction()`. */
export type DbOrTx = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

export function createDb(databaseUrl: string) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
  // Errors on idle clients (e.g. the DB restarted) must not crash the process; the pool
  // replaces the client on next use.
  pool.on('error', () => {});
  const db = drizzle(pool, { schema });
  return { pool, db };
}

/** Wait until Postgres accepts connections, retrying with backoff (Compose may start us early). */
export async function waitForDb(
  databaseUrl: string,
  opts: { timeoutMs?: number; onRetry?: (err: Error, attempt: number) => void } = {},
): Promise<void> {
  const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
  for (let attempt = 1; ; attempt++) {
    const client = new pg.Client({ connectionString: databaseUrl });
    try {
      await client.connect();
      await client.query('select 1');
      await client.end();
      return;
    } catch (err) {
      await client.end().catch(() => {});
      if (Date.now() > deadline) throw err;
      opts.onRetry?.(err as Error, attempt);
      await new Promise((r) => setTimeout(r, Math.min(500 * attempt, 5_000)));
    }
  }
}
