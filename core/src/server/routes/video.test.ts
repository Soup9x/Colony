import { readPackage } from '@colony/sdk/package';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';
import { makePackage, testManifest } from '../../test/packages.js';
import { fakeRecorder } from '../../test/rtsp.js';

type Msg = { type: string; message?: string; mime?: string; reason?: string };

describe.runIf(TEST_DB_URL)('live video of a widget (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let recorder: Awaited<ReturnType<typeof fakeRecorder>>;
  let admin: TestClient;
  let board = 0;

  beforeAll(async () => {
    recorder = await fakeRecorder();
    t = await createTestApp();
    await t.startHub();
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: 'correct horse battery staple 9',
    });
    const manifest = testManifest({
      id: 'cam',
      permissions: { network: ['integration'] },
      integrationTypes: [
        {
          id: 'nvr',
          name: 'Recorder',
          configSchema: {
            type: 'object',
            properties: { url: { type: 'string' }, ca: { type: 'string' } },
          },
        },
      ],
      widgets: [
        {
          id: 'live',
          name: 'Camera',
          element: 'colony-cam-live',
          sizes: ['2x2'],
          integrationTypes: ['nvr'],
          video: { provider: 'live' },
          optionsSchema: {
            type: 'object',
            properties: { host: { type: 'string' }, open: { type: 'boolean' } },
          },
        },
        { id: 'plain', name: 'Plain', element: 'colony-cam-plain', sizes: ['2x2'] },
      ],
    });
    await t.deps.hub.modules.install(
      readPackage(
        makePackage(manifest, {
          'backend.js': `export default {
            integrations: { nvr: { test: async () => ({ state: 'up' }) } },
            videos: { live: async (o, ctx) => {
              if (!ctx.actor && !o.open) throw new Error('Sign in to see this camera.');
              const host = o.host || 'localhost';
              return { url: 'rtsps://' + host + ':${recorder.port}/secret-path', caCert: ctx.integration.config.ca };
            } },
          };`,
          'frontend.js': 'export function register() {}',
        }),
      ),
      { source: 'upload', approve: true, actor: { actorType: 'system' } },
    );
    const made = await admin.post('/api/v1/integrations', {
      type: 'cam.nvr',
      name: 'Recorder',
      config: { url: 'https://localhost', ca: recorder.cert },
    });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    const integrationId = (made.body.integration?.id ?? made.body.id) as number;
    const home = (await admin.get('/api/v1/boards/home')).body;
    board = home.id as number;
    const item = (id: string, x: number, options: object, widget = 'cam.live') => ({
      id,
      kind: 'widget',
      widget,
      options,
      ...(widget === 'cam.live' ? { integrationId } : {}),
      layout: { lg: { x, y: 0, w: 2, h: 2 } },
    });
    const put = await admin.req('PUT', `/api/v1/boards/${board}/content`, {
      revision: home.revision,
      items: [
        item('front', 0, {}),
        item('open', 2, { open: true }),
        item('evil', 4, { host: 'elsewhere.test' }),
        item('plain', 6, {}, 'cam.plain'),
      ],
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
  }, 60_000);
  afterAll(async () => {
    await t?.close();
    await recorder?.close();
  });

  /** Watch until there is video, or the socket closes. */
  async function watch(id: string, headers: Record<string, string> = {}, enough = 3) {
    const messages: Msg[] = [];
    let pieces = 0;
    let code: number | null = null;
    const ws = await t.app.injectWS(
      `/api/v1/widget-items/${board}/${id}/video`,
      { headers: { host: 'colony.test', origin: 'http://colony.test', ...headers } },
      {
        onInit: (s) => {
          s.on('message', (m: Buffer, binary: boolean) => {
            if (binary) pieces++;
            else messages.push(JSON.parse(String(m)) as Msg);
          });
          s.on('close', (c: number) => (code = c));
        },
      },
    );
    for (let i = 0; i < 300 && code === null && pieces < enough; i++)
      await new Promise((r) => setTimeout(r, 20));
    ws.terminate();
    return { messages, pieces, code: code as number | null };
  }
  const signedIn = () => ({ cookie: admin.cookie });

  it('plays for who may see the board, without saying where from', async () => {
    const r = await watch('front', signedIn());
    expect(r.messages).toEqual([
      { type: 'start', mime: expect.stringMatching(/avc1/), width: 64, height: 48 },
    ]);
    expect(r.pieces).toBeGreaterThanOrEqual(3);
    expect(recorder.connections()).toBe(1);
  });

  it('is closed to strangers, and on a public board the module decides', async () => {
    expect(await watch('open')).toMatchObject({ code: 4403, pieces: 0 });
    await admin.patch(`/api/v1/boards/${board}`, { public: true });
    const refused = await watch('front');
    expect(refused).toMatchObject({ code: 1011, pieces: 0 });
    expect(refused.messages).toEqual([{ type: 'error', message: 'Sign in to see this camera.' }]);
    expect((await watch('open')).pieces).toBeGreaterThanOrEqual(3);
    await admin.patch(`/api/v1/boards/${board}`, { public: false });
  });

  it('sends no video through Cloudflare', async () => {
    const before = recorder.requests.length;
    const r = await watch('front', { ...signedIn(), 'cf-ray': '8f1-FRA' });
    expect(r).toMatchObject({ code: 1000, pieces: 0 });
    expect(r.messages).toEqual([{ type: 'unavailable', reason: 'remote' }]);
    expect(recorder.requests.length).toBe(before);
  });

  it('connects only to the approved hosts', async () => {
    const r = await watch('evil', signedIn());
    expect(r.messages[0]!.message).toMatch(/may not connect to elsewhere\.test/);
    expect((await watch('plain', signedIn())).messages[0]!.message).toMatch(/no live video/);
    expect((await watch('gone', signedIn())).code).toBe(1011);
  });

  it('refuses other origins', async () => {
    await expect(
      watch('front', { ...signedIn(), origin: 'https://evil.example' }),
    ).rejects.toThrow();
  });
});
