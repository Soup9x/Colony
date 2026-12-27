import { randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { SecretBox } from '../secrets/secretBox.js';
import { createTestDatabase, TEST_DB_URL } from '../test/db.js';
import { CappedQuery, MODULE_DB_LIMITS, ModuleDb, roleName } from './moduleDb.js';

const mig = (name: string, sql: string) => ({ name, sql, sha256: name + sql.length });

describe.runIf(TEST_DB_URL)('module database isolation (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestDatabase>>;
  let mdb: ModuleDb;
  let pool: ReturnType<typeof createDb>['pool'];
  let dir: string;

  beforeAll(async () => {
    t = await createTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'colony-mdb-'));
    await runMigrations({
      databaseUrl: t.url,
      dataDir: dir,
      coreVersion: '1.0.0',
      log: { info() {} },
    });
    const c = createDb(t.url);
    pool = c.pool;
    mdb = new ModuleDb(t.url, c.db, c.pool, new SecretBox(randomBytes(32)));
    // Roles are cluster-wide: make sure no leftovers from an earlier run exist.
    await mdb.drop('alpha');
    await mdb.drop('beta-mod');
    await mdb.provision('alpha');
    await mdb.provision('beta-mod');
  });
  afterAll(async () => {
    await mdb?.drop('alpha');
    await mdb?.drop('beta-mod');
    await mdb?.closeAll();
    await pool?.end();
    await t?.drop();
  });

  it('runs migrations and queries in the module schema', async () => {
    expect(
      await mdb.migrate('alpha', [
        mig(
          '001_init.sql',
          'CREATE TABLE notes (id serial PRIMARY KEY, body text); CREATE INDEX ON notes (body);',
        ),
      ]),
    ).toEqual(['001_init.sql']);
    await mdb.query('alpha', 'INSERT INTO notes (body) VALUES ($1)', ['hello']);
    const r = await mdb.query('alpha', 'SELECT body FROM notes', []);
    expect(r.rows).toEqual([{ body: 'hello' }]);
    // Re-running applies nothing; changing an applied file is refused.
    expect(
      await mdb.migrate('alpha', [
        mig(
          '001_init.sql',
          'CREATE TABLE notes (id serial PRIMARY KEY, body text); CREATE INDEX ON notes (body);',
        ),
      ]),
    ).toEqual([]);
    await expect(mdb.migrate('alpha', [mig('001_init.sql', 'DROP TABLE notes;')])).rejects.toThrow(
      /changed after it was applied/,
    );
  });

  it('shares one pool between first queries that arrive together', async () => {
    await mdb.closePool('alpha');
    const all = Array.from({ length: 12 }, () => mdb.query('alpha', 'SELECT 1 AS n', []));
    expect((await Promise.all(all)).map((r) => r.rows)).toEqual(all.map(() => [{ n: 1 }]));
  });

  it('keeps modules out of core tables and each other', async () => {
    await mdb.migrate('beta-mod', [
      mig(
        '001_init.sql',
        "CREATE TABLE secrets_b (v text); INSERT INTO secrets_b VALUES ('b-data');",
      ),
    ]);
    const deny = async (sql: string) => {
      const err = await mdb.query('alpha', sql, []).then(
        () => null,
        (e: Error) => e.message,
      );
      expect(err, sql).toMatch(/permission denied|must be|does not exist|not allowed|cannot/);
    };
    await deny('SELECT * FROM core.users');
    await deny('SELECT * FROM core.secrets');
    await deny('SELECT * FROM mod_beta_mod.secrets_b');
    await deny('SET ROLE colony');
    await deny("SELECT set_config('role', 'colony', false)");
    await deny('CREATE TABLE public.x (id int)');
    await deny('CREATE SCHEMA evil');
    await deny("SELECT pg_read_file('/etc/passwd')");
    await deny("COPY notes TO PROGRAM 'id'");
    await deny('SELECT passwd FROM pg_shadow');
    await deny(`ALTER ROLE ${roleName('alpha')} SUPERUSER`);
    await deny('CREATE EXTENSION dblink');
    // RESET ROLE lands on the module role itself, not the core's.
    const who = await mdb.query('alpha', 'SELECT current_user AS u', []);
    expect(who.rows).toEqual([{ u: roleName('alpha') }]);
  });

  it('allows one statement per query, with bound parameters', async () => {
    await expect(mdb.query('alpha', 'SELECT 1; DROP TABLE notes', [])).rejects.toThrow(
      /multiple commands|cannot insert multiple/,
    );
    // ...and the second statement really didn't run.
    expect((await mdb.query('alpha', 'SELECT count(*)::int AS n FROM notes', [])).rows).toEqual([
      { n: 1 },
    ]);
    const r = await mdb.query('alpha', 'SELECT $1::text AS v', ["'; DROP TABLE notes; --"]);
    expect(r.rows).toEqual([{ v: "'; DROP TABLE notes; --" }]);
  });

  it('enforces the statement timeout even if the module changes its own defaults', async () => {
    const saved = MODULE_DB_LIMITS.statementTimeoutMs;
    MODULE_DB_LIMITS.statementTimeoutMs = 300;
    try {
      await mdb.query('alpha', `ALTER ROLE ${roleName('alpha')} SET statement_timeout = 0`, []);
      await mdb.query('alpha', 'SET statement_timeout = 0', []);
      await expect(mdb.query('alpha', 'SELECT pg_sleep(3)', [])).rejects.toThrow(
        /statement timeout/,
      );
    } finally {
      MODULE_DB_LIMITS.statementTimeoutMs = saved;
    }
  });

  it('caps result size', async () => {
    await expect(
      mdb.query('alpha', 'SELECT generate_series(1, 20000) AS n', []),
    ).rejects.toMatchObject({ code: 'ERR_TOO_LARGE', message: expect.stringContaining('rows') });
    // A result far past the cap ends early (cancelled) instead of running to the end, which
    // would take minutes here, or to the statement timeout.
    const rows = MODULE_DB_LIMITS.maxRows;
    MODULE_DB_LIMITS.maxRows = 100;
    try {
      const started = Date.now();
      await expect(
        mdb.query('alpha', 'SELECT n, pg_sleep(0.001) FROM generate_series(1, 300000) AS n', []),
      ).rejects.toMatchObject({ code: 'ERR_TOO_LARGE' });
      expect(Date.now() - started).toBeLessThan(15_000);
    } finally {
      MODULE_DB_LIMITS.maxRows = rows;
    }
    const saved = MODULE_DB_LIMITS.maxResultBytes;
    MODULE_DB_LIMITS.maxResultBytes = 100_000;
    try {
      await expect(
        mdb.query('alpha', "SELECT repeat('x', 1000) AS v FROM generate_series(1, 500)", []),
      ).rejects.toMatchObject({ code: 'ERR_TOO_LARGE', message: expect.stringContaining('MB') });
    } finally {
      MODULE_DB_LIMITS.maxResultBytes = saved;
    }
    // The connections are fine afterwards, and a result at the cap is still whole.
    for (let i = 0; i < 4; i++) {
      expect((await mdb.query('alpha', 'SELECT $1::int AS n', [i])).rows).toEqual([{ n: i }]);
    }
    const full = await mdb.query('alpha', 'SELECT generate_series(1, 10000) AS n', []);
    expect(full.rows).toHaveLength(10_000);
    expect(full.rowCount).toBe(10_000);
  }, 30_000);

  it('rolls back a failed migration batch completely', async () => {
    await expect(
      mdb.migrate('alpha', [
        mig('002_ok.sql', 'CREATE TABLE extra (id int);'),
        mig('003_bad.sql', 'CREATE TABLE broken (id int); SELECT nope();'),
      ]),
    ).rejects.toThrow(/Migration failed/);
    expect([...(await mdb.appliedMigrations('alpha')).keys()]).toEqual(['001_init.sql']);
    await expect(mdb.query('alpha', 'SELECT * FROM extra', [])).rejects.toThrow(/does not exist/);
  });

  it('snapshots and restores a module schema', async () => {
    const file = join(dir, 'alpha.dump');
    await mdb.snapshot('alpha', file);
    await mdb.query('alpha', 'DELETE FROM notes', []);
    await mdb.migrate('alpha', [
      mig(
        '001_init.sql',
        'CREATE TABLE notes (id serial PRIMARY KEY, body text); CREATE INDEX ON notes (body);',
      ),
      mig('002_more.sql', 'ALTER TABLE notes ADD COLUMN x int;'),
    ]);
    await mdb.restore('alpha', file);
    expect((await mdb.query('alpha', 'SELECT body FROM notes', [])).rows).toEqual([
      { body: 'hello' },
    ]);
    expect([...(await mdb.appliedMigrations('alpha')).keys()]).toEqual(['001_init.sql']);
    expect((await mdb.query('alpha', 'SELECT current_user AS u', [])).rows).toEqual([
      { u: roleName('alpha') },
    ]);
  });

  it('heals a module that changed its own password', async () => {
    await mdb.query('alpha', `ALTER ROLE ${roleName('alpha')} PASSWORD 'mine-now'`, []);
    await mdb.closePool('alpha');
    await expect(mdb.query('alpha', 'SELECT 1', [])).rejects.toThrow();
    await mdb.provision('alpha');
    expect((await mdb.query('alpha', 'SELECT 1 AS one', [])).rows).toEqual([{ one: 1 }]);
  });

  it("gives the module its objects back after a restore made them Colony's", async () => {
    await mdb.migrate('beta-mod', [
      mig(
        '050_restore.sql',
        `CREATE TYPE mood AS ENUM ('ok', 'meh');
         CREATE TABLE items (id serial PRIMARY KEY, m mood);
         CREATE SEQUENCE tickets;
         CREATE VIEW item_ids AS SELECT id FROM items;
         CREATE FUNCTION two() RETURNS int LANGUAGE sql AS 'SELECT 2';`,
      ),
    ]);
    // What pg_restore --no-owner leaves behind: everything owned by the admin role.
    const admin = (await pool.query<{ u: string }>('SELECT current_user AS u')).rows[0]!.u;
    for (const stmt of [
      'ALTER TABLE mod_beta_mod.items OWNER TO',
      'ALTER SEQUENCE mod_beta_mod.tickets OWNER TO',
      'ALTER VIEW mod_beta_mod.item_ids OWNER TO',
      'ALTER FUNCTION mod_beta_mod.two() OWNER TO',
      'ALTER TYPE mod_beta_mod.mood OWNER TO',
      'ALTER TABLE mod_beta_mod._colony_migrations OWNER TO',
    ])
      await pool.query(`${stmt} "${admin}"`);
    await expect(mdb.query('beta-mod', 'SELECT * FROM items', [])).rejects.toThrow(/permission/);
    await mdb.provision('beta-mod');
    await mdb.query('beta-mod', "INSERT INTO items (m) VALUES ('ok')", []);
    expect((await mdb.query('beta-mod', 'SELECT id FROM item_ids', [])).rows).toEqual([{ id: 1 }]);
    expect(
      (await mdb.query('beta-mod', "SELECT nextval('tickets') AS n, two() AS t", [])).rows,
    ).toEqual([{ n: '1', t: 2 }]);
  });

  it('drops schema and role on uninstall', async () => {
    await mdb.provision('gone');
    await mdb.drop('gone');
    const r = await pool.query("SELECT 1 FROM pg_roles WHERE rolname = 'colony_mod_gone'");
    expect(r.rowCount).toBe(0);
    const s = await pool.query("SELECT 1 FROM pg_namespace WHERE nspname = 'mod_gone'");
    expect(s.rowCount).toBe(0);
  });
});

describe('a capped query', () => {
  /** Feeds a query what the client would: the columns, then rows, then the end. */
  const run = (rows: (string | null)[][], limits: { maxRows: number; maxBytes: number }) => {
    let overflows = 0;
    let result: { rows: unknown[] } | undefined;
    const q = new CappedQuery(
      { text: 'SELECT 1' },
      limits,
      () => overflows++,
      (_err, res) => (result = res),
    );
    const wire = q as unknown as {
      handleRowDescription(m: unknown): void;
      handleReadyForQuery(c: unknown): void;
    };
    wire.handleRowDescription({ fields: [{ name: 'v', dataTypeID: 25, format: 'text' }] });
    for (const fields of rows) q.handleDataRow({ fields });
    wire.handleReadyForQuery({});
    return { q, overflows, rows: result?.rows };
  };

  it('keeps a result within the limits as it is', () => {
    const r = run([['a'], [null], ['c']], { maxRows: 3, maxBytes: 100 });
    expect(r.q.overflow).toBeNull();
    expect(r.overflows).toBe(0);
    expect(r.rows).toEqual([{ v: 'a' }, { v: null }, { v: 'c' }]);
  });

  it('stops keeping rows past the row limit and asks for a cancel once', () => {
    const many = Array.from({ length: 50 }, (_, i) => [String(i)]);
    const r = run(many, { maxRows: 3, maxBytes: 1000 });
    expect(r.q.overflow).toBe('rows');
    expect(r.overflows).toBe(1);
    expect(r.rows).toEqual([]);
  });

  it('stops keeping rows past the size limit', () => {
    const wide = Array.from({ length: 10 }, () => ['x'.repeat(40)]);
    const r = run(wide, { maxRows: 100, maxBytes: 100 });
    expect(r.q.overflow).toBe('bytes');
    expect(r.overflows).toBe(1);
    expect(r.rows).toEqual([]);
  });
});
