import { createFakeCore, type FakeHttpRequest, type FakeHttpResponse } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifest from '../manifest.json' with { type: 'json' };
import mod, { type AccountData, type FriendsData } from './backend.ts';
import { personOf, secure, titleOf } from './people.ts';

const CLIENT = '01234567-89ab-cdef-0123-456789abcdef';
const START = Date.parse('2026-12-26T02:00:00Z');

type Obj = Record<string, unknown>;
type Answer = FakeHttpResponse | ((req: FakeHttpRequest) => FakeHttpResponse);
const json = (o: unknown, status = 200, headers = {}): FakeHttpResponse => ({
  status,
  headers,
  body: JSON.stringify(o),
});

/** As Xbox sends them. */
const person = (gamertag: string, over: Obj = {}): Obj => ({
  xuid: '2533270000000001',
  isFavorite: false,
  displayName: gamertag,
  realName: 'A Real Name',
  displayPicRaw: `http://images-eds.xboxlive.com/image?url=${gamertag}.x-&background=0xababab&mode=Padding&format=png`,
  gamertag,
  modernGamertag: gamertag,
  presenceState: 'Offline',
  presenceText: 'Offline',
  lastSeenDateTimeUtc: null,
  presenceDetails: [],
  titlePresence: { IsCurrentlyPlaying: false, TitleName: null, TitleId: null },
  ...over,
});
const doing = (TitleId: string, PresenceText: string, over: Obj = {}): Obj => ({
  presenceState: 'Online',
  presenceText: PresenceText,
  presenceDetails: [
    {
      Device: 'Scarlett',
      PresenceText,
      State: 'Active',
      TitleId,
      IsPrimary: true,
      IsGame: true,
      RichPresenceText: null,
      ...over,
    },
  ],
});
const title = (id: string, name: string) => ({
  titles: [
    {
      titleId: id,
      name,
      displayImage: `http://store-images.s-microsoft.com/image/${id}-box`,
      images: [
        { type: 'Poster', url: `http://store-images.s-microsoft.com/image/${id}-poster` },
        { type: 'SuperHeroArt', url: `http://store-images.s-microsoft.com/image/${id}-hero` },
      ],
    },
  ],
});

function setup() {
  let issued = 0;
  const people: Obj[] = [];
  const tokens = () =>
    json({ access_token: `ms-${++issued}`, refresh_token: `refresh-${issued}`, expires_in: 3600 });
  const answers: Record<string, Answer> = {
    devicecode: json({
      device_code: 'device-1',
      user_code: 'ABCD1234',
      verification_uri: 'https://www.microsoft.com/link',
      expires_in: 900,
      interval: 5,
    }),
    token: json({ error: 'authorization_pending' }, 400),
    authenticate: json({ Token: 'user-token' }),
    authorize: () =>
      json({
        Token: `xsts-${issued}`,
        NotAfter: new Date(Date.now() + 16 * 3_600_000).toISOString(),
        DisplayClaims: { xui: [{ uhs: 'hash', xid: '42', gtg: 'SamPlays' }] },
      }),
    people: () => json({ people }),
    titles: (req) => {
      const id = /titleid\((\d+)\)/.exec(req.url)![1]!;
      return id === '404' ? json({}, 404) : json(title(id, `Game ${id}`));
    },
  };
  const kind = (url: string) => {
    const u = new URL(url);
    if (u.hostname.startsWith('peoplehub')) return 'people';
    if (u.pathname.includes('/titlehistory/')) return 'history';
    if (u.hostname.startsWith('userstats')) return 'stats';
    if (u.hostname.startsWith('titlehub')) return 'titles';
    return u.pathname.split('/').at(-1)!;
  };
  const core = createFakeCore(mod, {
    manifest: manifest as never,
    http: (req) => {
      const a = answers[kind(req.url)]!;
      return typeof a === 'function' ? a(req) : a;
    },
  });
  const account = () => core.page('account') as Promise<AccountData>;
  return {
    core,
    people,
    answers,
    tokens,
    account,
    calls: (k: string) => core.httpCalls.filter((c) => kind(c.url) === k),
    connect: (clientId = CLIENT) => core.action('connect', null, { clientId }),
    friends: (options = {}) => core.widget('friends', options) as Promise<FriendsData>,
    signIn: async () => {
      await core.start();
      await core.action('connect', null, { clientId: CLIENT });
      answers.token = tokens;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await account()).toMatchObject({ gamertag: 'SamPlays', pending: null });
    },
  };
}

beforeEach(() => void vi.useFakeTimers({ now: START }));
afterEach(() => void vi.useRealTimers());

describe('signing in', () => {
  it('shows a code, waits for it, and keeps the sign-in encrypted', async () => {
    const t = setup();
    await t.core.start();
    expect(await t.friends()).toMatchObject({ state: 'setup' });
    expect(t.core.httpCalls).toHaveLength(0);

    expect(await t.connect()).toEqual({ ok: true });
    expect(new URLSearchParams(t.calls('devicecode')[0]!.body).get('scope')).toBe(
      'XboxLive.signin offline_access',
    );
    expect((await t.account()).pending).toEqual({
      code: 'ABCD1234',
      url: 'https://www.microsoft.com/link',
      until: '2026-12-26T02:15:00.000Z',
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.calls('token')).toHaveLength(2);
    expect(await t.account()).toMatchObject({ gamertag: null, pending: { code: 'ABCD1234' } });

    t.answers.token = t.tokens;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await t.account()).toMatchObject({
      gamertag: 'SamPlays',
      expired: false,
      pending: null,
      problem: null,
    });
    expect(JSON.parse(t.calls('authenticate')[0]!.body!)).toMatchObject({
      Properties: { RpsTicket: 'd=ms-1' },
    });
    expect(t.core.secrets.get('refresh')).toBe('refresh-1');
    expect(JSON.stringify([...t.core.kv.values()])).not.toMatch(/refresh-1|ms-1|xsts-1/);
    expect(t.core.statuses.at(-1)).toMatchObject({ state: 'up' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.calls('token')).toHaveLength(3);
  });

  it('says what to change when Microsoft or Xbox refuses', async () => {
    const t = setup();
    await t.core.start();
    expect(await t.connect('nope')).toMatchObject({
      ok: false,
      message: expect.stringContaining('application ID'),
    });
    t.answers.devicecode = json(
      { error: 'unauthorized_client', error_description: 'AADSTS700016: not found' },
      400,
    );
    expect(await t.connect()).toMatchObject({
      ok: false,
      message: expect.stringContaining('personal'),
    });

    const failsWith = async (kind: string, answer: Answer) => {
      const u = setup();
      await u.core.start();
      await u.connect();
      u.answers.token = u.tokens;
      u.answers[kind] = answer;
      await vi.advanceTimersByTimeAsync(5_000);
      const a = await u.account();
      expect(a).toMatchObject({ gamertag: null, pending: null });
      return a.problem;
    };
    expect(
      await failsWith(
        'token',
        json({ error: 'invalid_client', error_description: 'AADSTS7000218: secret' }, 401),
      ),
    ).toContain('Allow public client flows');
    expect(await failsWith('token', json({ error: 'authorization_declined' }, 400))).toContain(
      'declined',
    );
    expect(await failsWith('authorize', json({ XErr: 2148916233 }, 401))).toContain(
      'no Xbox profile',
    );
    expect(await failsWith('authorize', json({ XErr: 2148916238 }, 401))).toContain('child');
  });

  it('gives up when the code runs out, and forgets it on disconnect', async () => {
    const t = setup();
    await t.core.start();
    await t.connect();
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    expect(await t.account()).toMatchObject({
      pending: null,
      problem: expect.stringContaining('ran out'),
    });
    await t.connect();
    await t.core.action('disconnect');
    const before = t.calls('token').length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.calls('token')).toHaveLength(before);
  });

  it('renews the sign-in by itself and says once when it ended', async () => {
    const t = setup();
    await t.signIn();
    await t.friends();
    expect(t.calls('token')).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(17 * 3_600_000);
    await Promise.all([t.friends(), t.friends()]);
    expect(t.calls('token')).toHaveLength(2);
    expect(t.core.secrets.get('refresh')).toBe('refresh-2');
    await t.core.runSchedules();
    expect(t.core.secrets.get('refresh')).toBe('refresh-3');

    t.answers.token = json({ error: 'invalid_grant' }, 400);
    await vi.advanceTimersByTimeAsync(17 * 3_600_000);
    expect(await t.friends()).toMatchObject({ state: 'expired' });
    expect(await t.friends()).toMatchObject({ state: 'expired' });
    expect(t.core.notifications).toHaveLength(1);
    expect(await t.account()).toMatchObject({ expired: true, clientId: CLIENT });
  });
});

describe('friends', () => {
  it('groups by game over devices, with art, and lists who else is online', async () => {
    const t = setup();
    await t.signIn();
    t.people.push(
      person('Robin', doing('1', 'Game 1')),
      person('Sasha', {
        ...doing('1', 'Game 1', { RichPresenceText: 'In a match' }),
        isFavorite: true,
      }),
      person('Kit', doing('404', 'Odd Game', { Device: 'Win32' })),
      person('Alex', doing('9', 'Netflix', { IsGame: false })),
      person('Sam', { presenceState: 'Away' }),
      person('Quinn', { lastSeenDateTimeUtc: '2026-12-26T01:00:00.123Z' }),
      person('Noor', { lastSeenDateTimeUtc: '2026-12-20T01:00:00Z' }),
      person('Jules', { lastSeenDateTimeUtc: '0001-01-01T00:00:00' }),
    );
    const d = await t.friends();
    expect(d).toMatchObject({ state: 'ok', total: 8, note: null });
    expect(d.games).toEqual([
      {
        game: 'Game 1',
        art: 'https://store-images.s-microsoft.com/image/1-hero',
        count: 2,
        players: [
          expect.objectContaining({ name: 'Sasha', doing: 'In a match', device: 'Xbox' }),
          expect.objectContaining({ name: 'Robin', doing: null }),
        ],
      },
      {
        game: 'Odd Game',
        art: null,
        count: 1,
        players: [expect.objectContaining({ name: 'Kit', device: 'PC' })],
      },
    ]);
    expect(d.online.count).toBe(2);
    expect(d.online.players).toMatchObject([
      { name: 'Alex', doing: 'Netflix' },
      { name: 'Sam', away: true },
    ]);
    expect(d.recent).toMatchObject([{ name: 'Quinn', at: '2026-12-26T01:00:00.123Z' }]);
    expect(JSON.stringify(d)).not.toContain('Real Name');
    expect(t.calls('people')[0]!.headers).toMatchObject({
      authorization: 'XBL3.0 x=hash;xsts-1',
      'x-xbl-contract-version': '7',
    });

    // One answer for all boards, and art is only looked up once.
    await t.friends();
    expect(t.calls('people')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await t.friends();
    expect(t.calls('people')).toHaveLength(2);
    expect(t.calls('titles')).toHaveLength(2);
  });

  it('leaves names out of the data when the widget does', async () => {
    const t = setup();
    await t.signIn();
    t.people.push(
      person('Robin', doing('1', 'Game 1')),
      person('Alex', { presenceState: 'Online' }),
      person('Quinn', { lastSeenDateTimeUtc: '2026-12-26T01:00:00Z' }),
    );
    const d = await t.friends({ names: false });
    expect(d.games[0]).toMatchObject({ count: 1, players: [] });
    expect(d.online).toEqual({ count: 1, players: [] });
    expect(JSON.stringify(d)).not.toMatch(/Robin|Alex|Quinn/);
  });

  it('keeps the last answer while Xbox wants a break', async () => {
    const t = setup();
    await t.signIn();
    t.people.push(person('Robin', doing('1', 'Game 1')));
    await t.friends();
    const works = t.answers.people!;
    t.answers.people = json({}, 429, { 'retry-after': '120' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await t.friends()).toMatchObject({
      games: [{ game: 'Game 1' }],
      note: expect.stringContaining('slow down'),
    });
    await t.friends();
    expect(t.calls('people')).toHaveLength(2);
    t.answers.people = works;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await t.friends()).toMatchObject({ note: null });
  });

  it('gets a new token once when Xbox refuses the old one', async () => {
    const t = setup();
    await t.signIn();
    t.answers.people = (req) =>
      req.headers?.authorization?.endsWith('xsts-1') ? json({}, 401) : json({ people: [] });
    expect(await t.friends()).toMatchObject({ state: 'ok', total: 0 });
    t.answers.people = json({}, 503);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(t.friends()).rejects.toThrow('HTTP 503');
  });
});

describe('hours', () => {
  const played = (id: string, name: string, hoursAgo: number, over: Obj = {}): Obj => ({
    ...title(id, name).titles[0],
    type: 'Game',
    devices: ['PC', 'XboxSeries'],
    titleHistory: { lastTimePlayed: new Date(Date.now() - hoursAgo * 3_600_000).toISOString() },
    ...over,
  });
  const read = async (t: ReturnType<typeof setup>) =>
    ((await t.core.service('xbox-playtime', 'read')) as { accounts: Obj[] }).accounts;

  it('gives them per game, and asks again only for games played lately', async () => {
    const t = setup();
    const titles = [
      played('1', 'Now', 1),
      played('2', 'Before', 500),
      played('3', 'Uncounted', 500),
      played('4', 'An app', 1, { type: 'Application' }),
      played('5', 'From another store', 1, { devices: ['Win32'] }),
    ];
    const minutes: Record<string, string> = { 1: '60', 2: '900' };
    const asked: string[][] = [];
    t.answers.history = () => json({ xuid: '42', titles });
    t.answers.stats = (req) => {
      const body = JSON.parse(req.body!) as { xuids: string[]; stats: { titleId: string }[] };
      expect(req.method).toBe('POST');
      expect(body.xuids).toEqual(['42']);
      const ids = body.stats.map((s) => s.titleId);
      asked.push(ids);
      const stats = ids
        .filter((id) => minutes[id])
        .map((id) => ({ name: 'MinutesPlayed', titleid: id, value: minutes[id] }));
      return json({ statlistscollection: [{ arrangebyfieldid: '42', stats }] });
    };
    await t.core.start();
    expect(await read(t)).toEqual([]);
    await t.signIn();
    expect(await read(t)).toMatchObject([
      {
        id: '42',
        name: 'SamPlays',
        problem: null,
        games: [
          { id: '1', name: 'Now', minutes: 60, lastPlayed: START - 3_600_000 },
          { id: '2', name: 'Before', minutes: 900 },
        ],
      },
    ]);
    minutes['1'] = '75';
    expect((await read(t))[0]).toMatchObject({ games: [{ minutes: 75 }, { minutes: 900 }] });
    expect(asked).toEqual([['1', '2', '3'], ['1']]);

    t.answers.stats = json({}, 503);
    expect(await read(t)).toMatchObject([{ id: null, name: 'SamPlays', games: [] }]);
  });
});

describe('reading', () => {
  it('fixes picture addresses', () => {
    expect(personOf(person('Robin')).avatar).toBe(
      'https://images-eds-ssl.xboxlive.com/image?url=Robin.x-&background=0xababab&format=png&w=64&h=64',
    );
    expect(secure('javascript:alert(1)')).toBeNull();
    expect(titleOf({ titles: [] })).toBeNull();
  });

  it('takes the game over an app that runs next to it', () => {
    const p = person('Robin', doing('1', 'Game 1', { IsPrimary: false }));
    (p.presenceDetails as Obj[]).unshift({
      Device: 'iOS',
      PresenceText: 'Xbox App',
      State: 'Active',
      TitleId: '7',
      IsPrimary: true,
      IsGame: false,
    });
    expect(personOf(p)).toMatchObject({ game: { id: '1', name: 'Game 1' }, device: 'Xbox' });
  });
});
