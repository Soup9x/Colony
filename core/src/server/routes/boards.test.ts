import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { searchActivity } from '../../activity/activity.js';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';
import { makePackage, testManifest } from '../../test/packages.js';

const widget = (id: string, x: number, y: number, w = 4, h = 2, extra: object = {}) => ({
  id,
  kind: 'widget',
  widget: 'clocky.clock',
  layout: { lg: { x, y, w, h } },
  ...extra,
});
const section = (id: string, y: number, w = 12, h = 4) => ({
  id,
  kind: 'section',
  title: 'Media',
  layout: { lg: { x: 0, y, w, h } },
});

describe.runIf(TEST_DB_URL)('boards API (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  const events: string[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    await t.startHub();
    t.deps.hub.bus.subscribe('board.*', (e) => void events.push(`${e.type}:${e.subject}`));
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: 'correct horse battery staple 9',
    });
    // A module with a widget whose options have a schema.
    const pkg = makePackage(
      testManifest({
        id: 'clocky',
        name: 'Clocky',
        widgets: [
          {
            id: 'clock',
            name: 'Clock',
            element: 'colony-clocky-clock',
            sizes: ['2x1'],
            optionsSchema: {
              type: 'object',
              properties: {
                tz: { type: 'string', maxLength: 40 },
                seconds: { type: 'boolean' },
                feed: { type: 'string', maxLength: 200 },
                sites: { type: 'array', items: { type: 'string' } },
              },
              additionalProperties: false,
            },
          },
        ],
      }),
      { 'frontend.js': 'export function register() {}' },
    );
    const r = await admin.req('POST', '/api/v1/modules/upload?approve=1', Buffer.from(pkg), {
      'content-type': 'application/zip',
    });
    expect(r.body).toMatchObject({ state: 'enabled' });
  }, 60_000);
  afterAll(async () => t?.close());

  it('starts with one default board, readable signed in only', async () => {
    expect((await new TestClient(t.app).get('/api/v1/boards')).status).toBe(401);
    const list = await admin.get('/api/v1/boards');
    expect(list.body.items).toEqual([
      expect.objectContaining({ slug: 'home', name: 'Home', isDefault: true, revision: 1 }),
    ]);
    const home = await admin.get('/api/v1/boards/default');
    expect(home.body).toMatchObject({ slug: 'home', items: [], columns: { lg: 12, md: 8, sm: 4 } });
    expect((await admin.get('/api/v1/boards/home')).body.id).toBe(home.body.id);
    expect((await admin.get('/api/v1/boards/nope')).status).toBe(404);
  });

  it('saves content with effective layouts, optimistic concurrency and revisions', async () => {
    const home = (await admin.get('/api/v1/boards/home')).body;
    const items = [
      widget('w1', 0, 0, 6, 2, {
        options: { tz: 'Europe/Oslo' },
        appearance: { card: 'transparent' },
      }),
      section('s1', 2),
      widget('w2', 0, 0, 6, 2, { parentId: 's1' }),
    ];
    const saved = await admin.req('PUT', `/api/v1/boards/${home.id}/content`, {
      revision: home.revision,
      items,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.revision).toBe(home.revision + 1);
    const w2 = saved.body.items.find((i: { id: string }) => i.id === 'w2');
    expect(w2).toMatchObject({
      parentId: 's1',
      effective: { lg: { w: 6 }, md: { w: 4 }, sm: { w: 4 } },
    });
    expect(events).toContain(`board.updated:board:${home.id}`);

    // A second editor still on the old revision is refused with the current one.
    const stale = await admin.req('PUT', `/api/v1/boards/${home.id}/content`, {
      revision: home.revision,
      items: [],
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({
      error: 'board_conflict',
      details: { revision: home.revision + 1 },
    });

    const revs = await admin.get(`/api/v1/boards/${home.id}/revisions`);
    expect(revs.body.items.map((r: { revision: number }) => r.revision)).toEqual([
      home.revision + 1,
    ]);
    expect(revs.body.items[0]).toMatchObject({
      itemCount: 3,
      summary: 'Edited',
      customLayouts: [],
    });
  });

  it('lets a module reach the URLs in its widget options ("widgets" network permission)', async () => {
    const board = (await admin.req('POST', '/api/v1/boards', { name: 'Feeds', slug: 'feeds' }))
      .body;
    const hosts = () => t.deps.hub.boards.widgetHostsFor('clocky');
    const save = async (items: unknown[]) => {
      const cur = (await admin.get(`/api/v1/boards/${board.id}`)).body;
      const r = await admin.req('PUT', `/api/v1/boards/${board.id}/content`, {
        revision: cur.revision,
        items,
      });
      expect(r.status).toBe(200);
    };
    await save([widget('f1', 0, 0, 4, 2, { options: { feed: 'https://news.example.com/rss' } })]);
    expect(hosts()).toContain('news.example.com:443');
    await save([]);
    expect(hosts()).not.toContain('news.example.com:443');
    await save([widget('f1', 0, 0, 4, 2, { options: { feed: 'http://cal.lan:5232/x.ics' } })]);
    expect(hosts()).toContain('cal.lan:5232');
    // A list of addresses counts too; other text in a list doesn't.
    const sites = ['https://a.example.com/', 'http://b.lan/feed', 'c.example.com'];
    await save([
      widget('f1', 0, 0, 4, 2, { options: { feed: 'http://cal.lan:5232/x.ics', sites } }),
    ]);
    expect(hosts()).toEqual(['cal.lan:5232', 'a.example.com:443', 'b.lan:80']);
    await admin.req('DELETE', `/api/v1/boards/${board.id}`, {});
    expect(hosts()).not.toContain('cal.lan:5232');
  });

  it('rejects invalid content with every problem listed', async () => {
    const home = (await admin.get('/api/v1/boards/home')).body;
    const put = (items: unknown[]) =>
      admin.req('PUT', `/api/v1/boards/${home.id}/content`, { revision: home.revision, items });
    const bad = await put([widget('x', 10, 0, 6, 2)]);
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({
      error: 'board_invalid',
      details: { problems: [expect.objectContaining({ itemId: 'x' })] },
    });
    expect((await put([widget('x', 0, 0, 4, 2, { options: { tz: 3 } })])).body.message).toMatch(
      /Options for Clock/,
    );
    expect((await put([widget('x', 0, 0, 4, 2, { appearance: { accent: 'red;}' } })])).status).toBe(
      400,
    );
    expect(
      (await put([{ id: 'x', kind: 'widget', layout: { lg: { x: 0, y: 0, w: 1, h: 1 } } }])).body
        .message,
    ).toMatch(/widget key/);
    // Unknown widgets (module removed) are kept as they are.
    expect(
      (await put([{ ...widget('x', 0, 0), widget: 'gone.thing', options: { any: 1 } }])).status,
    ).toBe(200);
  });

  it('creates, renames, reorders and switches the default board', async () => {
    const media = await admin.post('/api/v1/boards', { name: 'Média & TV' });
    expect(media.body).toMatchObject({ slug: 'media-tv', isDefault: false });
    expect((await admin.post('/api/v1/boards', { name: 'Média & TV' })).body.slug).toBe(
      'media-tv-2',
    );
    expect((await admin.post('/api/v1/boards', { name: 'X', slug: 'home' })).status).toBe(400);

    const p = await admin.req('PATCH', `/api/v1/boards/${media.body.id}`, {
      name: 'Media',
      isDefault: true,
      options: { clock: true, header: false },
      revision: media.body.revision,
    });
    expect(p.body).toMatchObject({
      name: 'Media',
      isDefault: true,
      options: { clock: true, header: false },
    });
    const list = (await admin.get('/api/v1/boards')).body.items;
    expect(list.filter((b: { isDefault: boolean }) => b.isDefault)).toHaveLength(1);
    expect((await admin.get('/api/v1/boards/default')).body.id).toBe(media.body.id);
    // A stale revision on metadata is refused too.
    expect(
      (await admin.req('PATCH', `/api/v1/boards/${media.body.id}`, { name: 'Y', revision: 1 }))
        .status,
    ).toBe(409);

    const ids = list.map((b: { id: number }) => b.id).reverse();
    const ordered = await admin.req('PUT', '/api/v1/boards/order', { ids });
    expect(ordered.body.items.map((b: { id: number }) => b.id)).toEqual(ids);
    expect((await admin.req('PUT', '/api/v1/boards/order', { ids: ids.slice(1) })).status).toBe(
      400,
    );
  });

  it('pulls items inside the grid when the column count shrinks', async () => {
    const b = (await admin.post('/api/v1/boards', { name: 'Narrow' })).body;
    await admin.req('PUT', `/api/v1/boards/${b.id}/content`, {
      revision: b.revision,
      items: [widget('wide', 6, 0, 6, 2)],
      customLayouts: ['sm'],
    });
    const r = await admin.req('PATCH', `/api/v1/boards/${b.id}`, { options: { columns: 8 } });
    expect(r.body.items[0].layout).toEqual({ lg: { x: 2, y: 0, w: 6, h: 2 } });
    expect(r.body.options.customLayouts).toEqual([]);
  });

  it('copies items (sections with their content) to another board', async () => {
    const home = (await admin.get('/api/v1/boards/home')).body;
    // Back to a known state.
    const base = await admin.req('PUT', `/api/v1/boards/${home.id}/content`, {
      revision: home.revision,
      items: [section('s1', 0), widget('w2', 0, 0, 6, 2, { parentId: 's1' }), widget('w3', 0, 4)],
    });
    const target = (await admin.post('/api/v1/boards', { name: 'Copies' })).body;
    await admin.req('PUT', `/api/v1/boards/${target.id}/content`, {
      revision: target.revision,
      items: [widget('t1', 0, 0, 4, 3)],
    });
    const r = await admin.post(`/api/v1/boards/${base.body.id}/copy-items`, {
      to: target.id,
      itemIds: ['s1'],
    });
    expect(r.status).toBe(200);
    expect(r.body.copied).toHaveLength(2);
    const items = r.body.board.items as {
      id: string;
      parentId: string | null;
      kind: string;
      layout: { lg: { y: number } };
    }[];
    const s = items.find((i) => i.kind === 'section')!;
    expect(s.id).not.toBe('s1');
    expect(s.layout.lg.y).toBe(3); // below t1
    expect(items.find((i) => i.parentId === s.id)).toBeTruthy();
  });

  it('restores an earlier revision and duplicates boards', async () => {
    const b = (await admin.post('/api/v1/boards', { name: 'History' })).body;
    const v2 = await admin.req('PUT', `/api/v1/boards/${b.id}/content`, {
      revision: b.revision,
      items: [widget('a', 0, 0)],
    });
    await admin.req('PUT', `/api/v1/boards/${b.id}/content`, {
      revision: v2.body.revision,
      items: [],
    });
    const restored = await admin.post(
      `/api/v1/boards/${b.id}/revisions/${v2.body.revision}/restore`,
      {},
    );
    expect(restored.body.items.map((i: { id: string }) => i.id)).toEqual(['a']);
    expect(restored.body.revision).toBe(v2.body.revision + 2);
    expect((await admin.post(`/api/v1/boards/${b.id}/revisions/999/restore`, {})).status).toBe(404);

    const dup = await admin.post(`/api/v1/boards/${b.id}/duplicate`, {});
    expect(dup.body).toMatchObject({ name: 'History (copy)', slug: 'history-copy' });
    expect(dup.body.items.map((i: { id: string }) => i.id)).toEqual(['a']);
    const audit = await searchActivity(t.deps.db, { action: 'board.' });
    expect(audit.items.map((i) => i.action)).toEqual(
      expect.arrayContaining(['board.create', 'board.restore']),
    );
  });

  it('deletes boards, moving the default, but never the last one', async () => {
    const list = (await admin.get('/api/v1/boards')).body.items as {
      id: number;
      isDefault: boolean;
    }[];
    const def = list.find((b) => b.isDefault)!;
    expect((await admin.req('DELETE', `/api/v1/boards/${def.id}`)).status).toBe(204);
    const after = (await admin.get('/api/v1/boards')).body.items as {
      id: number;
      isDefault: boolean;
    }[];
    expect(after.filter((b) => b.isDefault)).toHaveLength(1);
    for (const b of after.slice(1)) await admin.req('DELETE', `/api/v1/boards/${b.id}`);
    const last = (await admin.get('/api/v1/boards')).body.items;
    expect(last).toHaveLength(1);
    const r = await admin.req('DELETE', `/api/v1/boards/${last[0].id}`);
    expect(r).toMatchObject({ status: 409, body: { error: 'board_last_board' } });
  });
});
