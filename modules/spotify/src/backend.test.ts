import { createFakeCore, type FakeHttpRequest, type FakeHttpResponse } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifest from '../manifest.json' with { type: 'json' };
import mod, { TIMING, type AccountData, type MenuData, type NowData } from './backend.ts';
import { redirectOk, SIGN_IN_MS } from './client.ts';
import { dominant } from './tint.ts';

const CLIENT = '0123456789abcdef0123456789abcdef';
const REDIRECT = 'http://127.0.0.1:8765/colony';
const START = Date.parse('2026-12-23T12:00:00Z');

const track = (id: string, name: string) => ({
  type: 'track',
  uri: `spotify:track:${id}`,
  name,
  duration_ms: 200_000,
  artists: [{ name: 'A' }, { name: 'B' }],
  album: {
    name: 'Album',
    images: [
      { url: 'https://i.scdn.co/640', width: 640 },
      { url: 'https://i.scdn.co/300', width: 300 },
      { url: 'https://i.scdn.co/64', width: 64 },
    ],
  },
  external_urls: { spotify: `https://open.spotify.com/track/${id}` },
});
const playing = {
  is_playing: true,
  progress_ms: 10_000,
  shuffle_state: false,
  item: track('one', 'One'),
  device: { id: 'd1', name: 'Kitchen', type: 'Speaker', is_active: true, volume_percent: 40 },
  actions: { disallows: { skipping_prev: true } },
};

type Answer = FakeHttpResponse | ((req: FakeHttpRequest) => FakeHttpResponse);
const json = (o: unknown, status = 200): FakeHttpResponse => ({ status, body: JSON.stringify(o) });
const fail = (status: number, message: string, reason?: string) =>
  json({ error: { status, message, ...(reason ? { reason } : {}) } }, status);

/** Spotify, answering by "METHOD /path"; tests replace answers as they go. */
function setup() {
  let issued = 0;
  const answers: Record<string, Answer> = {
    'POST /api/token': () =>
      json({
        access_token: `access-${++issued}`,
        refresh_token: `refresh-${issued}`,
        expires_in: 3600,
      }),
    'GET /v1/me': json({ display_name: 'Sam' }),
    'GET /v1/me/player': json(playing),
  };
  const core = createFakeCore(mod, {
    manifest: manifest as never,
    http: (req) => {
      const a = answers[`${req.method} ${new URL(req.url).pathname}`] ?? { status: 204 };
      return typeof a === 'function' ? a(req) : a;
    },
  });
  const calls = (key: string) =>
    core.httpCalls.filter((c) => `${c.method} ${new URL(c.url).pathname}` === key);
  const begin = async () => {
    const r = (await core.action('connect', null, { clientId: CLIENT, redirectUri: REDIRECT })) as {
      data: { url: string };
    };
    return new URL(r.data.url).searchParams;
  };
  return {
    core,
    answers,
    calls,
    begin,
    now: () => core.widget('now') as Promise<NowData>,
    menu: (view: string) => core.widget('now', {}, undefined, { view }) as Promise<MenuData>,
    account: () => core.page('account') as Promise<AccountData>,
    /** Run an action without waiting for real time. */
    act: async (id: string, params = {}) => {
      const run = core.action(id, null, params);
      await vi.advanceTimersByTimeAsync(TIMING.settleMs);
      return run;
    },
    signIn: async () => {
      await core.start();
      const q = await begin();
      return core.action('finish', null, { code: 'c0de', state: q.get('state')! });
    },
  };
}

beforeEach(() => void vi.useFakeTimers({ now: START }));
afterEach(() => void vi.useRealTimers());

describe('signing in', () => {
  it('uses PKCE, keeps the tokens encrypted and never needs a client secret', async () => {
    const t = setup();
    await t.core.start();
    expect(await t.now()).toMatchObject({ state: 'setup' });
    expect(t.core.httpCalls).toHaveLength(0);

    const q = await t.begin();
    expect(Object.fromEntries(q)).toMatchObject({
      client_id: CLIENT,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge_method: 'S256',
    });
    const done = await t.core.action('finish', null, { code: 'c0de', state: q.get('state')! });
    expect(done).toEqual({ ok: true, message: 'Connected as Sam.' });

    const sent = new URLSearchParams(t.calls('POST /api/token')[0]!.body);
    const hash = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(sent.get('code_verifier')!),
    );
    expect(Buffer.from(hash).toString('base64url')).toBe(q.get('code_challenge'));
    expect(sent.has('client_secret')).toBe(false);

    expect(t.core.secrets.get('refresh')).toBe('refresh-1');
    expect(JSON.stringify([...t.core.kv.values()])).not.toMatch(/refresh-1|access-1/);
    expect(await t.account()).toMatchObject({ name: 'Sam', expired: false, clientId: CLIENT });
  });

  it('refuses a wrong Client ID, another sign-in, an old one, and a second use', async () => {
    const t = setup();
    await t.core.start();
    const connect = (clientId: string, redirectUri: string) =>
      t.core.action('connect', null, { clientId, redirectUri });
    expect(await connect('nope', REDIRECT)).toMatchObject({ ok: false });
    expect(await connect(CLIENT, 'http://colony.lan/x')).toMatchObject({ ok: false });

    const finish = (state: string) => t.core.action('finish', null, { code: 'c', state });
    const q = await t.begin();
    expect(await finish('other')).toMatchObject({ ok: false });
    expect(await finish(q.get('state')!)).toMatchObject({ ok: true });
    expect(await finish(q.get('state')!)).toMatchObject({ ok: false });

    const late = await t.begin();
    vi.advanceTimersByTime(16 * 60_000);
    expect(await finish(late.get('state')!)).toMatchObject({ ok: false });
    expect(t.calls('POST /api/token')).toHaveLength(1);
  });

  it('keeps the old account when the new one is refused', async () => {
    const t = setup();
    await t.signIn();
    t.answers['GET /v1/me'] = {
      status: 403,
      body: 'User not registered in the Developer Dashboard',
    };
    const q = await t.begin();
    const r = await t.core.action('finish', null, { code: 'c', state: q.get('state')! });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/User Management/) });
    expect(t.core.secrets.get('refresh')).toBe('refresh-1');
    expect(await t.now()).toMatchObject({ state: 'ok', playing: true });
  });

  it('knows which addresses Spotify returns to', () => {
    expect(
      ['https://c.example/m', 'http://127.0.0.1:8/x', 'http://[::1]:8/x'].every(redirectOk),
    ).toBe(true);
    expect(
      ['http://127.0.0.1/x', 'http://localhost:8/x', 'http://192.168.1.2:8/x', 'x'].some(
        redirectOk,
      ),
    ).toBe(false);
  });

  it('renews the access token once for everyone, and keeps a replaced refresh token', async () => {
    const t = setup();
    await t.signIn();
    vi.advanceTimersByTime(3600_000);
    await Promise.all([t.now(), t.menu('devices'), t.menu('queue')]);
    expect(t.calls('POST /api/token')).toHaveLength(2);
    expect(t.core.secrets.get('refresh')).toBe('refresh-2');
    expect(t.core.httpCalls.at(-1)!.headers).toMatchObject({ authorization: 'Bearer access-2' });
  });

  it('asks for a new sign-in when Spotify ends this one, and says so once', async () => {
    const t = setup();
    await t.signIn();
    vi.advanceTimersByTime(3600_000);
    t.answers['POST /api/token'] = json({ error: 'invalid_grant' }, 400);
    expect(await t.now()).toMatchObject({ state: 'expired' });
    expect(await t.now()).toMatchObject({ state: 'expired' });
    expect(await t.act('pause')).toMatchObject({ ok: false });
    expect(t.calls('POST /api/token')).toHaveLength(2);
    expect(t.core.notifications).toHaveLength(1);
    expect(t.core.statuses.at(-1)).toMatchObject({ state: 'degraded' });
    // The Client ID stays, so signing in again is one step.
    expect(await t.account()).toMatchObject({ expired: true, clientId: CLIENT });
  });

  it('keeps the sign-in through an outage', async () => {
    const t = setup();
    await t.signIn();
    vi.advanceTimersByTime(3600_000);
    const good = t.answers['POST /api/token']!;
    t.answers['POST /api/token'] = { status: 503, body: 'busy' };
    await expect(t.now()).rejects.toThrow(/HTTP 503/);
    t.answers['POST /api/token'] = good;
    expect(await t.now()).toMatchObject({ playing: true });
  });

  it('reminds once, a week before the six months are over', async () => {
    const t = setup();
    await t.signIn();
    const remind = () => [...t.core.schedules.values()][0]!.fn();
    vi.setSystemTime(START + SIGN_IN_MS - 8 * 86_400_000);
    await remind();
    expect(t.core.notifications).toHaveLength(0);
    vi.setSystemTime(START + SIGN_IN_MS - 6 * 86_400_000);
    await remind();
    await remind();
    expect(t.core.notifications).toHaveLength(1);
  });

  it('forgets everything on disconnect', async () => {
    const t = setup();
    await t.signIn();
    await t.core.action('disconnect');
    expect(t.core.secrets.size).toBe(0);
    expect(await t.now()).toMatchObject({ state: 'setup' });
    expect(await t.account()).toMatchObject({ name: null, clientId: '' });
  });
});

describe("what's playing", () => {
  it('shows the track, moves it on, and asks Spotify only every 9 seconds', async () => {
    const t = setup();
    await t.signIn();
    expect(await t.now()).toMatchObject({
      playing: true,
      progressMs: 10_000,
      item: { title: 'One', by: 'A, B', album: 'Album', image: 'https://i.scdn.co/300' },
      device: { name: 'Kitchen', type: 'Speaker' },
      can: { next: true, previous: false },
    });
    vi.advanceTimersByTime(5000);
    const two = await Promise.all([t.now(), t.now()]);
    expect(two.map((d) => d.progressMs)).toEqual([15_000, 15_000]);
    expect(t.calls('GET /v1/me/player')).toHaveLength(1);
    vi.advanceTimersByTime(5000);
    await Promise.all([t.now(), t.now()]);
    expect(t.calls('GET /v1/me/player')).toHaveLength(2);
  });

  it('asks at once when the track must have ended', async () => {
    const t = setup();
    await t.signIn();
    t.answers['GET /v1/me/player'] = json({ ...playing, progress_ms: 198_000 });
    await t.now();
    vi.advanceTimersByTime(3000);
    await t.now();
    expect(t.calls('GET /v1/me/player')).toHaveLength(2);
  });

  it('offers the last track while nothing plays, and asks less often', async () => {
    const t = setup();
    await t.signIn();
    t.answers['GET /v1/me/player'] = { status: 204 };
    t.answers['GET /v1/me/player/recently-played'] = json({
      items: [
        { track: null },
        { track: track('old', 'Old'), played_at: '2026-12-23T11:00:00Z' },
        { track: track('old', 'Old'), played_at: '2026-12-23T10:00:00Z' },
      ],
    });
    expect(await t.now()).toMatchObject({
      playing: false,
      item: null,
      last: { title: 'Old', link: 'https://open.spotify.com/track/old' },
    });
    expect((await t.menu('recent')).rows).toHaveLength(1);
    vi.advanceTimersByTime(20_000);
    await t.now();
    expect(t.calls('GET /v1/me/player')).toHaveLength(1);
  });

  it('copes with podcasts, ads and local files', async () => {
    const t = setup();
    await t.signIn();
    const show = async (item: unknown) => {
      t.answers['GET /v1/me/player'] = json({ ...playing, item });
      vi.advanceTimersByTime(10_000);
      return t.now();
    };
    expect(
      await show({ type: 'episode', name: 'Ep', uri: 'spotify:episode:e', show: { name: 'Pod' } }),
    ).toMatchObject({ item: { kind: 'episode', title: 'Ep', by: 'Pod', image: null } });
    expect(await show(null)).toMatchObject({ playing: true, item: null });
    expect(
      await show({ type: 'track', name: 'Mine', uri: 'spotify:local:a:b:c:1', artists: null }),
    ).toMatchObject({ item: { title: 'Mine', uri: null, by: '' } });
  });

  it('stops asking while Spotify says so, and keeps showing what it had', async () => {
    const t = setup();
    await t.signIn();
    await t.now();
    vi.advanceTimersByTime(10_000);
    t.answers['GET /v1/me/player'] = {
      ...json({ error: { status: 429 }, reason: 'QUOTA_EXCEEDED' }, 429),
      headers: { 'retry-after': '7200' },
    };
    expect(await t.now()).toMatchObject({
      item: { title: 'One' },
      note: expect.stringMatching(/quota.*asks again/),
    });
    vi.advanceTimersByTime(3600_000);
    await t.now();
    expect(t.calls('GET /v1/me/player')).toHaveLength(2);
    t.answers['GET /v1/me/player'] = json(playing);
    vi.advanceTimersByTime(3601_000);
    expect(await t.now()).toMatchObject({ note: null, playing: true });
  });
});

describe('the menu', () => {
  it('lists playlists and devices, in the shapes Spotify uses now and used before', async () => {
    const t = setup();
    await t.signIn();
    t.answers['GET /v1/me/playlists'] = json({
      items: [
        null,
        { uri: 'spotify:playlist:p', name: 'New', items: { total: 1 }, images: null },
        {
          uri: 'spotify:playlist:q',
          name: 'Older',
          tracks: { total: 3 },
          owner: { display_name: 'Sam' },
        },
      ],
    });
    expect((await t.menu('playlists')).rows).toMatchObject([
      { title: 'New', sub: '1 track', image: null },
      { title: 'Older', sub: '3 tracks · Sam' },
    ]);
    t.answers['GET /v1/me/player/devices'] = json({
      devices: [
        playing.device,
        { id: 'p', name: 'Phone', type: 'Smartphone', supports_volume: false, volume_percent: 100 },
        { id: 'c', name: 'Car', type: 'Automobile', is_restricted: true },
      ],
    });
    expect((await t.menu('devices')).devices).toMatchObject([
      { name: 'Kitchen', active: true, volume: 40 },
      { name: 'Phone', active: false, volume: null },
    ]);
  });

  it('answers an unknown tab with the regular data', async () => {
    const t = setup();
    await t.signIn();
    expect(await t.menu('constructor')).toMatchObject({ state: 'ok' });
  });
});

describe('playback', () => {
  it('plays tracks in order, or an album or playlist, and shows the result at once', async () => {
    const t = setup();
    await t.signIn();
    await t.now();
    const body = () => t.calls('PUT /v1/me/player/play').at(-1)!.body;
    expect(await t.act('play')).toEqual({ ok: true });
    expect(body()).toBe('');
    await t.act('play', { uris: ['spotify:track:a', 'spotify:track:b'] });
    expect(JSON.parse(body()!)).toEqual({ uris: ['spotify:track:a', 'spotify:track:b'] });
    await t.act('play', { uris: ['spotify:playlist:p'] });
    expect(JSON.parse(body()!)).toEqual({ context_uri: 'spotify:playlist:p' });
    const asked = t.calls('GET /v1/me/player').length;
    await t.now();
    expect(t.calls('GET /v1/me/player')).toHaveLength(asked + 1);
  });

  it('starts on the only device around, and otherwise asks which', async () => {
    const t = setup();
    await t.signIn();
    t.answers['PUT /v1/me/player/play'] = (req) =>
      req.url.includes('device_id=d1')
        ? { status: 204 }
        : fail(404, 'Player command failed: No active device found', 'NO_ACTIVE_DEVICE');
    t.answers['GET /v1/me/player/devices'] = json({ devices: [playing.device] });
    expect(await t.act('play')).toEqual({ ok: true });
    t.answers['GET /v1/me/player/devices'] = json({ devices: [] });
    expect(await t.act('play')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Open Spotify/),
    });
  });

  it('says why Spotify refused', async () => {
    const t = setup();
    await t.signIn();
    t.answers['POST /v1/me/player/next'] = fail(403, 'Premium required', 'PREMIUM_REQUIRED');
    expect(await t.act('next')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Premium/),
    });
    t.answers['POST /v1/me/player/next'] = fail(403, 'Restriction violated', 'UNKNOWN');
    expect(await t.act('next')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/right now/),
    });
  });
});

describe('the background color', () => {
  const fill = (...colors: number[][]) => colors.flatMap((c) => [...c, 255]);
  it("is the cover's main hue, and none for a grey cover", () => {
    expect(dominant(fill([200, 30, 30], [190, 20, 30], [20, 20, 200]))).toMatch(/^hsl\((35\d|0) /);
    expect(dominant(fill([20, 20, 20], [240, 240, 240]))).toBeNull();
    expect(dominant([])).toBeNull();
  });
});
