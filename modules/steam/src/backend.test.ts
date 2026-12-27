import { readFileSync } from 'node:fs';
import type { Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import module, { type FriendsData, type WishlistData } from './backend.ts';
import { parseProfile, storeItemOf } from './steam.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const KEY = '0123456789ABCDEF0123456789ABCDEF';
const ME = '76561190000000001';
const NOW = Date.parse('2026-12-23T12:00:00Z');
const unix = (days: number) => NOW / 1000 + days * 86_400;

const integration = (over: Partial<WidgetIntegration> = {}): WidgetIntegration => ({
  id: 1,
  type: 'steam.account',
  name: 'Steam',
  config: { profile: ME, country: 'us' },
  secrets: { apiKey: KEY },
  ...over,
});

type Obj = Record<string, unknown>;
const player = (n: number, name: string, over: Obj = {}): Obj => ({
  steamid: String(76561190000000000n + BigInt(n)),
  personaname: name,
  profileurl: `https://steamcommunity.com/id/${name}/`,
  avatarmedium: `https://avatars.steamstatic.com/${name}_medium.jpg`,
  personastate: 1,
  ...over,
});
const storeItem = (appid: number, name: string, option: Obj | null = null): Obj => ({
  item_type: 0,
  id: appid,
  success: 1,
  visible: true,
  name,
  appid,
  assets: { asset_url_format: `steam/apps/${appid}/\${FILENAME}?t=1`, header: 'header.jpg' },
  ...(option ? { best_purchase_option: option } : {}),
});
/** As Steam sends it: 64-bit numbers are strings. */
const sale = (discount: number, cents: number, was: number, endsInDays: number | null): Obj => ({
  final_price_in_cents: String(cents),
  original_price_in_cents: String(was),
  formatted_final_price: `$${(cents / 100).toFixed(2)}`,
  formatted_original_price: `$${(was / 100).toFixed(2)}`,
  discount_pct: discount,
  active_discounts: endsInDays === null ? [] : [{ discount_end_date: unix(endsInDays) }],
});

/** A stand-in for Steam. */
function steam() {
  return {
    status: 200,
    privateFriends: false,
    noArt: false,
    hidden: false,
    owned: [] as Obj[],
    recent: [] as Obj[],
    players: [player(1, 'Me'), player(2, 'Robin'), player(3, 'Sasha')] as Obj[],
    wishes: [] as Obj[],
    store: [] as Obj[],
    calls: [] as URL[],
    answer(req: FakeHttpRequest) {
      const url = new URL(req.url);
      this.calls.push(url);
      const q = url.searchParams;
      const ok = (body: unknown) => ({ status: 200, body: JSON.stringify(body) });
      if (this.status !== 200) return { status: this.status, body: '<html>' };
      if (q.get('key') !== KEY) return { status: 401, body: '<html>Unauthorized</html>' };
      switch (url.pathname) {
        case '/ISteamUser/ResolveVanityURL/v1/':
          return ok({
            response:
              q.get('vanityurl') === 'me'
                ? { success: 1, steamid: ME }
                : { success: 42, message: 'No match' },
          });
        case '/ISteamUser/GetPlayerSummaries/v2/': {
          const ids = q.get('steamids')!.split(',');
          expect(ids.length).toBeLessThanOrEqual(100);
          return ok({
            response: { players: this.players.filter((p) => ids.includes(p.steamid as string)) },
          });
        }
        case '/ISteamUser/GetFriendList/v1/':
          return this.privateFriends
            ? { status: 401, body: '{}' }
            : ok({ friendslist: { friends: this.players.slice(1) } });
        case '/IPlayerService/GetOwnedGames/v1/':
          return ok({ response: this.hidden ? {} : { game_count: 3, games: this.owned } });
        case '/IPlayerService/GetRecentlyPlayedGames/v1/':
          return ok({ response: { total_count: this.recent.length, games: this.recent } });
        case '/IWishlistService/GetWishlist/v1/':
          return ok({ response: this.wishes.length ? { items: this.wishes } : {} });
        case '/IStoreBrowseService/GetItems/v1/': {
          if (this.noArt) return { status: 500, body: '' };
          const input = JSON.parse(q.get('input_json')!) as { ids: { appid: number }[] };
          const ids = input.ids.map((i) => i.appid);
          return ok({
            response: { store_items: this.store.filter((s) => ids.includes(s.id as number)) },
          });
        }
      }
      return { status: 404, body: '' };
    },
  };
}

let fake: ReturnType<typeof steam>;
const start = async () => {
  const core = createFakeCore(module, { manifest, http: (req) => fake.answer(req) });
  await core.start();
  return core;
};
type Core = Awaited<ReturnType<typeof start>>;
const friends = async (core: Core, options = {}, i = integration()) =>
  (await core.widget('friends', options, i)) as FriendsData;
const wishlist = async (core: Core, options = {}, i = integration()) =>
  (await core.widget('wishlist', options, i)) as WishlistData;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  fake = steam();
});
afterEach(() => vi.useRealTimers());

describe('profile', () => {
  it('reads an ID, an address or a custom name', () => {
    expect(parseProfile(` ${ME} `)).toEqual({ id: ME });
    expect(parseProfile(`https://steamcommunity.com/profiles/${ME}/`)).toEqual({ id: ME });
    expect(parseProfile('https://steamcommunity.com/id/some-name/friends')).toEqual({
      name: 'some-name',
    });
    expect(parseProfile('some-name')).toEqual({ name: 'some-name' });
    expect(parseProfile('https://steamcommunity.com/profiles/123')).toBeNull();
    expect(parseProfile('https://example.com/me')).toBeNull();
  });
});

describe('friends', () => {
  it('groups friends by game and lists who else is online', async () => {
    const game = { gameid: '440', gameextrainfo: 'Team Game' };
    fake.players = [
      player(1, 'Me'),
      player(2, 'Robin', game),
      player(3, 'Kit', { ...game, personastate: 3 }),
      player(4, 'Sasha', { gameid: '570', gameextrainfo: 'Other Game' }),
      // Added to Steam by hand.
      player(5, 'Jules', { gameid: '12345678901234567890', gameextrainfo: 'My Emulator' }),
      player(6, 'Alex'),
      player(7, 'Quinn', { personastate: 0 }),
    ];
    fake.store = [storeItem(440, 'Team Game')];
    const d = await friends(await start());
    expect(d.total).toBe(6);
    expect(d.games.map((g) => [g.game, g.count, g.url])).toEqual([
      ['Team Game', 2, 'https://store.steampowered.com/app/440'],
      ['My Emulator', 1, null],
      ['Other Game', 1, 'https://store.steampowered.com/app/570'],
    ]);
    expect(d.games[0]!.art).toBe(
      'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/440/header.jpg?t=1',
    );
    expect(d.games[0]!.players.map((p) => [p.name, p.away])).toEqual([
      ['Robin', false],
      ['Kit', true],
    ]);
    expect(d.online).toMatchObject({ count: 1, players: [{ name: 'Alex' }] });
  });

  it('leaves out names and addresses when asked', async () => {
    fake.players.push(player(4, 'Kit', { gameid: '440', gameextrainfo: 'Team Game' }));
    const d = await friends(await start(), { names: false });
    expect(d.games).toMatchObject([{ game: 'Team Game', count: 1, players: [] }]);
    expect(d.online).toEqual({ count: 2, players: [] });
    expect(JSON.stringify(d)).not.toMatch(/Kit|Robin|avatars/);
  });

  it('asks for at most 100 friends at a time, and shares answers', async () => {
    fake.players = Array.from({ length: 251 }, (_, n) => player(n + 1, `P${n}`));
    const core = await start();
    const [d] = await Promise.all([friends(core), friends(core, { names: false })]);
    expect(d.total).toBe(250);
    expect(fake.calls).toHaveLength(1 + 3);
    vi.setSystemTime(NOW + 60_000);
    await friends(core);
    // Who is a friend is remembered for longer than what they play.
    expect(fake.calls).toHaveLength(4 + 3);
  });

  it('tells a private friends list from a wrong key', async () => {
    fake.privateFriends = true;
    const core = await start();
    expect(await friends(core)).toMatchObject({ total: null, games: [] });
    await expect(
      friends(core, {}, integration({ secrets: { apiKey: 'F'.repeat(32) } })),
    ).rejects.toThrow('Steam refused the Web API key.');
  });

  it('works without game art', async () => {
    fake.noArt = true;
    fake.players.push(player(4, 'Kit', { gameid: '440', gameextrainfo: 'Team Game' }));
    expect((await friends(await start())).games).toMatchObject([{ game: 'Team Game', art: null }]);
  });

  it('never shows the key in an error', async () => {
    const core = createFakeCore(module, {
      manifest,
      http: (req) => {
        throw new Error(`cannot connect to ${req.url}`);
      },
    });
    await core.start();
    const err = await core.widget('friends', {}, integration()).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/^Steam did not answer/);
    expect((err as Error).message).not.toContain(KEY);
  });
});

describe('wishlist', () => {
  beforeEach(() => {
    fake.wishes = [
      { appid: 4, priority: 0, date_added: 5 },
      { appid: 1, priority: 2, date_added: 1 },
      { appid: 2, priority: 1, date_added: 2 },
      { appid: 3, priority: 3, date_added: 3 },
      { appid: 5, priority: 4, date_added: 4 },
    ];
    fake.store = [
      storeItem(1, 'Big Discount', sale(80, 400, 2000, 9)),
      storeItem(2, 'Full Price', sale(0, 2000, 2000, null)),
      storeItem(3, 'Cheap', sale(50, 200, 400, 3)),
      storeItem(4, 'Small Discount', sale(10, 1800, 2000, null)),
      { ...storeItem(5, 'Gone', sale(90, 100, 1000, 3)), visible: false },
    ];
  });

  it('shows what is on sale, biggest discount first', async () => {
    const d = await wishlist(await start());
    expect(d).toMatchObject({ total: 5, onSale: 3, first: null });
    expect(d.offers[0]).toEqual({
      name: 'Big Discount',
      art: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1/header.jpg?t=1',
      url: 'https://store.steampowered.com/app/1',
      discount: 80,
      cents: 400,
      price: '$4.00',
      was: '$20.00',
      endsAt: new Date(NOW + 9 * 86_400_000).toISOString(),
    });
    const input = fake.calls.at(-1)!.searchParams.get('input_json')!;
    expect(JSON.parse(input)).toMatchObject({ context: { country_code: 'US' } });
  });

  it('sorts and filters', async () => {
    const core = await start();
    const names = async (options: Obj) => (await wishlist(core, options)).offers.map((o) => o.name);
    expect(await names({ sort: 'price' })).toEqual(['Cheap', 'Big Discount', 'Small Discount']);
    expect(await names({ sort: 'ending' })).toEqual(['Cheap', 'Big Discount', 'Small Discount']);
    expect(await names({ sort: 'rank' })).toEqual(['Big Discount', 'Cheap', 'Small Discount']);
    expect(await names({ minDiscount: 50 })).toEqual(['Big Discount', 'Cheap']);
    expect((await wishlist(core, { minDiscount: 95 })).onSale).toBe(3);
  });

  it('drops a sale that ended while its price was kept', async () => {
    fake.store[2] = storeItem(3, 'Cheap', sale(50, 200, 400, 0.01));
    const core = await start();
    expect((await wishlist(core)).onSale).toBe(3);
    vi.setSystemTime(NOW + 20 * 60_000);
    expect((await wishlist(core)).onSale).toBe(2);
  });

  it('looks up a long wishlist in parts and stops at 1,000', async () => {
    fake.wishes = Array.from({ length: 1200 }, (_, n) => ({ appid: n + 1, priority: n + 1 }));
    const d = await wishlist(await start());
    expect(d).toMatchObject({ total: 1200, first: 1000 });
    expect(fake.calls).toHaveLength(11);
  });

  it('says nothing is there for an empty or private one', async () => {
    fake.wishes = [];
    expect(await wishlist(await start())).toMatchObject({ total: 0, offers: [] });
  });
});

describe('store items', () => {
  it('shows a game that is free for now', () => {
    const free = { ...sale(100, 0, 999, 1), formatted_final_price: undefined };
    expect(storeItemOf(storeItem(1, 'Gift', free))?.sale).toMatchObject({
      price: 'Free',
      discount: 100,
    });
  });
  it('skips what the store does not sell here', () => {
    expect(storeItemOf({ id: 1, success: 2 })).toBeNull();
  });
});

describe('integration', () => {
  const test = async (config: Obj, key = KEY) =>
    (await start()).integrationTest('account', config as Parameters<Core['integrationTest']>[1], {
      apiKey: key,
    });

  it('says what it can read', async () => {
    fake.wishes = [{ appid: 1, priority: 1 }];
    expect(await test({ profile: 'https://steamcommunity.com/id/me/' })).toEqual({
      state: 'up',
      reason: 'Me: 2 friends, 1 game on the wishlist.',
    });
  });
  it('says what is private', async () => {
    fake.privateFriends = true;
    expect(await test({ profile: ME })).toEqual({
      state: 'up',
      reason:
        'Found Me. The friends list is private. The wishlist is empty or private. On your Steam profile: Edit Profile › Privacy Settings.',
    });
  });
  it('explains what is wrong', async () => {
    expect(await test({ profile: ME }, 'F'.repeat(32))).toMatchObject({
      state: 'down',
      reason: 'Steam refused the Web API key.',
    });
    expect(await test({ profile: 'nobody' })).toMatchObject({
      state: 'down',
      reason: 'Steam knows no profile called “nobody”.',
    });
    expect(await test({ profile: 'https://example.com/x' })).toMatchObject({ state: 'down' });
    fake.status = 503;
    expect(await test({ profile: ME })).toMatchObject({
      state: 'down',
      reason: 'Steam has a problem at the moment (HTTP 503).',
    });
  });
});

describe('hours', () => {
  const read = async (...integrations: WidgetIntegration[]) =>
    ((await (await start()).service('steam-playtime', 'read', null, integrations)) as Obj)
      .accounts as Obj[];

  it('gives the hours of owned and borrowed games', async () => {
    fake.owned = [
      { appid: 1, name: 'Mine', playtime_forever: 90, rtime_last_played: unix(-1) },
      { appid: 2, name: 'Long ago', playtime_forever: 500, rtime_last_played: unix(-900) },
      { appid: 3, name: 'Never', playtime_forever: 0, rtime_last_played: 0 },
    ];
    fake.recent = [
      { appid: 1, name: 'Mine', playtime_forever: 95, playtime_2weeks: 95 },
      { appid: 4, name: 'Borrowed', playtime_forever: 30, playtime_2weeks: 30 },
    ];
    fake.store = [storeItem(1, 'Mine'), storeItem(4, 'Borrowed')];
    const art = expect.stringContaining('header.jpg');
    expect(await read(integration())).toEqual([
      {
        id: ME,
        name: 'Me',
        problem: null,
        games: [
          { id: '1', name: 'Mine', art, minutes: 95, lastPlayed: unix(-1) * 1000 },
          { id: '2', name: 'Long ago', art: null, minutes: 500, lastPlayed: unix(-900) * 1000 },
          { id: '4', name: 'Borrowed', art, minutes: 30, lastPlayed: null },
        ],
      },
    ]);
  });

  it('says why an account has none, and still reads the others', async () => {
    const wrong = integration({ id: 2, name: 'Other', secrets: { apiKey: 'F'.repeat(32) } });
    const [a, b] = await read(integration(), wrong);
    expect(a).toMatchObject({ id: ME, games: [], problem: null });
    expect(b).toMatchObject({ id: null, name: 'Other', problem: 'Steam refused the Web API key.' });
    fake.hidden = true;
    expect((await read(integration()))[0]!.problem).toMatch('Game details');
    expect(await read()).toEqual([]);
  });
});

it('has sample data for mock mode', async () => {
  const core = createFakeCore(module, { manifest, mock: true });
  await core.start();
  expect(((await core.widget('friends')) as FriendsData).games).toHaveLength(3);
  expect(((await core.widget('wishlist')) as WishlistData).offers[0]!.name).toBe('Paper Kingdoms');
});
