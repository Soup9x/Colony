import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';
import { sha256Hex } from '../../modules/package.js';
import { makePackage, testManifest } from '../../test/packages.js';

const backend = `export default {
  async onEnable(sdk) { sdk.log.info('hello from the module', { n: 1 }); sdk.log.warn('careful'); },
  widgets: { echo: async (o, { sdk }) => sdk.settings.get() },
};`;
const zip = (version: string, extra: Record<string, unknown> = {}) =>
  Buffer.from(
    makePackage(
      testManifest({
        id: 'uploaded',
        version,
        settingsSchema: {
          type: 'object',
          properties: { city: { type: 'string', default: 'Oslo' } },
        },
        ...extra,
      }),
      { 'backend.js': backend },
    ),
  );

describe.runIf(TEST_DB_URL)('modules API (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  const upload = (body: Buffer, approve = false) =>
    admin.req('POST', `/api/v1/modules/upload?approve=${approve ? 1 : 0}`, body, {
      'content-type': 'application/zip',
    });
  beforeAll(async () => {
    t = await createTestApp();
    await t.startHub();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    expect(
      (
        await admin.post('/api/v1/setup/admin', {
          code: t.setupCode,
          username: 'admin',
          password: 'correct horse battery staple 9',
        })
      ).status,
    ).toBe(200);
  });
  afterAll(async () => t?.close());

  it('is admin-only', async () => {
    expect((await new TestClient(t.app).get('/api/v1/modules')).status).toBe(401);
  });

  it('installs from an upload, then upgrades, with permission approval', async () => {
    const r = await upload(zip('1.0.0'));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      id: 'uploaded',
      operation: 'install',
      state: 'enabled',
      version: '1.0.0',
      run: { state: 'running' },
    });
    expect(
      (await admin.get('/api/v1/modules')).body.items.map((m: { id: string }) => m.id),
    ).toEqual(['uploaded']);

    const pending = await upload(zip('1.1.0', { permissions: { network: ['api.example.com'] } }));
    expect(pending.body).toMatchObject({
      operation: 'upgrade',
      version: '1.0.0',
      pendingVersion: '1.1.0',
      pendingPermissions: [{ key: 'network:api.example.com' }],
    });
    const approved = await admin.post('/api/v1/modules/uploaded/approve');
    expect(approved.body).toMatchObject({
      version: '1.1.0',
      pendingVersion: null,
      canRollback: true,
    });
    expect((await admin.post('/api/v1/modules/uploaded/rollback')).body.version).toBe('1.0.0');
  });

  it('rejects bad packages and downgrades with readable errors', async () => {
    const bad = await admin.req('POST', '/api/v1/modules/upload', Buffer.from('not a zip'), {
      'content-type': 'application/zip',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('package_invalid');
    const json = await admin.post('/api/v1/modules/upload', { hello: 1 });
    expect(json.status).toBe(415);
    const down = await upload(zip('0.9.0'));
    expect(down.status).toBe(409);
    expect(down.body.error).toBe('module_downgrade');
  });

  it('updates settings, shows logs, disables and uninstalls', async () => {
    const bad = await admin.req('PUT', '/api/v1/modules/uploaded/settings', { city: 7 });
    expect(bad.body.error).toBe('module_invalid_settings');
    expect(
      (await admin.req('PUT', '/api/v1/modules/uploaded/settings', { city: 'Bergen' })).body
        .manifest.id,
    ).toBe('uploaded');

    await expect
      .poll(async () =>
        (await admin.get('/api/v1/modules/uploaded/logs')).body.items.map(
          (l: { message: string }) => l.message,
        ),
      )
      .toEqual(expect.arrayContaining(['hello from the module', 'careful']));
    const warn = await admin.get('/api/v1/modules/uploaded/logs?level=warn');
    expect(
      warn.body.items.every((l: { level: string }) => l.level === 'warn' || l.level === 'error'),
    ).toBe(true);

    expect((await admin.post('/api/v1/modules/uploaded/disable')).body.run.state).toBe('stopped');
    expect((await admin.post('/api/v1/modules/uploaded/enable')).body.run.state).toBe('running');
    const gone = await admin.req('DELETE', '/api/v1/modules/uploaded?export=1');
    expect(gone.body.exportDir).toMatch(/exports\/uploaded-/);
    expect((await admin.get('/api/v1/modules/uploaded')).status).toBe(404);
  });

  it('lists the catalog and jobs', async () => {
    expect((await admin.get('/api/v1/modules/catalog')).body).toEqual({
      items: [],
      marketplace: { state: 'no_key', detail: null, checkedAt: null },
    });
    expect((await admin.get('/api/v1/jobs')).body).toEqual({ items: [] });
    expect((await admin.post('/api/v1/jobs/nope/cancel')).status).toBe(409);
  });
});

describe.runIf(TEST_DB_URL)('marketplace API (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;

  /** A registry folder; `listed` overrides what the list says about a version. */
  async function registry(pkgs: { manifest: Record<string, unknown>; listed?: object }[]) {
    const dir = await mkdtemp(join(tmpdir(), 'colony-market-'));
    await mkdir(join(dir, 'packages'));
    const modules = new Map<string, { id: string; versions: object[] } & Record<string, unknown>>();
    for (const p of pkgs) {
      const m = testManifest(p.manifest);
      const bytes = makePackage(m, { 'backend.js': backend });
      const file = `packages/${m.id}-${m.version}.zip`;
      await writeFile(join(dir, file), bytes);
      const entry = modules.get(m.id) ?? {
        id: m.id,
        name: m.name,
        latest: m.version,
        versions: [],
      };
      entry.versions.push({
        version: m.version,
        url: file,
        sha256: sha256Hex(bytes),
        colonyApi: 1,
        permissions: m.permissions ?? {},
        ...(m.requires ? { requires: m.requires } : {}),
        ...p.listed,
      });
      modules.set(m.id, entry);
    }
    await writeFile(
      join(dir, 'registry.json'),
      JSON.stringify({ schemaVersion: 1, modules: [...modules.values()] }),
    );
    return dir;
  }

  beforeAll(async () => {
    const net = (...network: string[]) => ({ permissions: { network } });
    const dir = await registry([
      { manifest: { id: 'plain', version: '1.0.0', ...net('api.example.com') } },
      { manifest: { id: 'plain', version: '1.1.0', ...net('api.example.com', 'b.example.com') } },
      // Needs a module API this Colony doesn't have.
      { manifest: { id: 'plain', version: '2.0.0', requires: { apiRevision: 999 } } },
      { manifest: { id: 'future', version: '1.0.0', requires: { apiRevision: 999 } } },
      // Says it needs nothing, but the package asks for secrets.
      {
        manifest: { id: 'liar', version: '1.0.0', permissions: { secrets: true } },
        listed: { permissions: {} },
      },
    ]);
    t = await createTestApp({ COLONY_REGISTRY_DIR: dir });
    await t.startHub();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: 'correct horse battery staple 9',
    });
  });
  afterAll(async () => t?.close());

  const item = async (id: string) =>
    (await admin.get('/api/v1/modules/catalog')).body.items.find(
      (i: { id: string }) => i.id === id,
    );

  it('offers the newest version that runs here, and says why not the newest', async () => {
    expect(await item('plain')).toMatchObject({
      latest: '1.1.0',
      installable: true,
      blocked: { version: '2.0.0', reasons: [expect.stringMatching(/Needs a newer Colony/)] },
      installedVersion: null,
      updateAvailable: false,
    });
    expect((await item('plain')).permissions.map((p: { key: string }) => p.key)).toEqual([
      'network:api.example.com',
      'network:b.example.com',
    ]);
    expect(await item('future')).toMatchObject({ installable: false, latest: '1.0.0' });
    const r = await admin.post('/api/v1/modules/install', { id: 'future', approve: true });
    expect(r).toMatchObject({ status: 409, body: { error: 'module_requires_unmet' } });
  });

  it('installs with the permissions shown, then updates, naming what is new', async () => {
    const r = await admin.post('/api/v1/modules/install', {
      id: 'plain',
      version: '1.0.0',
      approve: true,
    });
    expect(r.body).toMatchObject({ version: '1.0.0', state: 'enabled' });
    const now = await item('plain');
    expect(now).toMatchObject({ installedVersion: '1.0.0', updateAvailable: true });
    expect(now.newPermissions.map((p: { key: string }) => p.key)).toEqual([
      'network:b.example.com',
    ]);
    // Without a version: the newest that fits, not the newest there is.
    const up = await admin.post('/api/v1/modules/plain/upgrade', { approve: true });
    expect(up.body).toMatchObject({ version: '1.1.0', pendingVersion: null });
    expect(await item('plain')).toMatchObject({ updateAvailable: false });
  });

  it("doesn't take approval of the list for a package that asks for more", async () => {
    expect((await item('liar')).permissions).toEqual([]);
    const r = await admin.post('/api/v1/modules/install', { id: 'liar', approve: true });
    expect(r.body).toMatchObject({ state: 'pending_approval' });
    expect(r.body.pendingPermissions.map((p: { key: string }) => p.key)).toEqual(['secrets']);
  });
});
