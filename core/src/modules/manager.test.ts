import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Manifest } from '@colony/sdk';
import { activityLog, moduleKv, modules } from '../db/schema/index.js';
import { TEST_DB_URL } from '../test/db.js';
import { createManagerHarness } from '../test/modules.js';
import { makePackage, testManifest } from '../test/packages.js';
import { ModuleError, upgradeOutcome } from './manager.js';
import { schemaName } from './moduleDb.js';
import { readPackage } from './package.js';

const uid = Math.random().toString(36).slice(2, 7);
const SYS = { actorType: 'system' as const };

interface BackendOpts {
  /** Object literal source for `services` (provider side). */
  services?: string;
  onUpgrade?: string;
  onInstall?: string;
  top?: string;
  migrateSettings?: string;
}

describe.runIf(TEST_DB_URL)('module lifecycle (integration)', () => {
  let h: Awaited<ReturnType<typeof createManagerHarness>>;
  beforeAll(async () => {
    h = await createManagerHarness();
  });
  afterAll(async () => h?.close());

  /** Package builder: backend with an `evalBody` widget that runs sdk calls passed as a function body. */
  const pkg = (
    id: string,
    version: string,
    extra: {
      manifest?: Partial<Manifest>;
      files?: Record<string, string>;
      backend?: BackendOpts;
    } = {},
  ) => {
    // Hooks leave markers in kv; widgets let tests look inside the running module.
    const code = `
      ${extra.backend?.top ?? ''}
      export default {
        async onInstall(sdk) { await sdk.kv.set('installed', true); ${extra.backend?.onInstall ?? ''} },
        async onEnable(sdk) {
          await sdk.kv.set('enabled-' + sdk.module.version, true);
          if (sdk.module.id.startsWith('listener-')) {
            sdk.events.subscribe('thing.*', async (e) => {
              const seen = (await sdk.kv.get('seen')) ?? [];
              await sdk.kv.set('seen', [...seen, [e.type, e.source, e.payload]]);
            });
          }
        },
        jobs: {
          count: async (data, ctx) => {
            await ctx.progress(0.5, 'counting');
            return { counted: data.n * 2, jobId: ctx.jobId };
          },
        },
        async onDisable(sdk) { await sdk.kv.set('disabled', true); },
        async onUpgrade(sdk, v) { await sdk.kv.set('upgraded', v); ${extra.backend?.onUpgrade ?? ''} },
        ${extra.backend?.migrateSettings ? `migrateSettings(from, to, s) { ${extra.backend.migrateSettings} },` : ''}
        ${extra.backend?.services ? `services: ${extra.backend.services},` : ''}
        widgets: {
          sql: async (o, { sdk }) => (await sdk.db.query(o.sql, o.params ?? [])).rows,
          kv: async (o, { sdk }) => sdk.kv.get(o.key),
          settings: async (o, { sdk }) => sdk.settings.get(),
          version: async (o, { sdk }) => sdk.module.version,
          call: async (o, { sdk }) => {
            try {
              const [area, fn] = o.fn.split('.');
              return { ok: (await sdk[area][fn](...o.args)) ?? null };
            } catch (e) { return { error: e.code, message: e.message }; }
          },
          svc: async (o, { sdk }) => {
            try { return await sdk.services.call(o.ref, o.method, o.args); }
            catch (e) { return { error: e.code, message: e.message }; }
          },
        },
      };`;
    return readPackage(
      makePackage(testManifest({ id, version, ...extra.manifest }), {
        'backend.js': code,
        ...extra.files,
      }),
    );
  };
  const call = (id: string, provider: string, options: Record<string, unknown> = {}) =>
    h.manager.supervisor
      .worker(id)!
      .call('widget', { provider, options: options as never, widgetId: 't' });
  const state = (id: string) => h.manager.view(id);

  it('installs a module without permissions straight to enabled, running onInstall and onEnable', async () => {
    const id = `plain-${uid}`;
    const v = await h.manager.install(
      pkg(id, '1.0.0', { files: { 'migrations/001_init.sql': 'CREATE TABLE notes (body text);' } }),
      { source: 'upload', approve: false, actor: SYS },
    );
    expect(v.state).toBe('enabled');
    expect(v.run.state).toBe('running');
    expect(await call(id, 'kv', { key: 'installed' })).toBe(true);
    expect(await call(id, 'kv', { key: 'enabled-1.0.0' })).toBe(true);
    await call(id, 'sql', { sql: 'INSERT INTO notes VALUES ($1)', params: ['first'] });
    expect(await call(id, 'sql', { sql: 'SELECT body FROM notes' })).toEqual([{ body: 'first' }]);

    await h.manager.disable(id, SYS);
    expect(state(id).run.state).toBe('stopped');
    await h.manager.enable(id, SYS);
    expect(await call(id, 'kv', { key: 'disabled' })).toBe(true);
    const log = await h.db
      .select()
      .from(activityLog)
      .where(eq(activityLog.subject, `module:${id}`));
    expect(log.map((l) => l.action)).toEqual(
      expect.arrayContaining(['module.install', 'module.disable', 'module.enable']),
    );
  });

  it('waits for permission approval before running anything', async () => {
    const id = `perm-${uid}`;
    const v = await h.manager.install(
      pkg(id, '1.0.0', {
        manifest: { permissions: { network: ['api.example.com'], secrets: true } },
        files: { 'migrations/001_init.sql': 'CREATE TABLE notes (body text);' },
      }),
      { source: 'upload', approve: false, actor: SYS },
    );
    expect(v.state).toBe('pending_approval');
    expect(v.run.state).toBe('stopped');
    // Its migrations are its code too: nothing of them ran yet.
    const table = async () =>
      (await h.db.execute(sql`SELECT to_regclass(${`${schemaName(id)}.notes`})::text AS t`)).rows[0]
        ?.t;
    expect(await table()).toBeNull();
    expect(v.pendingPermissions.map((p) => p.key)).toEqual(['network:api.example.com', 'secrets']);
    await expect(h.manager.enable(id, SYS)).rejects.toMatchObject({ code: 'not_approved' });
    expect(h.manager.context(id)?.permissions).toEqual({});

    const after = await h.manager.approve(id, SYS);
    expect(after.state).toBe('enabled');
    expect(after.permissions.map((p) => p.key)).toEqual(['network:api.example.com', 'secrets']);
    expect(await call(id, 'kv', { key: 'installed' })).toBe(true);
    expect(await table()).toBe(`${schemaName(id)}.notes`);
    expect(await call(id, 'sql', { sql: 'SELECT count(*)::int AS n FROM notes' })).toEqual([
      { n: 0 },
    ]);
  });

  it('keeps a module waiting for approval when its migrations fail', async () => {
    const id = `permbad-${uid}`;
    await h.manager.install(
      pkg(id, '1.0.0', {
        manifest: { permissions: { secrets: true } },
        files: { 'migrations/001_init.sql': 'SELECT no_such_function();' },
      }),
      { source: 'upload', approve: false, actor: SYS },
    );
    await expect(h.manager.approve(id, SYS)).rejects.toMatchObject({ code: 'install_failed' });
    expect(state(id).state).toBe('pending_approval');
    expect(h.manager.context(id)?.permissions).toEqual({});
    await h.manager.uninstall(id, { exportData: false, actor: SYS });
  });

  it('upgrades: migrations, settings migration, onUpgrade, and a rollback that restores data', async () => {
    const id = `up-${uid}`;
    const settingsSchema = {
      type: 'object' as const,
      properties: { greeting: { type: 'string', default: 'hello' } },
    };
    await h.manager.install(
      pkg(id, '1.0.0', {
        manifest: { settingsSchema },
        files: { 'migrations/001_init.sql': 'CREATE TABLE notes (body text);' },
      }),
      { source: 'upload', approve: false, actor: SYS },
    );
    await h.manager.updateSettings(id, { greeting: 'hi' }, SYS);
    expect(await call(id, 'settings')).toEqual({ greeting: 'hi' });
    await call(id, 'sql', { sql: "INSERT INTO notes VALUES ('kept')" });

    const v2Schema = {
      type: 'object' as const,
      properties: { salutation: { type: 'string' }, loud: { type: 'boolean', default: false } },
    };
    const v = await h.manager.upgrade(
      pkg(id, '2.0.0', {
        manifest: { settingsSchema: v2Schema },
        files: {
          'migrations/001_init.sql': 'CREATE TABLE notes (body text);',
          'migrations/002_stars.sql': 'ALTER TABLE notes ADD COLUMN stars int NOT NULL DEFAULT 0;',
        },
        backend: { migrateSettings: 'return { salutation: s.greeting };' },
      }),
      { source: 'upload', approve: false, actor: SYS },
    );
    expect(v.version).toBe('2.0.0');
    expect(v.previousVersion).toBe('1.0.0');
    expect(v.canRollback).toBe(true);
    expect(await call(id, 'version')).toBe('2.0.0');
    expect(await call(id, 'kv', { key: 'upgraded' })).toEqual({ from: '1.0.0', to: '2.0.0' });
    expect(await call(id, 'settings')).toEqual({ salutation: 'hi', loud: false });
    expect(await call(id, 'sql', { sql: 'SELECT body, stars FROM notes' })).toEqual([
      { body: 'kept', stars: 0 },
    ]);
    await call(id, 'sql', { sql: "INSERT INTO notes VALUES ('after upgrade', 5)" });

    const back = await h.manager.rollback(id, SYS);
    expect(back.version).toBe('1.0.0');
    expect(back.canRollback).toBe(false);
    expect(await call(id, 'version')).toBe('1.0.0');
    expect(await call(id, 'settings')).toEqual({ greeting: 'hi' });
    // Data is back to the pre-upgrade snapshot (no stars column, no later rows).
    expect(await call(id, 'sql', { sql: 'SELECT * FROM notes' })).toEqual([{ body: 'kept' }]);
  });

  describe('a failed upgrade restores the old version and its data', () => {
    const cases: [string, Parameters<typeof pkg>[2]][] = [
      [
        'onUpgrade throws after migrations ran',
        {
          backend: {
            onUpgrade:
              "await sdk.db.query('INSERT INTO notes VALUES ($1)', ['written by v2']); throw new Error('upgrade hook exploded');",
          },
        },
      ],
      [
        'the new version crashes on load',
        { backend: { top: "throw new Error('v2 cannot load');" } },
      ],
      [
        'a new migration fails',
        {
          files: {
            'migrations/002_bad.sql':
              'ALTER TABLE notes ADD COLUMN x int; SELECT no_such_function();',
          },
        },
      ],
    ];
    for (const [name, extra] of cases) {
      it(name, async () => {
        const id = `fail-${cases.findIndex((c) => c[0] === name)}-${uid}`;
        await h.manager.install(
          pkg(id, '1.0.0', {
            files: { 'migrations/001_init.sql': 'CREATE TABLE notes (body text);' },
          }),
          { source: 'upload', approve: false, actor: SYS },
        );
        await h.manager.updateSettings(id, { mood: 'calm' }, SYS);
        await call(id, 'sql', { sql: "INSERT INTO notes VALUES ('precious')" });

        const files = {
          'migrations/001_init.sql': 'CREATE TABLE notes (body text);',
          'migrations/002_ok.sql': 'ALTER TABLE notes ADD COLUMN v2 int;',
          ...extra?.files,
        };
        if (extra?.files?.['migrations/002_bad.sql'])
          delete (files as Record<string, string>)['migrations/002_ok.sql'];
        const err = await h.manager
          .upgrade(pkg(id, '2.0.0', { ...extra, files }), {
            source: 'upload',
            approve: false,
            actor: SYS,
          })
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ModuleError);
        expect((err as ModuleError).code).toBe('upgrade_failed');
        expect((err as Error).message).toMatch(/Version 1\.0\.0 and its data were restored/);

        const v = state(id);
        expect(v.version).toBe('1.0.0');
        expect(v.state).toBe('enabled');
        expect(v.run.state).toBe('running');
        expect(await call(id, 'version')).toBe('1.0.0');
        expect(await call(id, 'settings')).toEqual({ mood: 'calm' });
        expect(await call(id, 'sql', { sql: 'SELECT * FROM notes' })).toEqual([
          { body: 'precious' },
        ]);
        const [row] = await h.db.select().from(modules).where(eq(modules.id, id));
        expect(row?.version).toBe('1.0.0');
        const audit = await h.db
          .select()
          .from(activityLog)
          .where(eq(activityLog.subject, `module:${id}`));
        expect(audit.some((a) => a.action === 'module.upgrade' && a.result === 'error')).toBe(true);
      });
    }
  });

  it('holds an upgrade that adds permissions until approved, keeping the old version running', async () => {
    const id = `grow-${uid}`;
    await h.manager.install(pkg(id, '1.0.0'), { source: 'upload', approve: false, actor: SYS });
    const pending = await h.manager.upgrade(
      pkg(id, '1.1.0', { manifest: { permissions: { network: ['api.example.com'] } } }),
      { source: 'upload', approve: false, actor: SYS },
    );
    expect(pending.version).toBe('1.0.0');
    expect(pending.pendingVersion).toBe('1.1.0');
    expect(pending.pendingPermissions.map((p) => p.key)).toEqual(['network:api.example.com']);
    expect(await call(id, 'version')).toBe('1.0.0');

    const done = await h.manager.approve(id, SYS);
    expect(done.version).toBe('1.1.0');
    expect(done.pendingVersion).toBeNull();
    expect(h.manager.context(id)?.permissions).toEqual({ network: ['api.example.com'] });
    expect(await call(id, 'version')).toBe('1.1.0');
  });

  it("runs the upgrade's hooks with the new version's manifest and permissions", async () => {
    const id = `newperm-${uid}`;
    await h.manager.install(pkg(id, '1.0.0'), { source: 'upload', approve: false, actor: SYS });
    const v2 = () =>
      pkg(id, '2.0.0', {
        manifest: { permissions: { secrets: true } },
        backend: {
          onUpgrade:
            "await sdk.secrets.set('token', 'made-by-' + sdk.module.version); await sdk.kv.set('secret', await sdk.secrets.get('token'));",
        },
      });
    // The old version may not use what only the new one asks for...
    expect(
      await call(id, 'call', { fn: 'secrets.set', args: ['token', 'too-early'] }),
    ).toMatchObject({ error: 'ERR_PERMISSION' });
    // ...and the new one gets it once the admin approves, in time for onUpgrade.
    const done = await h.manager.upgrade(v2(), { source: 'upload', approve: true, actor: SYS });
    expect(done.version).toBe('2.0.0');
    expect(await call(id, 'kv', { key: 'secret' })).toBe('made-by-2.0.0');
    expect(h.manager.context(id)?.permissions).toEqual({ secrets: true });
  });

  it('says so when the data could not be put back after a failed upgrade', async () => {
    const id = `norestore-${uid}`;
    await h.manager.install(
      pkg(id, '1.0.0', { files: { 'migrations/001_init.sql': 'CREATE TABLE notes (body text);' } }),
      { source: 'upload', approve: false, actor: SYS },
    );
    const restore = h.manager.moduleDb.restore.bind(h.manager.moduleDb);
    h.manager.moduleDb.restore = () => Promise.reject(new Error('disk full'));
    try {
      const err = await h.manager
        .upgrade(
          pkg(id, '2.0.0', {
            files: { 'migrations/001_init.sql': 'CREATE TABLE notes (body text);' },
            backend: { onUpgrade: "throw new Error('upgrade hook exploded');" },
          }),
          { source: 'upload', approve: false, actor: SYS },
        )
        .catch((e: unknown) => e);
      expect((err as ModuleError).code).toBe('upgrade_failed');
      expect((err as Error).message).toMatch(/putting its data back failed \(disk full\)/);
      expect((err as Error).message).not.toMatch(/were restored/);
      expect(state(id).version).toBe('1.0.0');
      // Not started on data in an unknown state; the admin restarts it.
      expect(state(id).run.state).toBe('stopped');
      const audit = await h.db
        .select()
        .from(activityLog)
        .where(eq(activityLog.subject, `module:${id}`));
      expect(
        audit.find((a) => a.action === 'module.upgrade' && a.result === 'error')?.details,
      ).toMatchObject({ dataRestored: false, restoreError: 'disk full' });
    } finally {
      h.manager.moduleDb.restore = restore;
    }
    expect((await h.manager.restart(id, SYS)).run.state).toBe('running');
  });

  it('explains unmet requirements, refuses downgrades and protects dependencies', async () => {
    await expect(
      h.manager.install(
        pkg(`needy-${uid}`, '1.0.0', {
          manifest: { requires: { core: '>=2.0.0', modules: { [`missing-${uid}`]: '^1' } } },
        }),
        { source: 'upload', approve: false, actor: SYS },
      ),
    ).rejects.toThrow(
      /Needs Colony >=2\.0\.0; this is Colony 1\.2\.0\. Needs the "missing-.*" module \(\^1\)\. Install it first\./,
    );

    const base = `base-${uid}`;
    await h.manager.install(pkg(base, '1.0.0'), { source: 'upload', approve: false, actor: SYS });
    await h.manager.install(
      pkg(`dep-${uid}`, '1.0.0', { manifest: { requires: { modules: { [base]: '^1' } } } }),
      { source: 'upload', approve: false, actor: SYS },
    );
    await expect(h.manager.uninstall(base, { exportData: false, actor: SYS })).rejects.toThrow(
      /Uninstall .* first/,
    );
    await expect(
      h.manager.upgrade(pkg(base, '0.9.0'), { source: 'upload', approve: false, actor: SYS }),
    ).rejects.toMatchObject({ code: 'downgrade' });
  });

  it('validates settings against the schema', async () => {
    const id = `cfg-${uid}`;
    await h.manager.install(
      pkg(id, '1.0.0', {
        manifest: {
          settingsSchema: {
            type: 'object',
            properties: { port: { type: 'integer', minimum: 1, maximum: 65535 } },
          },
        },
      }),
      { source: 'upload', approve: false, actor: SYS },
    );
    await expect(h.manager.updateSettings(id, { port: 99999 }, SYS)).rejects.toMatchObject({
      code: 'invalid_settings',
    });
    await h.manager.updateSettings(id, { port: 8080 }, SYS);
    expect(await call(id, 'settings')).toEqual({ port: 8080 });
  });

  it('undoes an install whose onInstall fails', async () => {
    const id = `bad-${uid}`;
    await expect(
      h.manager.install(
        pkg(id, '1.0.0', {
          files: { 'migrations/001_init.sql': 'CREATE TABLE t (x int);' },
          backend: { onInstall: "throw new Error('nope');" },
        }),
        { source: 'upload', approve: false, actor: SYS },
      ),
    ).rejects.toMatchObject({ code: 'install_failed' });
    expect(h.manager.get(id)).toBeUndefined();
    const r = await h.pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [
      `colony_mod_bad_${uid}`,
    ]);
    expect(r.rowCount).toBe(0);
    expect(existsSync(join(h.dataDir, 'modules', id))).toBe(false);
  });

  it('uninstalls with an export and leaves nothing behind', async () => {
    const id = `bye-${uid}`;
    await h.manager.install(
      pkg(id, '1.0.0', { files: { 'migrations/001_init.sql': 'CREATE TABLE t (x int);' } }),
      { source: 'upload', approve: false, actor: SYS },
    );
    await call(id, 'sql', { sql: 'INSERT INTO t VALUES (42)' });
    const { exportDir } = await h.manager.uninstall(id, { exportData: true, actor: SYS });
    expect(exportDir).toBeTruthy();
    expect(existsSync(join(exportDir!, 'schema.dump'))).toBe(true);
    expect(
      JSON.parse(await readFile(join(exportDir!, 'kv.json'), 'utf8')).map(
        (r: { key: string }) => r.key,
      ),
    ).toContain('installed');
    expect(h.manager.get(id)).toBeUndefined();
    expect(await h.db.select().from(moduleKv).where(eq(moduleKv.moduleId, id))).toEqual([]);
    expect(
      (await h.pool.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [`mod_bye_${uid}`]))
        .rowCount,
    ).toBe(0);
    // And it can be installed again from scratch.
    const again = await h.manager.install(
      pkg(id, '1.0.0', { files: { 'migrations/001_init.sql': 'CREATE TABLE t (x int);' } }),
      { source: 'upload', approve: false, actor: SYS },
    );
    expect(again.state).toBe('enabled');
    expect(await call(id, 'sql', { sql: 'SELECT * FROM t' })).toEqual([]);
  });

  it('runs checks only for modules with the checks permission', async () => {
    const without = `nocheck-${uid}`;
    const withPerm = `check-${uid}`;
    await h.manager.install(pkg(without, '1.0.0'), {
      source: 'upload',
      approve: false,
      actor: SYS,
    });
    expect(
      await call(without, 'call', { fn: 'checks.http', args: ['a', { url: 'http://a.lan/' }] }),
    ).toMatchObject({ error: 'ERR_PERMISSION' });
    await h.manager.install(
      pkg(withPerm, '1.0.0', { manifest: { permissions: { checks: true } } }),
      {
        source: 'upload',
        approve: true,
        actor: SYS,
      },
    );
    expect(
      await call(withPerm, 'call', { fn: 'checks.http', args: ['a', { url: 'http://a.lan/' }] }),
    ).toMatchObject({ ok: { key: 'a', url: 'http://a.lan/', intervalSec: 60 } });
    // `http` stays web-only; `watch` takes the other kinds.
    expect(
      await call(withPerm, 'call', { fn: 'checks.http', args: ['b', { url: 'ping://a.lan' }] }),
    ).toMatchObject({ error: 'ERR_INVALID' });
    expect(
      await call(withPerm, 'call', { fn: 'checks.watch', args: ['b', { url: 'ping://A.lan' }] }),
    ).toMatchObject({ ok: { key: 'b', url: 'ping://a.lan' } });
    // Nothing listens there, so it fails at once.
    await call(withPerm, 'call', { fn: 'checks.watch', args: ['c', { url: 'tcp://127.0.0.1:1' }] });
    expect(await call(withPerm, 'call', { fn: 'checks.run', args: ['c'] })).toMatchObject({
      ok: { key: 'c', state: 'down', checkedAt: expect.any(String) },
    });
    await call(withPerm, 'call', { fn: 'checks.remove', args: ['c'] });
    expect(await call(without, 'call', { fn: 'checks.run', args: ['a'] })).toMatchObject({
      error: 'ERR_PERMISSION',
    });
    await call(withPerm, 'call', { fn: 'checks.remove', args: ['b'] });
    expect(await call(withPerm, 'call', { fn: 'checks.list', args: [] })).toMatchObject({
      ok: [{ key: 'a' }],
    });
    // Gone with the module.
    await h.manager.uninstall(withPerm, { exportData: false, actor: SYS });
    expect(await h.checks.list(withPerm)).toEqual([]);
  });

  it('routes service calls from consumers to providers', async () => {
    const provider = `metrics-${uid}`;
    const consumer = `charts-${uid}`;
    const c = await h.manager.install(
      pkg(consumer, '1.0.0', { manifest: { consumes: ['host-metrics@1'] } }),
      { source: 'upload', approve: false, actor: SYS },
    );
    expect(c.warnings).toEqual([
      'Uses the "host-metrics@1" service, which no installed module provides yet.',
    ]);
    expect(
      await call(consumer, 'svc', {
        ref: 'host-metrics@^1',
        method: 'query',
        args: { host: 'nas' },
      }),
    ).toMatchObject({
      error: 'ERR_NO_PROVIDER',
      message: 'No installed module provides "host-metrics@^1".',
    });

    await h.manager.install(
      pkg(provider, '1.0.0', {
        manifest: { provides: ['host-metrics@1'] },
        backend: {
          services: `{ 'host-metrics': { query: async (args, ctx) => ({ host: args.host, cpu: 0.42, caller: ctx.actor.id }) } }`,
        },
      }),
      { source: 'upload', approve: false, actor: SYS },
    );
    expect(h.manager.view(consumer).warnings).toEqual([]);
    expect(
      await call(consumer, 'svc', {
        ref: 'host-metrics@^1',
        method: 'query',
        args: { host: 'nas' },
      }),
    ).toEqual({ host: 'nas', cpu: 0.42, caller: `module:${consumer}` });
    // Version ranges are honored; undeclared services are refused.
    expect(
      await call(consumer, 'svc', { ref: 'host-metrics@^2', method: 'query', args: {} }),
    ).toMatchObject({ error: 'ERR_NO_PROVIDER' });
    expect(
      await call(consumer, 'svc', { ref: 'other-thing@1', method: 'x', args: {} }),
    ).toMatchObject({ error: 'ERR_PERMISSION' });
    expect(
      await call(consumer, 'svc', { ref: 'host-metrics@1', method: 'nope', args: {} }),
    ).toMatchObject({ error: 'ERR_NOT_IMPLEMENTED' });

    await h.manager.disable(provider, SYS);
    expect(
      await call(consumer, 'svc', { ref: 'host-metrics@1', method: 'query', args: {} }),
    ).toMatchObject({ error: 'ERR_NO_PROVIDER' });
  });

  it('warns about agent collectors without blocking the install', async () => {
    const v = await h.manager.install(
      pkg(`collects-${uid}`, '1.0.0', {
        manifest: { requires: { collectors: { docker: '>=1.0.0' } } },
      }),
      { source: 'upload', approve: false, actor: SYS },
    );
    expect(v.state).toBe('enabled');
    expect(v.warnings).toEqual([
      `Needs the "docker" collector (>=1.0.0) on an agent; it has data once an agent with it connects.`,
    ]);
    // Gone once an agent with a fitting version is connected; back if only an old one is.
    h.manager.connectedCollectors = () => [{ name: 'docker', version: 1 }];
    expect(h.manager.view(`collects-${uid}`).warnings).toEqual([]);
    h.manager.connectedCollectors = () => [{ name: 'docker', version: 0 }];
    expect(h.manager.view(`collects-${uid}`).warnings).toHaveLength(1);
    h.manager.connectedCollectors = () => [];
  });

  it('lets modules report status, exchange declared events and run jobs', async () => {
    const pub = `talker-${uid}`;
    const sub = `listener-${uid}`;
    const sdk = (id: string, fn: string, ...args: unknown[]) => call(id, 'call', { fn, args });
    await h.manager.install(pkg(sub, '1.0.0'), { source: 'upload', approve: false, actor: SYS });
    await h.manager.install(
      pkg(pub, '1.0.0', {
        manifest: {
          events: [{ type: 'thing.happened', schema: { type: 'object', required: ['n'] } }],
          jobs: [{ id: 'count', name: 'Count things', retries: 0 }],
        },
      }),
      { source: 'upload', approve: false, actor: SYS },
    );

    // The core reports the worker's state on the module's own subject.
    await expect.poll(async () => (await h.status.get(`module:${pub}`)).state).toBe('up');
    expect(await sdk(pub, 'status.set', { state: 'degraded', reason: 'API slow' })).toEqual({
      ok: null,
    });
    expect(await h.status.get(`module:${pub}`)).toMatchObject({
      state: 'degraded',
      reason: 'API slow',
    });
    expect(
      await sdk(pub, 'status.set', { subject: 'device:7', state: 'down', reason: 'No ping' }),
    ).toEqual({ ok: null });
    expect((await h.status.get('device:7')).reports[0]).toMatchObject({
      source: `module:${pub}`,
      state: 'down',
    });
    expect(await sdk(pub, 'status.set', { subject: `module:${sub}`, state: 'down' })).toMatchObject(
      { error: 'ERR_PERMISSION' },
    );
    expect(await sdk(pub, 'status.set', { subject: 'core', state: 'down' })).toMatchObject({
      error: 'ERR_PERMISSION',
    });

    expect(await sdk(pub, 'events.publish', 'thing.happened', { n: 1 })).toEqual({ ok: null });
    expect(await sdk(pub, 'events.publish', 'thing.happened', { wrong: true })).toMatchObject({
      error: 'ERR_INVALID',
    });
    expect(await sdk(pub, 'events.publish', 'thing.undeclared', {})).toMatchObject({
      error: 'ERR_INVALID',
      message: expect.stringMatching(/not declared/),
    });
    await expect
      .poll(() => call(sub, 'kv', { key: 'seen' }))
      .toEqual([['thing.happened', `module:${pub}`, { n: 1 }]]);

    const queued = (await sdk(pub, 'jobs.enqueue', 'count', { n: 21 })) as { ok: string };
    expect(typeof queued.ok).toBe('string');
    await expect
      .poll(async () => (await h.jobs.get(queued.ok))?.state, { timeout: 15_000 })
      .toBe('completed');
    expect(await h.jobs.get(queued.ok)).toMatchObject({
      owner: `module:${pub}`,
      title: 'Count things',
      message: 'counting',
      result: { counted: 42, jobId: queued.ok },
    });
    expect(await sdk(pub, 'jobs.enqueue', 'nope', {})).toMatchObject({ error: 'ERR_INVALID' });

    // Disabling clears what the module reported; uninstalling removes its queues.
    await h.manager.disable(pub, SYS);
    expect((await h.status.get('device:7')).state).toBe('unknown');
    expect((await h.status.get(`module:${pub}`)).state).toBe('unknown');
    await h.manager.uninstall(pub, { exportData: false, actor: SYS });
    await expect(h.jobs.enqueue(`module.${pub}.count`, null)).rejects.toThrow(/Unknown job queue/);
  }, 60_000);

  it('keeps secret settings sealed and out of the view', async () => {
    const id = `sec-${uid}`;
    const settingsSchema = {
      type: 'object' as const,
      required: ['host'],
      properties: {
        host: { type: 'string' },
        apiKey: { type: 'string', writeOnly: true },
        pin: { type: 'string', format: 'password' },
      },
    };
    await h.manager.install(pkg(id, '1.0.0', { manifest: { settingsSchema } }), {
      source: 'upload',
      approve: false,
      actor: SYS,
    });
    const v = await h.manager.updateSettings(
      id,
      { host: 'nas.lan', apiKey: 's3cret-key', pin: '1234' },
      SYS,
    );
    expect(v.settings).toEqual({ host: 'nas.lan' });
    expect(v.secretSettings).toEqual({ apiKey: true, pin: true });
    expect(await call(id, 'settings')).toEqual({
      host: 'nas.lan',
      apiKey: 's3cret-key',
      pin: '1234',
    });
    const [row] = await h.db.select().from(modules).where(eq(modules.id, id));
    expect(JSON.stringify(row)).not.toContain('s3cret');
    const stored = await h.pool.query(
      "SELECT value FROM core.secrets WHERE owner = $1 AND name = '_setting.apiKey'",
      [`module:${id}`],
    );
    expect(stored.rows[0].value).toMatch(/^v1:/);
    expect(stored.rows[0].value).not.toContain('s3cret');

    // Leaving a secret out keeps it; null clears it.
    await h.manager.updateSettings(id, { host: 'nas2.lan' }, SYS);
    expect(await call(id, 'settings')).toEqual({
      host: 'nas2.lan',
      apiKey: 's3cret-key',
      pin: '1234',
    });
    const cleared = await h.manager.updateSettings(id, { host: 'nas2.lan', pin: null }, SYS);
    expect(cleared.secretSettings).toEqual({ apiKey: true, pin: false });
    expect(await call(id, 'settings')).toEqual({ host: 'nas2.lan', apiKey: 's3cret-key' });

    // A restarted worker still gets them.
    await h.manager.restart(id, SYS);
    expect(await call(id, 'settings')).toEqual({ host: 'nas2.lan', apiKey: 's3cret-key' });
  });
});

describe('what a failed upgrade reports', () => {
  const base = {
    name: 'Notes',
    from: '1.0.0',
    snapshot: '/data/modules/notes/.snapshots/x.dump',
    wasEnabled: true,
    started: true,
  };

  it('says the data was restored only when it was', () => {
    expect(upgradeOutcome({ ...base, touched: true, restoreError: null })).toBe(
      'Version 1.0.0 and its data were restored.',
    );
    expect(upgradeOutcome({ ...base, touched: false, restoreError: null })).toBe(
      'Version 1.0.0 is still installed and its data was not changed.',
    );
  });

  it('says where the snapshot is when restoring it failed', () => {
    const msg = upgradeOutcome({
      ...base,
      touched: true,
      restoreError: 'disk full',
      started: false,
    });
    expect(msg).not.toMatch(/were restored/);
    expect(msg).toMatch(/putting its data back failed \(disk full\)/);
    expect(msg).toMatch(/Notes was left stopped/);
    expect(msg).toContain(base.snapshot);
  });

  it('says when the old version did not come back up', () => {
    expect(upgradeOutcome({ ...base, touched: true, restoreError: null, started: false })).toMatch(
      /were restored\. It didn't start again/,
    );
    expect(
      upgradeOutcome({
        ...base,
        touched: true,
        restoreError: null,
        wasEnabled: false,
        started: false,
      }),
    ).toBe('Version 1.0.0 and its data were restored.');
  });
});
