import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';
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
