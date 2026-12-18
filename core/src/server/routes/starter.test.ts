import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { placeOf } from '../../hub/starter.js';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';
import { makePackage, testManifest } from '../../test/packages.js';

const PASSWORD = 'correct horse battery';

/** Stand-ins for the official modules, with the widgets the starter board uses. */
function fakeModule(id: string, widgets: string[]) {
  return makePackage(
    testManifest({
      id,
      name: id,
      widgets: widgets.map((w) => ({
        id: w,
        name: w,
        element: `colony-${id}-${w}`,
        sizes: ['2x1'],
        optionsSchema: { type: 'object' },
      })),
    }),
    { 'frontend.js': 'export function register() {}' },
  );
}

async function bundledRegistry(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'colony-registry-'));
  await mkdir(join(dir, 'packages'));
  const mods = {
    apps: fakeModule('apps', ['tile']),
    essentials: fakeModule('essentials', ['clock', 'search', 'weather', 'spacer', 'notes']),
  };
  const modules = [];
  for (const [id, zip] of Object.entries(mods)) {
    await writeFile(join(dir, 'packages', `${id}-1.0.0.zip`), zip);
    modules.push({
      id,
      name: id,
      official: true,
      autoInstall: true,
      latest: '1.0.0',
      versions: [
        {
          version: '1.0.0',
          url: `packages/${id}-1.0.0.zip`,
          sha256: createHash('sha256').update(zip).digest('hex'),
          colonyApi: 1,
        },
      ],
    });
  }
  await writeFile(join(dir, 'registry.json'), JSON.stringify({ schemaVersion: 1, modules }));
  return dir;
}

describe('starter board place names', () => {
  it('takes the city from the time zone', () => {
    expect(placeOf('Europe/Oslo')).toBe('Oslo');
    expect(placeOf('America/Argentina/Buenos_Aires')).toBe('Buenos Aires');
    expect(placeOf('UTC')).toBeNull();
    expect(placeOf('Etc/GMT+2')).toBeNull();
  });
});

describe.runIf(TEST_DB_URL)('bundled modules and the sample starter board', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;

  beforeAll(async () => {
    t = await createTestApp({ COLONY_REGISTRY_DIR: await bundledRegistry() });
    await t.startHub();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: PASSWORD,
    });
  }, 60_000);
  afterAll(() => t?.close());

  it('installs and enables the bundled official modules on first boot', async () => {
    for (const id of ['apps', 'essentials']) {
      expect((await admin.get(`/api/v1/modules/${id}`)).body).toMatchObject({
        state: 'enabled',
        source: 'registry',
      });
    }
    expect((await t.deps.settings.get()).bundledInstalled.sort()).toEqual(['apps', 'essentials']);
  });

  it('fills Home with real widgets when the wizard picks the sample layout', async () => {
    expect((await admin.req('PATCH', '/api/v1/settings', { timezone: 'Europe/Oslo' })).status).toBe(
      200,
    );
    expect((await admin.post('/api/v1/setup/finish', { starterBoard: 'sample' })).status).toBe(200);
    const home = (await admin.get('/api/v1/boards/default')).body;
    const byId = Object.fromEntries(
      home.items.map((i: { id: string; widget: string; options: unknown }) => [i.id, i]),
    );
    expect(Object.keys(byId).sort()).toEqual([
      'starter-apps-label',
      'starter-clock',
      'starter-colony',
      'starter-search',
      'starter-weather',
      'starter-welcome',
    ]);
    expect(byId['starter-weather']).toMatchObject({ options: { place: 'Oslo' } });
    expect(byId['starter-colony']).toMatchObject({
      widget: 'apps.tile',
      options: {
        name: 'Colony',
        checkUrl: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/readyz$/),
      },
    });

    // Finishing again (or a board that's no longer empty) leaves it alone.
    const before = home.revision;
    await admin.post('/api/v1/setup/finish', { starterBoard: 'sample' });
    expect((await admin.get('/api/v1/boards/default')).body.revision).toBe(before);
  });

  it("doesn't reinstall a bundled module the admin removed", async () => {
    expect((await admin.req('DELETE', '/api/v1/modules/apps', {})).status).toBe(200);
    await t.deps.hub.installBundled();
    expect((await admin.get('/api/v1/modules/apps')).status).toBe(404);
  });
});
