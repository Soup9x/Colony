import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import { RpcError } from '@colony/sdk/ipc';
import type { Db } from '../db/client.js';
import { pgEnv } from '../db/backup.js';
import { secrets } from '../db/schema/index.js';
import type { SecretBox } from '../secrets/secretBox.js';

const run = promisify(execFile);

/**
 * Per-module database isolation (ARCHITECTURE §6.4).
 *
 * Each module gets a schema `mod_<id>` owned by its own LOGIN role `colony_mod_<id>`, and
 * its SQL runs on connections that log in as that role. (Running module SQL on the core's
 * connection with `SET ROLE` is not safe: the SQL could simply `RESET ROLE`.) The role has
 * no rights outside its schema, so Postgres itself keeps modules out of core tables and out
 * of each other's data.
 */

export const MODULE_DB_LIMITS = {
  statementTimeoutMs: 30_000,
  migrationTimeoutMs: 10 * 60_000,
  maxRows: 10_000,
  /** Size of one result as Postgres sends it (text), before it is parsed. */
  maxResultBytes: 64 * 1024 * 1024,
  connectionsPerModule: 2,
};

export const schemaName = (id: string) => `mod_${id.replace(/-/g, '_')}`;
export const roleName = (id: string) => `colony_mod_${id.replace(/-/g, '_')}`;
const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
const PASSWORD_OWNER = 'core:module-db';

export interface ModuleMigration {
  name: string;
  sql: string;
  sha256: string;
}

export class ModuleDbError extends Error {}

/**
 * Make the module's role own everything in its schema again. A restored backup
 * (a full backup restored with `pg_restore --no-owner`) leaves the module's tables owned by
 * Colony's own role, and the module would lose access to its data.
 */
async function giveBack(client: pg.PoolClient, schema: string, role: string) {
  const rels = await client.query<{ name: string; kind: string }>(
    `SELECT c.relname AS name, c.relkind AS kind FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_roles o ON o.oid = c.relowner
     WHERE n.nspname = $1 AND o.rolname <> $2 AND c.relkind IN ('r', 'p', 'f', 'v', 'm', 'S')
       AND NOT (c.relkind = 'S' AND EXISTS (
         SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype IN ('a', 'i')))`,
    [schema, role],
  );
  const verb: Record<string, string> = {
    r: 'TABLE',
    p: 'TABLE',
    f: 'FOREIGN TABLE',
    v: 'VIEW',
    m: 'MATERIALIZED VIEW',
    S: 'SEQUENCE',
  };
  for (const r of rels.rows) {
    await client.query(
      `ALTER ${verb[r.kind]} ${ident(schema)}.${ident(r.name)} OWNER TO ${ident(role)}`,
    );
  }
  const funcs = await client.query<{ name: string; args: string; kind: string }>(
    `SELECT p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args, p.prokind AS kind
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       JOIN pg_roles o ON o.oid = p.proowner
     WHERE n.nspname = $1 AND o.rolname <> $2`,
    [schema, role],
  );
  for (const f of funcs.rows) {
    const what = f.kind === 'p' ? 'PROCEDURE' : f.kind === 'a' ? 'AGGREGATE' : 'FUNCTION';
    await client.query(
      `ALTER ${what} ${ident(schema)}.${ident(f.name)}(${f.args}) OWNER TO ${ident(role)}`,
    );
  }
  const types = await client.query<{ name: string; kind: string }>(
    `SELECT t.typname AS name, t.typtype AS kind FROM pg_type t
       JOIN pg_namespace n ON n.oid = t.typnamespace
       JOIN pg_roles o ON o.oid = t.typowner
     WHERE n.nspname = $1 AND o.rolname <> $2 AND t.typtype IN ('e', 'd', 'c', 'r')
       AND (t.typrelid = 0 OR (SELECT relkind FROM pg_class WHERE oid = t.typrelid) = 'c')
       AND t.typelem = 0 AND NOT EXISTS (SELECT 1 FROM pg_type a WHERE a.typarray = t.oid)`,
    [schema, role],
  );
  for (const t of types.rows) {
    await client.query(
      `ALTER ${t.kind === 'd' ? 'DOMAIN' : 'TYPE'} ${ident(schema)}.${ident(t.name)} OWNER TO ${ident(role)}`,
    );
  }
}

/**
 * A query that stops keeping rows once the result is over the limits, so a module can't make
 * the core hold an unbounded result in memory. (node-postgres collects every row before it
 * hands over the result; a row limit on the portal would end the query early too, but
 * Postgres plans such queries without parallel workers.) Rows that still arrive after that
 * are dropped as they come; `onOverflow` is called once, to cancel the statement.
 */
export class CappedQuery extends pg.Query {
  overflow: 'rows' | 'bytes' | null = null;
  private seen = 0;
  private bytes = 0;

  constructor(
    config: pg.QueryConfig,
    private readonly limits: { maxRows: number; maxBytes: number },
    private readonly onOverflow: () => void,
    callback: (err: Error | undefined, result: pg.QueryResult) => void,
  ) {
    super(config, callback as never);
  }

  /** Called by the client for every row, with the raw fields (text, Buffer or null). */
  handleDataRow(msg: { fields: (string | Buffer | null)[] }): void {
    if (this.overflow) return;
    this.seen++;
    for (const f of msg.fields) if (f !== null) this.bytes += f.length;
    if (this.seen > this.limits.maxRows) this.overflow = 'rows';
    else if (this.bytes > this.limits.maxBytes) this.overflow = 'bytes';
    if (this.overflow) {
      const kept = (this as unknown as { _result?: { rows?: unknown[] } })._result;
      if (kept?.rows) kept.rows.length = 0; // the result is refused: free what was collected
      this.onOverflow();
      return;
    }
    (pg.Query.prototype as unknown as { handleDataRow(m: unknown): void }).handleDataRow.call(
      this,
      msg,
    );
  }
}

export class ModuleDb {
  private readonly pools = new Map<string, Promise<pg.Pool>>();

  constructor(
    private readonly adminUrl: string,
    private readonly db: Db,
    private readonly adminPool: pg.Pool,
    private readonly secretBox: SecretBox,
  ) {}

  /** Create (or repair) the role and schema, and set a fresh password. Idempotent. */
  async provision(id: string): Promise<void> {
    const role = roleName(id);
    const schema = schemaName(id);
    const password = randomBytes(24).toString('base64url');
    const client = await this.adminPool.connect();
    try {
      await client.query('BEGIN');
      const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      const attrs = `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT ${MODULE_DB_LIMITS.connectionsPerModule + 2}`;
      // Passwords can't be bind parameters in DDL; it's our own base64url string.
      if (!exists.rowCount)
        await client.query(`CREATE ROLE ${ident(role)} ${attrs} PASSWORD '${password}'`);
      else await client.query(`ALTER ROLE ${ident(role)} ${attrs} PASSWORD '${password}'`);
      await client.query(`ALTER ROLE ${ident(role)} SET search_path = ${ident(schema)}`);
      await client.query(
        `CREATE SCHEMA IF NOT EXISTS ${ident(schema)} AUTHORIZATION ${ident(role)}`,
      );
      await client.query(`ALTER SCHEMA ${ident(schema)} OWNER TO ${ident(role)}`);
      await client.query(`REVOKE ALL ON SCHEMA ${ident(schema)} FROM PUBLIC`);
      await client.query(
        `CREATE TABLE IF NOT EXISTS ${ident(schema)}._colony_migrations (name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`,
      );
      await client.query(`ALTER TABLE ${ident(schema)}._colony_migrations OWNER TO ${ident(role)}`);
      await giveBack(client, schema, role);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    const sealed = this.secretBox.seal(password, `${PASSWORD_OWNER}:${id}`);
    await this.db
      .insert(secrets)
      .values({ owner: PASSWORD_OWNER, name: id, value: sealed })
      .onConflictDoUpdate({ target: [secrets.owner, secrets.name], set: { value: sealed } });
    await this.closePool(id); // old connections used the old password
  }

  /** The connection string that logs in as the module's own role. */
  private async moduleUrl(id: string): Promise<string> {
    const [row] = await this.db
      .select({ value: secrets.value })
      .from(secrets)
      .where(and(eq(secrets.owner, PASSWORD_OWNER), eq(secrets.name, id)));
    if (!row) throw new RpcError('This module has no database yet.', 'ERR_DB');
    const url = new URL(this.adminUrl);
    url.username = roleName(id);
    url.password = this.secretBox.open(row.value, `${PASSWORD_OWNER}:${id}`);
    return url.toString();
  }

  /** One per module, also for calls at the same time: more would use up its connections. */
  private pool(id: string): Promise<pg.Pool> {
    const existing = this.pools.get(id);
    if (existing) return existing;
    const opening = this.openPool(id);
    this.pools.set(id, opening);
    opening.catch(() => {
      if (this.pools.get(id) === opening) this.pools.delete(id);
    });
    return opening;
  }

  private async openPool(id: string): Promise<pg.Pool> {
    const pool = new pg.Pool({
      connectionString: await this.moduleUrl(id),
      max: MODULE_DB_LIMITS.connectionsPerModule,
      idleTimeoutMillis: 30_000,
    });
    pool.on('error', () => {});
    return pool;
  }

  /**
   * Run `fn` in a transaction as the module role, with a server-side statement timeout set by
   * us on every call (the module could change its own role defaults) and a cancel from the
   * admin connection as a backstop.
   */
  private async asModule<T>(
    id: string,
    timeoutMs: number,
    fn: (c: pg.PoolClient, pid: number) => Promise<T>,
  ): Promise<T> {
    const client = await (await this.pool(id)).connect();
    let pid: number | undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      pid = ((await client.query('SELECT pg_backend_pid() AS pid')).rows[0] as { pid: number }).pid;
      await client.query('BEGIN');
      await client.query(`SET LOCAL statement_timeout = ${Math.floor(timeoutMs)}`);
      timer = setTimeout(() => {
        void this.adminPool.query('SELECT pg_cancel_backend($1)', [pid]).catch(() => {});
      }, timeoutMs + 2_000);
      const out = await fn(client, pid);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      clearTimeout(timer);
      client.release();
    }
  }

  /** sdk.db.query: one statement (extended protocol), parameters bound, rows capped. */
  async query(
    id: string,
    sql: string,
    params: unknown[],
  ): Promise<{ rows: unknown[]; rowCount: number }> {
    try {
      return await this.asModule(id, MODULE_DB_LIMITS.statementTimeoutMs, async (c, pid) => {
        // Over the limits the statement is cancelled from the admin connection: the rest of
        // the result is of no use, and Postgres would otherwise keep sending it.
        let cancel: Promise<unknown> | undefined;
        let q!: CappedQuery;
        const settled = new Promise<pg.QueryResult>((resolve, reject) => {
          // The extended protocol allows exactly one statement. node-postgres would fall back
          // to the simple protocol (which runs `a; b`) when there are no values, so force it.
          // (`queryMode` exists in pg 8.11+; @types/pg doesn't declare it.)
          q = new CappedQuery(
            { text: sql, values: params, queryMode: 'extended' } as pg.QueryConfig,
            {
              maxRows: MODULE_DB_LIMITS.maxRows,
              maxBytes: MODULE_DB_LIMITS.maxResultBytes,
            },
            () => {
              cancel = this.adminPool.query('SELECT pg_cancel_backend($1)', [pid]).catch(() => {});
            },
            (err, res) => (err ? reject(err) : resolve(res)),
          );
          c.query(q);
        });
        const r = await settled.catch((err: unknown) => {
          if (!q.overflow) throw err;
          return null; // cancelled by us
        });
        // Before the connection is used again: a cancel that lands later would hit whatever
        // runs on it next. (One that finds the session idle does nothing.)
        await cancel;
        if (q.overflow === 'rows') {
          throw new RpcError(
            `Query returned more than ${MODULE_DB_LIMITS.maxRows} rows; add a LIMIT.`,
            'ERR_TOO_LARGE',
          );
        }
        if (q.overflow === 'bytes') {
          throw new RpcError(
            `Query returned more than ${Math.round(MODULE_DB_LIMITS.maxResultBytes / 1024 / 1024)} MB; select fewer rows or columns.`,
            'ERR_TOO_LARGE',
          );
        }
        return { rows: r!.rows, rowCount: r!.rowCount ?? r!.rows.length };
      });
    } catch (err) {
      if (err instanceof RpcError) throw err;
      const e = err as { message?: string; code?: string };
      throw new RpcError(
        `Database error: ${e.message ?? String(err)}`,
        'ERR_DB',
        undefined,
        e.code ? { sqlstate: e.code } : undefined,
      );
    }
  }

  async appliedMigrations(id: string): Promise<Map<string, string>> {
    // As the module's own role, never the admin one: the module owns this table and could
    // replace it with a view whose functions would then run with the core's privileges.
    const r = await (
      await this.pool(id)
    ).query<{ name: string; sha256: string }>(
      `SELECT name, sha256 FROM ${ident(schemaName(id))}._colony_migrations ORDER BY name`,
    );
    return new Map(r.rows.map((x) => [x.name, x.sha256]));
  }

  /**
   * Apply pending migrations in one transaction as the module role; bookkeeping lives in the
   * module's own schema so it commits atomically with the migrations. Already applied files
   * must not change.
   */
  async migrate(id: string, migrations: ModuleMigration[]): Promise<string[]> {
    const applied = await this.appliedMigrations(id);
    for (const m of migrations) {
      const sha = applied.get(m.name);
      if (sha && sha !== m.sha256) {
        throw new ModuleDbError(
          `Migration ${m.name} was changed after it was applied. Add a new migration instead.`,
        );
      }
    }
    const pending = migrations.filter((m) => !applied.has(m.name));
    if (!pending.length) return [];
    try {
      await this.asModule(id, MODULE_DB_LIMITS.migrationTimeoutMs, async (c) => {
        for (const m of pending) {
          await c.query(m.sql); // simple protocol: migration files may hold several statements
          await c.query(`INSERT INTO _colony_migrations (name, sha256) VALUES ($1, $2)`, [
            m.name,
            m.sha256,
          ]);
          // A migration must not leave the module's search path or role pointing elsewhere.
          await c.query(`SET LOCAL search_path = ${ident(schemaName(id))}`);
        }
      });
    } catch (err) {
      throw new ModuleDbError(`Migration failed: ${(err as Error).message}`, { cause: err });
    }
    return pending.map((m) => m.name);
  }

  /** pg_dump of the module's schema (custom format). */
  async snapshot(id: string, file: string): Promise<void> {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await run('pg_dump', ['--format=custom', `--schema=${schemaName(id)}`, `--file=${file}`], {
      env: pgEnv(this.adminUrl),
      maxBuffer: 16 * 1024 * 1024,
    });
  }

  /**
   * Replace the module's schema with a snapshot (data and migration bookkeeping).
   *
   * The snapshot holds what the module made: defaults, index expressions and triggers that
   * call its own functions run while the data loads. So it is loaded as the module's role,
   * never as Colony's (`--role` wouldn't do: that is `SET ROLE`, which SQL can undo). Only
   * the empty schema is made by Colony, since the module may not create one.
   */
  async restore(id: string, file: string): Promise<void> {
    const schema = schemaName(id);
    const role = roleName(id);
    const moduleUrl = await this.moduleUrl(id);
    await this.closePool(id);
    const { stdout } = await run('pg_restore', ['--list', file], { maxBuffer: 16 * 1024 * 1024 });
    const list = `${file}.list`;
    await writeFile(
      list,
      stdout
        .split('\n')
        .filter((line) => !/^\d+; \d+ \d+ SCHEMA - /.test(line))
        .join('\n'),
      { mode: 0o600 },
    );
    try {
      await this.adminPool.query(`DROP SCHEMA IF EXISTS ${ident(schema)} CASCADE`);
      await this.adminPool.query(`CREATE SCHEMA ${ident(schema)} AUTHORIZATION ${ident(role)}`);
      await this.adminPool.query(`REVOKE ALL ON SCHEMA ${ident(schema)} FROM PUBLIC`);
      await run(
        'pg_restore',
        [
          '--exit-on-error',
          '--no-owner',
          '--no-acl',
          `--use-list=${list}`,
          `--dbname=${new URL(moduleUrl).pathname.slice(1)}`,
          file,
        ],
        { env: pgEnv(moduleUrl), maxBuffer: 16 * 1024 * 1024 },
      );
    } finally {
      await rm(list, { force: true });
    }
  }

  /** Drop schema, role and stored password. */
  async drop(id: string): Promise<void> {
    await this.closePool(id);
    const role = roleName(id);
    await this.adminPool.query(`DROP SCHEMA IF EXISTS ${ident(schemaName(id))} CASCADE`);
    const exists = await this.adminPool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    if (exists.rowCount) {
      // Ends any open sessions, then removes everything the role still owns.
      await this.adminPool.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1',
        [role],
      );
      await this.adminPool.query(`DROP OWNED BY ${ident(role)}`);
      await this.adminPool.query(`DROP ROLE ${ident(role)}`);
    }
    await this.db
      .delete(secrets)
      .where(and(eq(secrets.owner, PASSWORD_OWNER), eq(secrets.name, id)));
  }

  async closePool(id: string): Promise<void> {
    const p = this.pools.get(id);
    this.pools.delete(id);
    await p?.then((pool) => pool.end()).catch(() => {});
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.pools.keys()].map((id) => this.closePool(id)));
  }
}
