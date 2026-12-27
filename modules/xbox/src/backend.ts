import { defineModule, type Sdk, type Status } from '@colony/sdk';
import { arr, str, Xbox, XboxError } from './client.ts';
import { personOf, titleOf, type Person, type Title } from './people.ts';
import { Playtime } from './playtime.ts';

/**
 * Xbox: which friends are online and what they play, from one account that is signed in once on
 * the module's page. Friends are only asked for while a board shows the widget, and all boards
 * share one answer.
 */

export interface Player {
  name: string;
  avatar: string | null;
  away: boolean;
  device: string | null;
  /** What exactly, in the game or outside of one. */
  doing: string | null;
}

export interface Playing {
  game: string;
  art: string | null;
  count: number;
  /** Empty when the widget doesn't show who it is. */
  players: Player[];
}

export interface FriendsData {
  /** `setup`: never signed in; `expired`: Microsoft wants a new sign-in. */
  state: 'setup' | 'expired' | 'ok';
  total: number;
  games: Playing[];
  online: { count: number; players: Player[] };
  /** Offline now, latest first. */
  recent: { name: string; avatar: string | null; at: string }[];
  names: boolean;
  /** Why this may be out of date. */
  note: string | null;
}

export interface AccountData {
  clientId: string;
  /** Null when nobody is signed in. */
  gamertag: string | null;
  expired: boolean;
  /** Waiting for this code to be entered at Microsoft. */
  pending: { code: string; url: string; until: string } | null;
  problem: string | null;
}

// The decorations python-xbox asks for: Xbox doesn't document which others go together.
const PEOPLE =
  'https://peoplehub.xboxlive.com/users/me/people/friends/decoration/preferredColor,detail,multiplayerSummary,presenceDetail';
const titleUrl = (id: string) => (xuid: string) =>
  `https://titlehub.xboxlive.com/users/xuid(${xuid})/titles/titleid(${encodeURIComponent(id)})/decoration/image`;

const FRESH_MS = 45_000;
const RECENT_MS = 24 * 3_600_000;
const RECENT_MAX = 6;
/** Games looked up per answer, below Colony's limits for a module; the rest follow a minute later. */
const LOOKUPS = 8;

interface Answer {
  at: number;
  people: Person[];
}
let answer: Answer | null = null;
let asking: Promise<Answer> | null = null;
/** Raised when the account changes: an answer still on its way is then someone else's. */
let turn = 0;
/** Null: Xbox knows no such title. */
const titles = new Map<string, Title | null>();

const playtime = new Playtime();

function clear() {
  turn++;
  playtime.clear();
  answer = null;
  asking = null;
}

const EXPIRED: Status = {
  state: 'degraded',
  reason: 'Microsoft wants you to sign in again.',
};

const xbox = new Xbox({
  async connected(sdk) {
    clear();
    await sdk.status.set({ state: 'up' });
  },
  async expired(sdk) {
    await sdk.status.set(EXPIRED);
    await sdk.notify({
      title: 'Sign in to Xbox again',
      body: 'Microsoft no longer accepts the sign-in Colony has. Open Admin → Xbox account to renew it.',
      severity: 'info',
      dedupKey: 'xbox-expired',
    });
  },
});

async function ask(sdk: Sdk): Promise<Answer> {
  const r = await xbox.get(sdk, PEOPLE, '7');
  if (!Array.isArray(r.people)) throw new XboxError('Xbox sent an answer Colony can’t read.');
  const people = arr(r.people).map(personOf);
  await lookUp(sdk, people);
  return { at: Date.now(), people };
}

/** Names and art of games not seen before. Without them the friends still show. */
async function lookUp(sdk: Sdk, people: Person[]) {
  const ids = [...new Set(people.flatMap((p) => p.game?.id ?? []))];
  if (titles.size > 2000) titles.clear();
  await Promise.all(
    ids
      .filter((id) => !titles.has(id))
      .slice(0, LOOKUPS)
      .map(async (id) => {
        try {
          titles.set(id, titleOf(await xbox.get(sdk, titleUrl(id), '2')));
        } catch (err) {
          if (err instanceof XboxError && err.status === 404) titles.set(id, null);
          else
            sdk.log.debug('No game art', {
              error: err instanceof Error ? err.message : String(err),
            });
        }
      }),
  );
}

async function current(sdk: Sdk): Promise<Answer> {
  if (answer && Date.now() - answer.at < FRESH_MS) return answer;
  const mine = turn;
  const run = (asking ??= ask(sdk));
  try {
    const a = await run;
    if (mine === turn) answer = a;
    return a;
  } finally {
    if (asking === run) asking = null;
  }
}

const playerOf = ({ name, avatar, state, device, game, doing }: Person): Player => ({
  name,
  avatar,
  away: state === 'away',
  device,
  doing: game ? game.doing : doing,
});
const order = (a: Person, b: Person) =>
  Number(a.state === 'away') - Number(b.state === 'away') ||
  Number(b.favorite) - Number(a.favorite) ||
  a.name.localeCompare(b.name);

const NOTHING: FriendsData = {
  state: 'ok',
  total: 0,
  games: [],
  online: { count: 0, players: [] },
  recent: [],
  names: true,
  note: null,
};

export function friendsOf(
  people: Person[],
  known: ReadonlyMap<string, Title | null>,
  options: Record<string, unknown>,
): FriendsData {
  const names = options.names !== false;
  // Left out of the data too: visitors of a public board get this as it is.
  const shown = (list: Person[]) => (names ? [...list].sort(order).map(playerOf) : []);
  // By name: the same game has another ID on a PC than on a console.
  const games = new Map<string, { name: string; art: string | null; list: Person[] }>();
  for (const p of people) {
    if (!p.game) continue;
    const title = known.get(p.game.id);
    const name = title?.name ?? p.game.name;
    const key = name.toLowerCase();
    const g = games.get(key) ?? { name, art: null, list: [] };
    g.art ??= title?.art ?? null;
    g.list.push(p);
    games.set(key, g);
  }
  const idle = people.filter((p) => !p.game && p.state !== 'offline');
  const since = Date.now() - RECENT_MS;
  const recent = people
    .filter((p) => p.state === 'offline' && p.lastSeen && Date.parse(p.lastSeen) > since)
    .sort((a, b) => Date.parse(b.lastSeen!) - Date.parse(a.lastSeen!))
    .slice(0, RECENT_MAX);
  return {
    ...NOTHING,
    total: people.length,
    games: [...games.values()]
      .map((g) => ({ game: g.name, art: g.art, count: g.list.length, players: shown(g.list) }))
      .sort((a, b) => b.count - a.count || a.game.localeCompare(b.game)),
    online: { count: idle.length, players: options.online === false ? [] : shown(idle) },
    recent:
      names && options.recent !== false
        ? recent.map((p) => ({ name: p.name, avatar: p.avatar, at: p.lastSeen! }))
        : [],
    names,
  };
}

async function friends(sdk: Sdk, options: Record<string, unknown>): Promise<FriendsData> {
  const account = await xbox.account(sdk);
  if (!account) return { ...NOTHING, state: 'setup' };
  if (account.expired) return { ...NOTHING, state: 'expired' };
  try {
    return friendsOf((await current(sdk)).people, titles, options);
  } catch (err) {
    if (!(err instanceof XboxError)) throw err;
    if (err.reason === 'SIGN_IN') return { ...NOTHING, state: 'expired' };
    if (err.reason !== 'PAUSED' || !answer) throw err;
    const note = `${err.message} This is from ${sdk.format.time(answer.at)}.`;
    return { ...friendsOf(answer.people, titles, options), note };
  }
}

export default defineModule({
  async onEnable(sdk) {
    clear();
    titles.clear();
    xbox.stop();
    const account = await xbox.account(sdk);
    if (account) await sdk.status.set(account.expired ? EXPIRED : { state: 'up' });
    sdk.schedule.every('24h', () => xbox.keepAlive(sdk), { name: 'Keep the sign-in' });
  },
  onDisable() {
    xbox.stop();
    clear();
  },

  widgets: {
    friends: (options, ctx) => friends(ctx.sdk, options),
  },

  services: {
    'xbox-playtime': {
      /** Hours per game so far. No accounts when nobody is signed in. */
      async read(_args, { sdk }) {
        const account = await xbox.account(sdk);
        if (!account) return { accounts: [] };
        try {
          return { accounts: [{ ...(await playtime.read(sdk, xbox)), problem: null }] };
        } catch (err) {
          const problem = err instanceof Error ? err.message : String(err);
          return { accounts: [{ id: null, name: account.gamertag, games: [], problem }] };
        }
      },
    },
  },

  pages: {
    async account({ sdk }): Promise<AccountData> {
      const a = await xbox.account(sdk);
      const p = xbox.pending;
      return {
        clientId: p?.clientId ?? a?.clientId ?? '',
        gamertag: a?.gamertag ?? null,
        expired: a?.expired === true,
        pending: p && { code: p.code, url: p.url, until: p.until },
        problem: xbox.problem,
      };
    },
  },

  actions: {
    async connect(_t, params, { sdk }) {
      try {
        await xbox.begin(sdk, str(params.clientId));
        return { ok: true };
      } catch (err) {
        if (err instanceof XboxError) return { ok: false, message: err.message };
        throw err;
      }
    },
    async disconnect(_t, _p, { sdk }) {
      await xbox.forget(sdk);
      clear();
      await sdk.status.set({ state: 'unknown', reason: 'No Xbox account is connected.' });
      return { ok: true };
    },
  },

  mock: {
    widgets: {
      friends: (options) => friendsOf(samplePeople(), new Map(), options ?? {}),
    },
  },
});

/** Sample data for mock mode (module development and screenshots). */
function samplePeople(): Person[] {
  const person = (name: string, over: Partial<Person> = {}): Person => ({
    name,
    avatar: null,
    favorite: false,
    state: 'online',
    device: 'Xbox',
    game: null,
    doing: null,
    lastSeen: null,
    ...over,
  });
  const game = (name: string, doing: string | null = null) => ({
    game: { id: name, name, doing },
  });
  const ago = (minutes: number): Partial<Person> => ({
    state: 'offline',
    device: null,
    lastSeen: new Date(Date.now() - minutes * 60_000).toISOString(),
  });
  return [
    person('RobinPlays', { ...game('Harbor Lights', 'In a match, 3 to 1'), favorite: true }),
    person('SashaTheFox', game('Harbor Lights', 'In a match, 3 to 1')),
    person('KitKatana', { ...game('Harbor Lights'), device: 'PC' }),
    person('Morgan 4417', game('Deep Orchard', 'Building a greenhouse')),
    person('julesverne', { ...game('Rail & Rust'), device: 'PC' }),
    person('AlexInOrbit', { doing: 'Home' }),
    person('charlie b', { device: 'Phone', doing: 'Xbox App' }),
    person('Samwise', { state: 'away' }),
    person('QuinnTessence', ago(35)),
    person('noorlight', ago(260)),
    person('Old Friend', ago(60 * 24 * 40)),
  ];
}
