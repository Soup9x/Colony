import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUILT_IN_THEMES } from '../../hub/builtInThemes.js';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe.runIf(TEST_DB_URL)('appearance, themes and uploads API (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  const events: string[] = [];

  beforeAll(async () => {
    t = await createTestApp();
    await t.startHub();
    t.deps.hub.bus.subscribe('appearance.*', (e) => void events.push(e.type));
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: 'correct horse battery staple 9',
    });
  }, 60_000);
  afterAll(async () => t?.close());

  it('serves the defaults to anyone, built-in themes included', async () => {
    const r = await new TestClient(t.app).get('/api/v1/appearance');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      mode: 'dark',
      dark: 'colony-dark',
      light: 'colony-light',
      customCss: '',
    });
    expect(r.body.themes).toEqual(BUILT_IN_THEMES);
    expect(r.body.themes.map((x: { id: string }) => x.id)).toEqual(
      expect.arrayContaining(['colony-dark', 'colony-light', 'nord']),
    );
    // Only admins change it.
    expect((await new TestClient(t.app).req('PUT', '/api/v1/appearance', {})).status).toBe(401);
  });

  it('saves named themes with validated values and uses them globally', async () => {
    const bad = await admin.post('/api/v1/themes', {
      name: 'Neon',
      tokens: { base: 'dark', accent: 'hotpink' },
    });
    expect(bad.status).toBe(400);
    const r = await admin.post('/api/v1/themes', {
      name: 'Neon',
      tokens: { base: 'dark', accent: '#FF00AA', radius: 14, density: 0.9, gap: 8, font: 'mono' },
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: 'Neon', builtIn: false, tokens: { accent: '#ff00aa' } });
    const id = r.body.id as string;

    const put = await admin.req('PUT', '/api/v1/appearance', {
      dark: id,
      mode: 'auto',
      customCss: '.colony-board-title { letter-spacing: 0.1em; }',
    });
    expect(put.body).toMatchObject({ dark: id, mode: 'auto' });
    expect(events).toContain('appearance.updated');
    expect((await admin.req('PUT', '/api/v1/appearance', { light: 'nope' })).body.error).toBe(
      'theme_invalid',
    );

    const renamed = await admin.req('PATCH', `/api/v1/themes/${id}`, { name: 'Neon 2' });
    expect(renamed.body).toMatchObject({ name: 'Neon 2', tokens: { radius: 14 } });
    expect((await admin.req('PATCH', '/api/v1/themes/colony-dark', { name: 'x' })).body.error).toBe(
      'theme_built_in',
    );

    // A built-in theme can be used, and copied into one of your own, text color included.
    expect((await admin.req('PUT', '/api/v1/appearance', { light: 'paper' })).body).toMatchObject({
      light: 'paper',
    });
    const paper = BUILT_IN_THEMES.find((x) => x.id === 'paper')!;
    const copy = await admin.post('/api/v1/themes', { name: 'My paper', tokens: paper.tokens });
    expect(copy.body).toMatchObject({ builtIn: false, tokens: paper.tokens });

    // In use globally: can't be deleted until another theme takes its place.
    const del = await admin.req('DELETE', `/api/v1/themes/${id}`);
    expect(del).toMatchObject({ status: 409, body: { error: 'theme_in_use' } });
  });

  it('validates board theme overrides and backgrounds', async () => {
    const home = (await admin.get('/api/v1/boards/home')).body;
    const patch = (body: object) => admin.patch(`/api/v1/boards/${home.id}`, body);
    expect((await patch({ theme: { use: 'missing' } })).body.error).toBe('board_invalid');
    expect((await patch({ background: { kind: 'image' } })).status).toBe(400);
    expect(
      (await patch({ background: { kind: 'image', image: 'javascript:alert(1)' } })).status,
    ).toBe(400);
    const ok = await patch({
      theme: { use: 'colony-light', tokens: { accent: '#00AA88', cardOpacity: 0.7 } },
      background: { kind: 'gradient', from: '#112233', to: '#445566', angle: 135, dim: 0.2 },
      customCss: '.colony-item { outline: 0; }',
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      theme: { use: 'colony-light', tokens: { accent: '#00aa88' } },
      background: { kind: 'gradient', angle: 135 },
    });

    // A theme a board uses can't be deleted either.
    const th = await admin.post('/api/v1/themes', { name: 'Wall', tokens: { base: 'dark' } });
    await patch({ theme: { use: th.body.id } });
    const del = await admin.req('DELETE', `/api/v1/themes/${th.body.id}`);
    expect(del.body).toMatchObject({ error: 'theme_in_use', details: { boards: ['Home'] } });
    await patch({ theme: null });
    expect((await admin.req('DELETE', `/api/v1/themes/${th.body.id}`)).status).toBe(204);
  });

  it('stores uploaded images by content hash and serves them safely', async () => {
    const up = (body: Buffer, type = 'image/png') =>
      admin.req('POST', '/api/v1/uploads', body, { 'content-type': type });
    const r = await up(PNG);
    expect(r.body).toMatchObject({
      type: 'image/png',
      url: expect.stringMatching(/^\/uploads\/[0-9a-f]{64}\.png$/),
    });
    // The same image twice is one file.
    expect((await up(PNG)).body.url).toBe(r.body.url);
    // Content decides, not the header: HTML with an image type is refused.
    const html = await up(Buffer.from('<script>alert(1)</script>'), 'image/png');
    expect(html).toMatchObject({ status: 400, body: { error: 'upload_invalid' } });
    expect(
      (
        await new TestClient(t.app).req('POST', '/api/v1/uploads', PNG, {
          'content-type': 'image/png',
        })
      ).status,
    ).toBe(401);

    const got = await t.app.inject({ method: 'GET', url: r.body.url });
    expect(got.statusCode).toBe(200);
    expect(got.headers).toMatchObject({
      'content-type': 'image/png',
      'x-content-type-options': 'nosniff',
      'content-security-policy': expect.stringContaining('sandbox'),
    });
    expect(got.rawPayload.equals(PNG)).toBe(true);
    expect(
      (await t.app.inject({ method: 'GET', url: '/uploads/../../etc/passwd' })).statusCode,
    ).toBe(404);
    expect(
      (await t.app.inject({ method: 'GET', url: `/uploads/${'0'.repeat(64)}.png` })).statusCode,
    ).toBe(404);
  });
});
