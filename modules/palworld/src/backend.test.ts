import { readFileSync } from 'node:fs';
import type { Json, Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import module, { forget, type DetailData, type PlayersData, type ServerData } from './backend.ts';
import { placeOf } from './palworld.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const HOST = 'pal.lan:8212';
const PASSWORD = 'hunter22';
const server = (password = PASSWORD): WidgetIntegration => ({
  id: 7,
  type: 'palworld.server',
  name: 'Palworld',
  config: { url: `http://${HOST}/v1/api` },
  secrets: { password },
});

// The examples in Palworld's own documentation, with a second person who is still joining.
const ANSWERS: Record<string, Json> = {
  info: { version: 'v0.1.5.0', servername: 'Example', description: 'Hi', worldguid: 'A7E97BAA' },
  metrics: {
    serverfps: 57,
    currentplayernum: 10,
    serverframetime: 16.7671,
    maxplayernum: 32,
    uptime: 3600,
    basecampnum: 32,
    days: 1,
  },
  players: {
    players: [
      {
        name: 'PalUser',
        accountName: 'paluser',
        playerId: 'AFAFD830000000000000000000000000',
        userId: 'steam_00000000000000000',
        ip: '203.0.113.9',
        ping: 3.14,
        location_x: 123.45,
        location_y: 67.89,
        level: 1,
        building_count: 119,
      },
      { name: '', ip: '203.0.113.10', ping: 80, location_x: 0, location_y: 0, level: 40 },
    ],
  },
  settings: {
    ExpRate: 2.000001,
    DeathPenalty: 'ItemAndEquipment',
    bIsPvP: false,
    ServerName: 'Example',
  },
};

type Answer = { status?: number; body: string } | undefined;
function setup(more: (path: string) => Answer = () => undefined) {
  const seen: { path: string; method: string; body: string | undefined }[] = [];
  const core = createFakeCore(module, {
    manifest,
    integrationHosts: [HOST],
    http: (req) => {
      const path = new URL(req.url).pathname.replace('/v1/api/', '');
      seen.push({ path, method: req.method ?? 'GET', body: req.body as string | undefined });
      const auth = Object.entries(req.headers ?? {}).find(([k]) => /^authorization$/i.test(k))?.[1];
      if (auth !== `Basic ${Buffer.from(`admin:${PASSWORD}`).toString('base64')}`) {
        return { status: 401, body: 'Unauthorized' };
      }
      const own = more(path);
      if (own) return own;
      if (req.method === 'POST') return { body: 'OK' };
      return { body: JSON.stringify(ANSWERS[path]) };
    },
  });
  return { core, seen };
}
const fail = (message: string, code: string) => (): Answer => {
  throw Object.assign(new Error(message), { code });
};

beforeEach(forget);
afterEach(() => vi.useRealTimers());

describe('the widgets', () => {
  it('shows how the server runs', async () => {
    const { core } = setup();
    expect(await core.widget('server', {}, server())).toEqual({
      via: 7,
      why: null,
      health: {
        name: 'Example',
        version: 'v0.1.5.0',
        fps: 57,
        frameMs: 16.7671,
        players: 10,
        maxPlayers: 32,
        day: 1,
        bases: 32,
        uptimeSec: 3600,
      },
    });
  });

  it('shows who is playing, without addresses and account IDs', async () => {
    const { core } = setup();
    const d = (await core.widget('players', { sort: 'level' }, server())) as PlayersData;
    expect(d.players).toEqual([
      { name: 'Someone joining', level: 40, pingMs: 80, buildings: null, place: null },
      { name: 'PalUser', level: 1, pingMs: 3, buildings: 119, place: { x: -344, y: 270 } },
    ]);
    expect(JSON.stringify(d)).not.toMatch(/203\.0|steam_|AFAF|paluser/);
  });

  it('leaves out places when asked, also right after a widget that shows them', async () => {
    const { core, seen } = setup();
    await core.widget('players', {}, server());
    const d = (await core.widget('players', { places: false }, server())) as PlayersData;
    expect(d.players!.every((p) => p.place === null)).toBe(true);
    // Shared between widgets.
    expect(seen).toHaveLength(1);
    const again = (await core.widget('players', {}, server())) as PlayersData;
    expect(again.players!.some((p) => p.place)).toBe(true);
  });

  it('says that a server is off, rather than failing', async () => {
    const { core } = setup(fail(`Request to ${HOST} failed: ECONNREFUSED`, 'ERR_HTTP'));
    const d = (await core.widget('server', {}, server())) as ServerData;
    expect(d.health).toBeNull();
    expect(d.why).toMatch(/does not answer/);
    const p = (await core.widget('players', {}, server())) as PlayersData;
    expect(p).toEqual({ players: null, why: d.why });
  });

  it('fails with what to do about it', async () => {
    const { core } = setup();
    await expect(core.widget('server', {}, server('wrong'))).rejects.toThrow(/admin password/);
    await expect(core.widget('server')).rejects.toThrow(/Admin → Integrations/);
    const page = setup(() => ({ body: '<html></html>' }));
    await expect(page.core.widget('server', {}, server())).rejects.toThrow(/8212/);
  });

  it('gives the last day and the settings people ask about', async () => {
    const { core } = setup();
    await core.widget('server', {}, server());
    const d = (await core.widget('server', {}, server(), { details: '1' })) as DetailData;
    expect(d.settings).toEqual([
      { label: 'Experience', value: '×2' },
      { label: 'Lost on death', value: 'Items and equipment' },
      { label: 'PvP', value: 'Off' },
    ]);
    expect(d.history.x).toHaveLength(d.history.fps.length);
  });
});

describe('metrics', () => {
  it('are written at most once a minute', async () => {
    vi.useFakeTimers();
    const { core } = setup();
    await core.widget('server', {}, server());
    vi.advanceTimersByTime(30_000);
    await core.widget('server', {}, server());
    expect(core.metrics.map((m) => [m.key, m.value, m.tags])).toEqual([
      ['palworld.fps', 57, { server: HOST }],
      ['palworld.players', 10, { server: HOST }],
    ]);
    vi.advanceTimersByTime(30_000);
    await core.widget('server', {}, server());
    expect(core.metrics).toHaveLength(4);
  });
});

describe('the connection check', () => {
  it('says what it found, and keeps a reading', async () => {
    const { core } = setup();
    const i = server();
    expect(await core.integrationTest('server', i.config, i.secrets)).toEqual({
      state: 'up',
      reason: 'Example: 10 of 32 playing, 57 FPS.',
    });
    expect(core.metrics).toHaveLength(2);
    expect(await core.integrationTest('server', i.config, { password: 'x' })).toMatchObject({
      state: 'down',
      reason: expect.stringMatching(/refused/) as string,
    });
  });
});

describe('the actions', () => {
  it('announces on one line', async () => {
    const { core, seen } = setup();
    const r = await core.action(
      'announce',
      'integration:7',
      { message: ' Restart\nin  5 minutes ' },
      server(),
    );
    expect(r).toMatchObject({ ok: true });
    expect(seen).toEqual([
      { path: 'announce', method: 'POST', body: '{"message":"Restart in 5 minutes"}' },
    ]);
    expect(
      await core.action('announce', 'integration:7', { message: ' ' }, server()),
    ).toMatchObject({ ok: false });
    expect(seen).toHaveLength(1);
  });

  it('saves, and says so when it didn’t', async () => {
    const { core, seen } = setup();
    expect(await core.action('save', 'integration:7', {}, server())).toMatchObject({ ok: true });
    expect(seen).toEqual([{ path: 'save', method: 'POST', body: undefined }]);
    const broken = setup(() => ({ status: 400, body: '' }));
    expect(await broken.core.action('save', 'integration:7', {}, server())).toEqual({
      ok: false,
      message: 'Palworld answered with HTTP 400.',
    });
  });

  it('only acts on a Palworld server', async () => {
    const { core, seen } = setup();
    const other = { ...server(), type: 'amp.panel' };
    expect(await core.action('save', 'integration:7', {}, other)).toMatchObject({ ok: false });
    expect(seen).toEqual([]);
  });
});

it('turns the server’s coordinates into the map’s', () => {
  // The map's 0, 0 (palworld.wiki.gg/wiki/Maps).
  expect(placeOf(-123_888, 158_000)).toEqual({ x: 0, y: 0 });
  expect(placeOf(-123_888 + 459 * 10, 158_000 - 459 * 20)).toEqual({ x: -20, y: 10 });
  expect(placeOf('1', 2)).toBeNull();
});
