import type { Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
import manifestJson from '../manifest.json' with { type: 'json' };
import mod from './backend.ts';
import {
  frameOrigins,
  teamLogo,
  type PlayerChannels,
  type PlayerData,
  type GamesData,
  type RedZoneData,
  type ScoreboardData,
  type ServerData,
  type SportsEvent,
  waysOf,
  type WatchingData,
} from './riskwatch.ts';

// JSON imports widen literals (colonyApi: number); the manifest is checked when packed.
const manifest = manifestJson as Manifest;

const URL_ = 'http://rw.lan:9191';
const HOST = 'rw.lan:9191';
const KEY = 'rwk_test_admin_key';
const H = 3_600_000;
const iso = (offsetH: number) => new Date(Date.now() + offsetH * H).toISOString();

const integration = (key = KEY): WidgetIntegration => ({
  id: 7,
  type: 'server',
  name: 'Riskwatch',
  config: { url: `${URL_}/` },
  secrets: { apiKey: key },
});

function event(id: number, over: Partial<SportsEvent> = {}): SportsEvent {
  return {
    id,
    league_id: 1,
    league_name: 'National Basketball Association',
    league_abbreviation: 'NBA',
    sport: 'basketball',
    kind: 'team',
    name: 'Atlanta Hawks at Los Angeles Lakers',
    short_name: 'ATL @ LAL',
    start_at: iso(1),
    time_tbd: false,
    status: 'scheduled',
    status_detail: '',
    home: {
      id: 13,
      name: 'Los Angeles Lakers',
      short_name: 'Lakers',
      abbreviation: 'LAL',
      logo_url: 'https://a.espncdn.com/i/teamlogos/nba/500/lal.png',
    },
    away: {
      id: 1,
      name: 'Atlanta Hawks',
      short_name: 'Hawks',
      abbreviation: 'ATL',
      logo_url: 'https://provider.example/atl.png',
    },
    meeting: '',
    session_label: '',
    removed: false,
    home_score: '',
    away_score: '',
    estimated_end: iso(3.5),
    streams: [],
    channels: [
      { channel_id: 9001, name: 'NBA: Hawks @ Lakers', kind: 'event', feed: '', waiting: false },
    ],
    ...over,
  };
}

const EVENTS: SportsEvent[] = [
  event(1, {
    start_at: iso(-1),
    estimated_end: iso(1.5),
    status: 'live',
    status_detail: 'Q3 4:12',
    home_score: '88',
    away_score: '91',
  }),
  event(2, {
    name: 'Chicago Bears at Detroit Lions',
    league_abbreviation: 'NFL',
    home: { id: 8, name: 'Detroit Lions', short_name: 'Lions', abbreviation: 'DET', logo_url: '' },
    away: { id: 3, name: 'Chicago Bears', short_name: 'Bears', abbreviation: 'CHI', logo_url: '' },
    start_at: iso(2),
    estimated_end: iso(5),
    channels: [
      {
        channel_id: 9010,
        name: 'NFL: Bears @ Lions [Away]',
        kind: 'event',
        feed: 'Away',
        waiting: true,
      },
      { channel_id: 9002, name: 'NFL: Bears @ Lions', kind: 'event', feed: '', waiting: true },
    ],
  }),
  // Not carried by anything.
  event(3, {
    name: 'Utah at Boston',
    start_at: iso(3),
    channels: [],
    home: null,
    away: null,
    short_name: 'UTA @ BOS',
  }),
  // Too far ahead for the default 12 hours.
  event(4, { start_at: iso(30), estimated_end: iso(33) }),
  event(5, { status: 'final', start_at: iso(-5), estimated_end: iso(-2) }),
];

interface Fake {
  admin?: boolean;
  spoilerFree?: boolean;
  calls?: FakeHttpRequest[];
  streams?: unknown[];
  /** The player page's Content-Security-Policy; without it, a Riskwatch that allows nobody. */
  csp?: string;
}

function riskwatch(o: Fake = {}) {
  return (req: FakeHttpRequest) => {
    o.calls?.push(req);
    const u = new URL(req.url);
    const auth = req.headers?.authorization;
    if (u.pathname === '/embed/watch/1')
      return {
        status: auth ? 500 : 200,
        body: '<!doctype html>',
        ...(o.csp ? { headers: { 'content-security-policy': o.csp } } : {}),
      };
    if (auth !== `Bearer ${KEY}` && auth !== 'Bearer rwk_viewer_key')
      return { status: 401, body: '{"error":{"code":"unauthorized","message":"no"}}' };
    const admin = auth === `Bearer ${KEY}` && o.admin !== false;
    const json = (v: unknown) => ({ status: 200, body: JSON.stringify(v) });
    const forbidden = {
      status: 403,
      body: '{"error":{"code":"forbidden","message":"Admins only"}}',
    };
    const p = u.pathname.replace('/api/v1', '');
    const m = req.method ?? 'GET';
    if (p === '/system/info') return json({ version: '1.4.0' });
    if (p === '/me/sports') return json({ spoiler_free: o.spoilerFree ?? false });
    if (p === '/sports/events') return json({ items: EVENTS, total: EVENTS.length });
    if (p === '/sports/teams')
      return json([
        { id: 13, color: '552583' },
        { id: 1, color: 'red;}' },
      ]);
    if (p === '/redzone')
      return json({
        items: [
          {
            channel_id: 8000,
            name: 'NFL RedZone',
            enabled: true,
            playing: true,
            on_air_event_id: 2,
            on_air_since: iso(-0.1),
            locked_event_id: 0,
            games: [
              {
                event_id: 2,
                name: 'Bears @ Lions',
                league: 'NFL',
                score: 80,
                clock: '4th 2:31',
                break: false,
                moment: true,
                followed: false,
                reasons: [
                  { text: 'Red zone', spoiler: false, moment: true },
                  { text: 'Tied', spoiler: true, moment: false },
                ],
              },
            ],
          },
        ],
      });
    if (p === '/channels')
      return json({
        items: [
          { id: 12, name: 'ESPN', number: 206, enabled: true, active_stream_count: 2 },
          { id: 13, name: 'ESPN off', number: 207, enabled: false, active_stream_count: 2 },
          { id: 14, name: 'ESPN empty', number: null, enabled: true, active_stream_count: 0 },
        ],
      });
    if (!admin) return forbidden;
    if (p === '/dashboard')
      return json({
        streams: o.streams ?? [],
        providers: [
          {
            id: 1,
            name: 'Main',
            enabled: true,
            max_connections: 2,
            in_use: 1,
            last_error: '',
            streams: 900,
            last_success_at: iso(-1),
            account_expires_at: iso(24 * 3),
          },
          {
            id: 2,
            name: 'Off',
            enabled: false,
            max_connections: 1,
            in_use: 0,
            last_error: 'x',
            streams: 0,
            last_success_at: null,
            account_expires_at: null,
          },
        ],
        guides: [{ name: 'XMLTV', enabled: true, guide_end: iso(24 * 5), last_error: '' }],
        counts: { viewers: 2, open_issues: 3, event_channels: 4, enabled_channels: 50 },
        events: [],
      });
    if (p === '/system/update') return json({ update_available: true, changelog: [{}, {}] });
    if (p === '/system/update/check' && m === 'POST')
      return json({ update_available: false, changelog: [] });
    if (/^\/channels\/\d+$/.test(p))
      return json({
        streams: [
          { id: 501, quality: { label: '1080p60' } },
          { id: 502, quality: null },
        ],
      });
    if (p === '/providers')
      return json([
        { id: 1, enabled: true, refreshing: false },
        { id: 2, enabled: false, refreshing: false },
      ]);
    if (/^\/providers\/\d+\/refresh$/.test(p) && m === 'POST') return json({ status: 'started' });
    if (p === '/auto/run' && m === 'POST')
      return json({
        channels_created: 1,
        channels_updated: 4,
        channels_removed: 0,
        event_channels: 12,
        issues: 2,
      });
    return { status: 404, body: '{"error":{"code":"not_found","message":"no"}}' };
  };
}

const core = (o: Fake = {}, hosts = [HOST]) =>
  createFakeCore(mod, { manifest, integrationHosts: hosts, http: riskwatch(o) });

describe('riskwatch games widget', () => {
  it('lists live games, then the ones coming up, with Watch links to the main feed', async () => {
    const calls: FakeHttpRequest[] = [];
    const c = core({ calls });
    const d = (await c.widget('games', {}, integration())) as unknown as GamesData;
    expect(d.server).toBe(HOST);
    expect(d.live.map((g) => g.id)).toEqual([1]);
    expect(d.live[0]).toMatchObject({
      title: 'Hawks @ Lakers',
      league: 'NBA',
      live: true,
      detail: 'Q3 4:12',
      score: '91–88',
      watchUrl: `${URL_}/watch/9001`,
      detailsUrl: `${URL_}/?event=1`,
    });
    // Unwatchable (3), too far (4) and final (5) games are left out.
    expect(d.upcoming.map((g) => g.id)).toEqual([2]);
    expect(d.upcoming[0]).toMatchObject({
      watchUrl: `${URL_}/watch/9002`,
      waiting: true,
      score: null,
    });
    const ev = calls.find((r) => r.url.includes('/sports/events'))!;
    expect(ev.headers?.authorization).toBe(`Bearer ${KEY}`);
    expect(new URL(ev.url).searchParams.get('watch')).toBe('true');
  });

  it('links to the address for links while calling the API at the server address', async () => {
    const calls: FakeHttpRequest[] = [];
    const c = core({ calls });
    await c.start();
    const bound = integration();
    bound.config = { url: URL_, linkUrl: 'https://tv.example.com/' };
    const d = (await c.widget('games', {}, bound)) as unknown as GamesData;
    expect(d.live[0]).toMatchObject({
      watchUrl: 'https://tv.example.com/watch/9001',
      detailsUrl: 'https://tv.example.com/?event=1',
    });
    expect(calls.every((r) => r.url.startsWith(`${URL_}/api/v1/`))).toBe(true);
    // Search links, built in the background, use it too.
    await c.runSchedules('search-cache');
    expect((await c.search('lakers'))[0]?.href).toBe('https://tv.example.com/watch/9001');
  });

  it('hides scores for spoiler-free users and honours the options', async () => {
    const calls: FakeHttpRequest[] = [];
    const c = core({ spoilerFree: true, calls });
    const d = (await c.widget(
      'games',
      { hours: 48, watchable: false, followed: true, limit: 3 },
      integration(),
    )) as unknown as GamesData;
    expect(d.live[0]?.score).toBeNull();
    expect([...d.live, ...d.upcoming].map((g) => g.id)).toEqual([1, 2, 3]);
    expect(d.more).toBe(1);
    const q = new URL(calls.find((r) => r.url.includes('/sports/events'))!.url).searchParams;
    expect(q.get('followed')).toBe('true');
  });

  it('asks for a server when the widget is unbound, and reports a refused key', async () => {
    const c = core();
    await expect(c.widget('games', {})).rejects.toThrow(/Riskwatch server/);
    await expect(c.widget('games', {}, integration('rwk_wrong'))).rejects.toThrow(
      /refused the API key/,
    );
  });
});

describe('riskwatch games widget, teams', () => {
  it('has the teams with colors and logos, and hides scores for spoiler-free users', async () => {
    const d = (await core().widget('games', {}, integration())) as unknown as GamesData;
    expect(d.live[0]).toMatchObject({
      away: { name: 'Hawks', score: '91', leading: true },
      home: { name: 'Lakers', color: '#552583', logo: expect.stringContaining('espncdn.com') },
    });
    const free = (await core({ spoilerFree: true }).widget(
      'games',
      { logos: false },
      integration(),
    )) as unknown as GamesData;
    expect(free.live[0]?.home).toMatchObject({ score: null, leading: false, logo: null });
  });
});

describe('riskwatch scoreboard widget', () => {
  it('adds teams, colors and logos to the games, live first', async () => {
    const calls: FakeHttpRequest[] = [];
    const c = core({ calls });
    const d = (await c.widget('scoreboard', {}, integration())) as unknown as ScoreboardData;
    expect(d.cards.map((x) => x.id)).toEqual([1, 2]);
    expect(d.cards[0]).toMatchObject({
      live: true,
      detail: 'Q3 4:12',
      watchUrl: `${URL_}/watch/9001`,
      // A logo from an unknown host and a color that isn't one are dropped.
      away: { name: 'Hawks', score: '91', leading: true, logo: null, color: null },
      home: {
        name: 'Lakers',
        score: '88',
        leading: false,
        logo: 'https://a.espncdn.com/i/teamlogos/nba/500/lal.png',
        color: '#552583',
      },
    });
    expect(d.cards[1]?.away).toMatchObject({ name: 'Bears', score: null, leading: false });
    // Colors are kept: a second refresh doesn't ask again.
    await c.widget('scoreboard', {}, integration());
    expect(calls.filter((r) => r.url.includes('/sports/teams'))).toHaveLength(1);
  });

  it('gives nothing away to spoiler-free users, and can leave logos out', async () => {
    const d = (await core({ spoilerFree: true }).widget(
      'scoreboard',
      { logos: false },
      integration(),
    )) as unknown as ScoreboardData;
    for (const side of [d.cards[0]?.away, d.cards[0]?.home])
      expect(side).toMatchObject({ score: null, leading: false, logo: null });
  });

  it('shows events without two teams by their title', async () => {
    const d = (await core().widget(
      'scoreboard',
      { watchable: false },
      integration(),
    )) as unknown as ScoreboardData;
    expect(d.cards.find((x) => x.id === 3)).toMatchObject({
      title: 'UTA @ BOS',
      away: null,
      home: null,
    });
  });

  it('only takes logos from the sports sites, over https', () => {
    expect(teamLogo('https://r2.thesportsdb.com/x.png')).toBe('https://r2.thesportsdb.com/x.png');
    expect(teamLogo('http://a.espncdn.com/x.png')).toBeNull();
    expect(teamLogo('https://notespncdn.com/x.png')).toBeNull();
    expect(teamLogo('nonsense')).toBeNull();
  });
});

describe('riskwatch now watching widget', () => {
  const viewer = (id: number, username: string, min: number) => ({
    id,
    username,
    device: 'Chrome on Windows',
    output: 'browser',
    client_ip: '203.0.113.9',
    started_at: iso(-min / 60),
  });
  const relay = (channel_id: number, over: object) => ({
    channel_id,
    channel_name: `Channel ${channel_id}`,
    preset: '',
    stream_id: 1,
    viewers: [],
    ...over,
  });
  const streams = [
    relay(12, { stream_id: 502, viewers: [viewer(1, 'robin', 5)] }),
    relay(9001, { stream_id: 501, viewers: [viewer(2, 'sam', 10)] }),
    // The same channel, transcoded for someone else.
    relay(9001, { stream_id: 501, preset: '720p', viewers: [viewer(3, 'alex', 90)] }),
    // Only a background check reads it.
    relay(13, {}),
  ];

  it('groups viewers by channel with the game and quality, busiest first', async () => {
    const d = (await core({ streams }).widget(
      'watching',
      {},
      integration(),
    )) as unknown as WatchingData;
    expect(d).toMatchObject({ admin: true, viewers: 3 });
    expect(d.channels).toHaveLength(2);
    expect(d.channels[0]).toMatchObject({
      name: 'Channel 9001',
      game: {
        title: 'Hawks @ Lakers',
        league: 'NBA',
        detail: 'Q3 4:12',
        away: { abbreviation: 'ATL', score: '91', leading: true },
        home: { abbreviation: 'LAL', score: '88', color: '#552583' },
      },
      quality: '1080p60',
      watchUrl: `${URL_}/watch/9001`,
    });
    expect(d.channels[0]?.viewers.map((v) => v.name)).toEqual(['alex', 'sam']);
    expect(d.channels[1]).toMatchObject({ name: 'Channel 12', game: null, quality: '' });
    expect(JSON.stringify(d)).not.toContain('203.0.113.9');
  });

  it('gives no score away to spoiler-free users, and can leave logos out', async () => {
    const d = (await core({ streams, spoilerFree: true }).widget(
      'watching',
      { logos: false },
      integration(),
    )) as unknown as WatchingData;
    const game = d.channels[0]?.game;
    expect(game).toMatchObject({ title: 'Hawks @ Lakers', score: null });
    for (const side of [game?.away, game?.home])
      expect(side).toMatchObject({ score: null, leading: false, logo: null });
  });

  it('leaves names out when asked, and needs an admin key', async () => {
    const c = core({ streams });
    const d = await c.widget('watching', { showUsers: false }, integration());
    expect(JSON.stringify(d)).not.toMatch(/robin|sam|alex/);
    expect(await c.widget('watching', {}, integration('rwk_viewer_key'))).toMatchObject({
      admin: false,
      channels: [],
    });
  });
});

describe('riskwatch player widget', () => {
  const CSP = "frame-ancestors 'self' https://colony.example.com http://192.168.1.9:8080";

  it('offers live games with every way to watch, and the sites the player may be shown on', async () => {
    const calls: FakeHttpRequest[] = [];
    const c = core({ calls, csp: CSP, admin: false });
    const bound = integration('rwk_viewer_key');
    bound.config = { url: URL_, linkUrl: 'https://tv.example.com' };
    const d = (await c.widget('player', {}, bound)) as unknown as PlayerData;
    expect(d.url).toBe('https://tv.example.com');
    expect(d.allowed).toEqual(['https://colony.example.com', 'http://192.168.1.9:8080']);
    // 2 starts in two hours: too early to watch.
    expect(d.games.map((g) => g.id)).toEqual([1]);
    expect(d.games[0]).toMatchObject({
      title: 'Hawks @ Lakers',
      live: true,
      ways: [{ kind: 'channel', id: 9001, label: 'Main', title: 'Hawks @ Lakers' }],
    });
    // Neither the key nor the score reaches the board.
    expect(JSON.stringify(d)).not.toMatch(/rwk_|"91"|"88"/);
  });

  it('orders the ways to watch: own channel, its feeds, guide channels, provider feeds', () => {
    const e = event(9, {
      channels: [
        { channel_id: 1, name: 'ESPN', kind: 'guide', feed: '', waiting: false },
        { channel_id: 2, name: 'x', kind: 'event', feed: 'Away', waiting: false },
        { channel_id: 3, name: 'x', kind: 'event', feed: '', waiting: false },
      ],
      streams: [
        { stream_id: 4, feed: '', alternate: true },
        { stream_id: 5, feed: 'Home' },
      ],
    });
    expect(waysOf(e).map((w) => [w.kind, w.id, w.label])).toEqual([
      ['channel', 3, 'Main'],
      ['channel', 2, 'Away'],
      ['channel', 1, 'ESPN'],
      ['stream', 5, 'Home'],
      ['stream', 4, 'Alternate view'],
    ]);
  });

  it('says when Riskwatch lets nobody show its player', async () => {
    const d = (await core().widget('player', {}, integration())) as unknown as PlayerData;
    expect(d.allowed).toBeNull();
    expect(frameOrigins("default-src 'self'; frame-ancestors 'self'")).toBeNull();
    expect(frameOrigins("default-src 'self'; frame-ancestors https://a.example")).toEqual([
      'https://a.example',
    ]);
  });

  it('finds channels that can play', async () => {
    const calls: FakeHttpRequest[] = [];
    const c = core({ calls });
    const find = (q: string) =>
      c.widget('player', {}, integration(), { q }) as unknown as Promise<PlayerChannels>;
    expect(await find('espn & co')).toEqual({ channels: [{ id: 12, name: 'ESPN', number: 206 }] });
    expect(new URL(calls.at(-1)!.url).searchParams.get('q')).toBe('espn & co');
    expect(await find('  ')).toEqual({ channels: [] });
  });
});

describe('riskwatch server widget and health check', () => {
  it('summarises the dashboard for an admin key', async () => {
    const d = (await core().widget('server', {}, integration())) as unknown as ServerData;
    expect(d).toMatchObject({
      admin: true,
      version: '1.4.0',
      viewers: 2,
      eventChannels: 4,
      openIssues: 3,
      updateAvailable: true,
      state: 'degraded',
      providers: [{ name: 'Main', inUse: 1, max: 2 }],
    });
    expect(d.reasons[0]).toMatch(/Main: account expires/);
  });

  it("says a viewer's key can't show health", async () => {
    const d = (await core().widget(
      'server',
      {},
      integration('rwk_viewer_key'),
    )) as unknown as ServerData;
    expect(d).toMatchObject({ admin: false, state: 'up', providers: [] });
  });

  it('tests the connection: down on a bad key, degraded with reasons, and remembers the server', async () => {
    const c = core();
    expect(await c.integrationTest('server', { url: URL_ }, { apiKey: 'rwk_wrong' })).toMatchObject(
      {
        state: 'down',
      },
    );
    expect(await c.integrationTest('server', { url: URL_ }, {})).toMatchObject({
      state: 'down',
      reason: 'No API key is set.',
    });
    const ok = await c.integrationTest('server', { url: URL_ }, { apiKey: KEY });
    expect(ok).toMatchObject({ state: 'degraded' });
    expect(c.secrets.size).toBe(1);
    expect([...c.secrets.values()]).toEqual([KEY]);
  });
});

describe('riskwatch redzone widget', () => {
  it('shows what is on screen and drops spoiler reasons when spoiler-free', async () => {
    const d = (await core({ spoilerFree: true }).widget(
      'redzone',
      {},
      integration(),
    )) as unknown as RedZoneData;
    expect(d.channels[0]).toMatchObject({
      name: 'NFL RedZone',
      watchUrl: `${URL_}/watch/8000`,
      onAir: 'Bears @ Lions',
      games: [{ name: 'Bears @ Lions', clock: '4th 2:31', why: 'Red zone', hot: true }],
    });
    const open = (await core().widget(
      'redzone',
      { games: 0 },
      integration(),
    )) as unknown as RedZoneData;
    expect(open.channels[0]?.games).toEqual([]);
  });
});

describe('riskwatch background work', () => {
  it('needs a server before actions can run', async () => {
    expect(await core().action('run-auto')).toMatchObject({
      ok: false,
      message: /No Riskwatch server/,
    });
  });

  it('runs admin actions against the remembered server', async () => {
    const calls: FakeHttpRequest[] = [];
    const c = core({ calls });
    await c.widget('games', {}, integration());
    expect(await c.action('refresh-providers')).toEqual({
      ok: true,
      message: 'Refreshing 1 provider in the background.',
    });
    expect(calls.filter((r) => r.method === 'POST').map((r) => new URL(r.url).pathname)).toEqual([
      '/api/v1/providers/1/refresh',
    ]);
    expect(await c.action('run-auto')).toMatchObject({ ok: true, message: /1 channel created/ });
    expect(await c.action('check-updates')).toEqual({
      ok: true,
      message: 'Riskwatch is up to date.',
    });
  });

  it("explains that a viewer's key can't run admin actions", async () => {
    const c = core();
    await c.widget('games', {}, integration('rwk_viewer_key'));
    expect(await c.action('run-auto')).toEqual({
      ok: false,
      message: "This needs an admin's API key.",
    });
  });

  it('writes metrics every minute for admin keys', async () => {
    const c = core();
    await c.start();
    await c.widget('server', {}, integration());
    await c.runSchedules('metrics');
    expect(c.metrics.map((m) => [m.key, m.value, m.tags])).toEqual([
      ['riskwatch.viewers', 2, { server: HOST }],
      ['riskwatch.event_channels', 4, { server: HOST }],
      ['riskwatch.open_issues', 3, { server: HOST }],
      ['riskwatch.provider.in_use', 1, { server: HOST, provider: 'Main' }],
    ]);
  });

  it('searches the cached schedule and links live games to the player', async () => {
    const c = core();
    await c.start();
    await c.integrationTest('server', { url: URL_ }, { apiKey: KEY });
    const live = await c.search('lakers');
    expect(live[0]).toMatchObject({
      title: 'Hawks @ Lakers',
      href: `${URL_}/watch/9001`,
      subtitle: expect.stringMatching(/^Live now · NBA/),
    });
    const later = await c.search('bears lions');
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({ title: 'Bears @ Lions', href: `${URL_}/?event=2` });
    expect(await c.search('nobody')).toEqual([]);
  });

  it('forgets a server whose integration is gone', async () => {
    const c = createFakeCore(mod, { manifest, integrationHosts: [], http: riskwatch() });
    await c.start();
    // Seen while its integration still existed.
    await c.integrationTest('server', { url: URL_ }, { apiKey: KEY });
    expect(c.secrets.size).toBe(1);
    await c.runSchedules('metrics');
    expect(c.secrets.size).toBe(0);
    expect(await c.search('lakers')).toEqual([]);
  });

  it('serves fixtures in mock mode', async () => {
    const c = createFakeCore(mod, { manifest, mock: true });
    expect(((await c.widget('games')) as unknown as GamesData).live[0]).toMatchObject({
      title: 'Hawks @ Lakers',
    });
    expect(await c.widget('server')).toMatchObject({ admin: true });
    expect(await c.widget('scoreboard')).toMatchObject({ cards: { length: 4 } });
    expect(await c.widget('watching')).toMatchObject({ viewers: 3 });
    expect(await c.widget('redzone')).toMatchObject({ channels: [{ name: 'RedZone' }] });
  });
});
