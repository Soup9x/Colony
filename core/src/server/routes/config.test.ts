import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const PASSWORD = 'correct horse battery staple 9';

async function signedIn() {
  const t = await createTestApp();
  await t.startHub();
  const admin = new TestClient(t.app);
  await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
  await admin.post('/api/v1/setup/admin', {
    code: t.setupCode,
    username: 'admin',
    password: PASSWORD,
  });
  return { t, admin };
}

describe.runIf(TEST_DB_URL)('YAML export and import (integration)', () => {
  let a: Awaited<ReturnType<typeof signedIn>>;
  let b: Awaited<ReturnType<typeof signedIn>>;

  beforeAll(async () => {
    [a, b] = await Promise.all([signedIn(), signedIn()]);
  }, 90_000);
  afterAll(async () => {
    await a?.t.close();
    await b?.t.close();
  });

  const importYaml = (c: TestClient, yaml: string, apply: boolean) =>
    c.req('POST', `/api/v1/import?apply=${apply ? 1 : 0}`, yaml, {
      'content-type': 'application/yaml',
    });

  it('moves a setup to another Colony: preview first, then apply, then again changes nothing new', async () => {
    const { admin } = a;
    const rack = (await admin.post('/api/v1/devices', { name: 'Rack', tags: ['lab'] })).body;
    await admin.post('/api/v1/devices', { name: 'NAS', parentId: rack.id, address: '10.0.0.5' });
    const theme = (await admin.post('/api/v1/themes', { name: 'Night', tokens: { base: 'dark' } }))
      .body;
    await admin.req('PUT', '/api/v1/appearance', { dark: theme.id });
    const board = (await admin.post('/api/v1/boards', { name: 'Lab', slug: 'lab' })).body;
    await admin.req('PUT', `/api/v1/boards/${board.id}/content`, {
      revision: board.revision,
      items: [
        {
          id: 'clock-1',
          kind: 'widget',
          widget: 'core.clock',
          title: 'Time',
          options: {},
          layout: { lg: { x: 0, y: 0, w: 3, h: 2 } },
        },
      ],
    });

    const items = [{ boardId: board.id, seconds: 45 }];
    await admin.post('/api/v1/playlists', { name: 'Evening', items });

    const res = await a.t.app.inject({
      method: 'GET',
      url: '/api/v1/export',
      headers: { cookie: admin.cookie, host: 'colony.test' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/colony-config-.*\.yaml/);
    const yaml = res.body;
    expect(yaml).toContain('name: Rack');
    expect(yaml).toContain('slug: lab');

    const preview = await importYaml(b.admin, yaml, false);
    expect(preview.status).toBe(200);
    expect(preview.body.applied).toBe(false);
    expect(preview.body.steps).toContainEqual({ kind: 'device', name: 'NAS', action: 'create' });
    expect((await b.admin.get('/api/v1/devices')).body.items).toEqual([]);

    const done = await importYaml(b.admin, yaml, true);
    expect(done.body.steps.filter((s: { action: string }) => s.action === 'error')).toEqual([]);
    const devices = (await b.admin.get('/api/v1/devices')).body.items as {
      id: number;
      name: string;
      parentId: number | null;
      address: string | null;
    }[];
    const newRack = devices.find((d) => d.name === 'Rack')!;
    expect(devices.find((d) => d.name === 'NAS')).toMatchObject({
      parentId: newRack.id,
      address: '10.0.0.5',
    });
    const look = (await b.admin.get('/api/v1/appearance')).body;
    const night = look.themes.find((x: { name: string }) => x.name === 'Night');
    expect(look.dark).toBe(night.id);
    const lab = (await b.admin.get('/api/v1/boards/lab')).body;
    expect(lab.items.map((i: { id: string; title: string }) => [i.id, i.title])).toEqual([
      ['clock-1', 'Time'],
    ]);
    expect((await b.admin.get('/api/v1/playlists')).body.items).toMatchObject([
      { name: 'Evening', items: [{ boardId: lab.id, seconds: 45 }] },
    ]);

    const again = await importYaml(b.admin, yaml, true);
    expect(new Set(again.body.steps.map((s: { action: string }) => s.action))).toEqual(
      new Set(['update']),
    );
    expect((await b.admin.get('/api/v1/devices')).body.items).toHaveLength(2);
  }, 60_000);

  it('refuses what is not a Colony export, and YAML aliases', async () => {
    const notOurs = await importYaml(b.admin, 'hello: world\n', false);
    expect(notOurs).toMatchObject({ status: 400, body: { error: 'config_invalid' } });
    const bomb = await importYaml(b.admin, 'colony: 1\na: &x [1]\nb: *x\n', false);
    expect(bomb.status).toBe(400);
    const viewerless = new TestClient(b.t.app);
    expect((await viewerless.get('/api/v1/export')).status).toBe(401);
  });
});
