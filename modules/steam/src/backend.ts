import { defineModule, type Status, type WidgetContext } from '@colony/sdk';
import {
  artOf,
  connOf,
  forget,
  MAX_WISHES,
  ownerName,
  readFriends,
  readPlaytime,
  readWishlist,
  SteamError,
  type Person,
  type StoreItem,
  type Wishlist,
} from './steam.ts';

/**
 * Steam: what friends are playing, and which wishlist games are on sale. Steam is only asked
 * while a board shows a widget, apart from the core's own check of the integration.
 */

export type Player = Pick<Person, 'name' | 'avatar' | 'url'> & { away: boolean };

export interface Playing {
  game: string;
  /** Its store page; null when it isn't from Steam. */
  url: string | null;
  art: string | null;
  count: number;
  /** Empty when the widget doesn't show who it is. */
  players: Player[];
}

export interface FriendsData {
  /** Null when Steam doesn't show this account's friends. */
  total: number | null;
  games: Playing[];
  online: { count: number; players: Player[] };
  names: boolean;
}

export type Offer = Pick<StoreItem, 'name' | 'art'> &
  NonNullable<StoreItem['sale']> & { url: string };

export interface WishlistData {
  total: number;
  /** On sale at all, also below the smallest discount. */
  onSale: number;
  offers: Offer[];
  minDiscount: number;
  /** How many games were looked at, when that isn't all of them. */
  first: number | null;
}

const PRIVACY = 'On your Steam profile: Edit Profile › Privacy Settings.';
const store = (appid: number) => `https://store.steampowered.com/app/${appid}`;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function friendsOf(
  people: Person[] | null,
  art: ReadonlyMap<number, string | null>,
  options: Record<string, unknown>,
): FriendsData {
  const names = options.names !== false;
  const playerOf = ({ name, avatar, url, state }: Person): Player => ({
    name,
    avatar,
    url,
    away: state === 'away',
  });
  // Left out of the data too: visitors of a public board get this as it is.
  const shown = (list: Person[]) =>
    names
      ? list
          .map(playerOf)
          .sort((a, b) => Number(a.away) - Number(b.away) || a.name.localeCompare(b.name))
      : [];
  const games = new Map<string, Person[]>();
  for (const p of people ?? []) {
    if (!p.game) continue;
    const key = String(p.game.appid ?? p.game.name);
    games.set(key, [...(games.get(key) ?? []), p]);
  }
  const idle = (people ?? []).filter((p) => !p.game && p.state !== 'offline');
  return {
    total: people?.length ?? null,
    games: [...games.values()]
      .map((list): Playing => {
        const { name, appid } = list[0]!.game!;
        return {
          game: name,
          url: appid ? store(appid) : null,
          art: (appid && art.get(appid)) || null,
          count: list.length,
          players: shown(list),
        };
      })
      .sort((a, b) => b.count - a.count || a.game.localeCompare(b.game)),
    online: { count: idle.length, players: options.online === false ? [] : shown(idle) },
    names,
  };
}

const end = (o: Offer) => (o.endsAt ? Date.parse(o.endsAt) : Infinity);
/** Two sales without an end date: Infinity - Infinity isn't a number. */
const compare = (a: number, b: number) => (a === b ? 0 : a - b);
const ORDER: Record<string, (a: Offer, b: Offer) => number> = {
  discount: (a, b) => b.discount - a.discount || a.cents - b.cents,
  price: (a, b) => a.cents - b.cents || b.discount - a.discount,
  ending: (a, b) => compare(end(a), end(b)) || b.discount - a.discount,
  rank: () => 0,
};

function wishlistOf(list: Wishlist, options: Record<string, unknown>): WishlistData {
  const minDiscount = typeof options.minDiscount === 'number' ? options.minDiscount : 0;
  const now = Date.now();
  const offers = list.items.flatMap((i): Offer[] =>
    // Prices are kept for a while: one that ended since isn't on sale anymore.
    i.sale && !(i.sale.endsAt && Date.parse(i.sale.endsAt) <= now)
      ? [{ name: i.name, art: i.art, url: store(i.appid), ...i.sale }]
      : [],
  );
  return {
    total: list.total,
    onSale: offers.length,
    offers: offers
      .filter((o) => o.discount >= minDiscount)
      .sort(ORDER[String(options.sort ?? 'discount')] ?? ORDER.discount),
    minDiscount,
    first: list.total > MAX_WISHES ? MAX_WISHES : null,
  };
}

function boundTo(ctx: WidgetContext) {
  const i = ctx.integration;
  if (!i) throw new SteamError('Choose a Steam integration for this widget.');
  return connOf(i.config, i.secrets);
}

export default defineModule({
  onEnable: () => forget(),
  onDisable: () => forget(),

  integrations: {
    account: {
      async test(config, secrets, { sdk }): Promise<Status> {
        try {
          const conn = connOf(config, secrets);
          const name = await ownerName(sdk, conn);
          const { people } = await readFriends(sdk, conn);
          const { total } = await readWishlist(sdk, conn);
          const reads = [
            people && plural(people.length, 'friend'),
            total && `${plural(total, 'game')} on the wishlist`,
          ].filter(Boolean);
          const hidden = [
            people ? null : 'The friends list is private.',
            total ? null : 'The wishlist is empty or private.',
          ].filter(Boolean);
          return {
            state: 'up',
            reason: [
              reads.length ? `${name}: ${reads.join(', ')}.` : `Found ${name}.`,
              ...hidden,
              hidden.length ? PRIVACY : null,
            ]
              .filter(Boolean)
              .join(' '),
          };
        } catch (err) {
          return { state: 'down', reason: err instanceof Error ? err.message : String(err) };
        }
      },
    },
  },

  widgets: {
    async friends(options, ctx) {
      const conn = boundTo(ctx);
      const { people } = await readFriends(ctx.sdk, conn);
      const playing = (people ?? []).flatMap((p) => p.game?.appid ?? []);
      return friendsOf(people, await artOf(ctx.sdk, conn, playing), options);
    },
    wishlist: async (options, ctx) =>
      wishlistOf(await readWishlist(ctx.sdk, boundTo(ctx)), options),
  },

  services: {
    'steam-playtime': {
      /** Hours per game so far, of every account. One that can't be read says why. */
      read: async (_args, { sdk, integrations }) => ({
        accounts: await Promise.all(
          integrations.map(async (i) => {
            try {
              const got = await readPlaytime(sdk, connOf(i.config, i.secrets));
              return { ...got, problem: null };
            } catch (err) {
              const problem = err instanceof Error ? err.message : String(err);
              return { id: null, name: i.name, games: [], problem };
            }
          }),
        ),
      }),
    },
  },

  mock: {
    widgets: {
      friends: (options) => friendsOf(samplePeople(), new Map(), options ?? {}),
      wishlist: (options) => wishlistOf(sampleWishlist(), options ?? {}),
    },
  },
});

/** Sample data for mock mode (module development and screenshots). */
function samplePeople(): Person[] {
  const person = (
    name: string,
    state: Person['state'],
    game: string | null = null,
    appid: number | null = null,
  ): Person => ({
    name,
    state,
    avatar: null,
    url: null,
    game: game ? { name: game, appid } : null,
  });
  return [
    person('Robin', 'online', 'Harbor Lights', 1000001),
    person('Sasha', 'online', 'Harbor Lights', 1000001),
    person('Kit', 'away', 'Harbor Lights', 1000001),
    person('Morgan', 'online', 'Deep Orchard', 1000002),
    person('Jules', 'online', 'Rail & Rust', 1000003),
    person('Alex', 'online'),
    person('Charlie', 'online'),
    person('Sam', 'away'),
    person('Quinn', 'offline'),
    person('Noor', 'offline'),
  ];
}

function sampleWishlist(): Wishlist {
  const item = (
    appid: number,
    name: string,
    discount = 0,
    was = 0,
    days: number | null = null,
  ): StoreItem => {
    const cents = Math.round(was * (1 - discount / 100));
    return {
      appid,
      name,
      art: null,
      sale: discount
        ? {
            discount,
            cents,
            price: `$${(cents / 100).toFixed(2)}`,
            was: `$${(was / 100).toFixed(2)}`,
            endsAt: days === null ? null : new Date(Date.now() + days * 86_400_000).toISOString(),
          }
        : null,
    };
  };
  const items = [
    item(1000010, 'Lanterns of the Lower City', 40, 3999, 12),
    item(1000011, 'Tidebreaker', 75, 1999, 0.4),
    item(1000012, 'Orbital Garden', 20, 2499, 12),
    item(1000013, 'The Long Way Down'),
    item(1000014, 'Moss & Marrow', 60, 2999, 5),
    item(1000015, 'Signal Station 9', 33, 1499, 12),
    item(1000016, 'Winterhold Tactics'),
    item(1000017, 'Paper Kingdoms', 90, 999, 2),
  ];
  return { total: items.length, items };
}
