import type { Json, Sdk } from '@colony/sdk';

/**
 * What Colony reads from Steam's Web API: friends and what they play (ISteamUser, documented at
 * https://partner.steamgames.com/doc/webapi/ISteamUser), hours per game (IPlayerService), the
 * wishlist (IWishlistService) and names, art and prices (IStoreBrowseService). Valve doesn't
 * document the last two, nor what IPlayerService answers; their fields
 * are in https://github.com/SteamDatabase/Protobufs. Only GETs.
 */

const API = 'https://api.steampowered.com';
const ART = 'https://shared.akamai.steamstatic.com/store_item_assets/';

export interface Conn {
  key: string;
  profile: string;
  country: string;
}

export interface Person {
  name: string;
  avatar: string | null;
  url: string | null;
  state: 'online' | 'away' | 'offline';
  /** What they play. `appid` is null for a game that isn't from Steam. */
  game: { name: string; appid: number | null } | null;
}

export interface Friends {
  /** Null: Steam doesn't show this account's friends. */
  people: Person[] | null;
}

export interface StoreItem {
  appid: number;
  name: string;
  art: string | null;
  sale: Sale | null;
}

export interface Sale {
  /** Percent off. */
  discount: number;
  cents: number;
  price: string;
  was: string | null;
  endsAt: string | null;
}

export interface Wishlist {
  /** All games on it, also those not looked up. */
  total: number;
  /** In the wishlist's own order. */
  items: StoreItem[];
}

/** An error whose message is meant for the person looking at the widget. */
export class SteamError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** Steam sends its 64-bit numbers as strings. */
const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const https = (v: unknown) => {
  const s = str(v);
  return s?.startsWith('https://') ? s : null;
};

export function connOf(config: Record<string, Json>, secrets: Record<string, string>): Conn {
  const key = (secrets.apiKey ?? '').trim();
  const profile = str(config.profile);
  if (!key) throw new SteamError('Set a Steam Web API key.');
  if (!profile) throw new SteamError('Set your Steam profile.');
  return { key, profile, country: (str(config.country) ?? 'US').toUpperCase() };
}

// ── Requests ───────────────────────────────────────────────────────────────────────────────

async function get(
  sdk: Sdk,
  conn: Conn,
  method: string,
  params: Record<string, string>,
): Promise<Obj> {
  const query = new URLSearchParams({ key: conn.key, ...params });
  let res;
  try {
    res = await sdk.http.fetch(`${API}/${method}/?${query}`, {
      headers: { accept: 'application/json' },
      timeoutMs: 15_000,
    });
  } catch (err) {
    if ((err as { code?: string }).code === 'ERR_PERMISSION') throw err;
    const text = (err instanceof Error ? err.message : String(err)).split(conn.key).join('…');
    throw new SteamError(`Steam did not answer: ${text.slice(0, 200)}`);
  }
  if (res.status === 401 || res.status === 403)
    throw new SteamError('Steam refused the Web API key.', res.status);
  if (res.status === 429) throw new SteamError('Steam is getting too many requests.', 429);
  if (!res.ok)
    throw new SteamError(
      res.status >= 500
        ? `Steam has a problem at the moment (HTTP ${res.status}).`
        : `Steam answered HTTP ${res.status}.`,
      res.status,
    );
  try {
    return obj(JSON.parse(res.body));
  } catch {
    throw new SteamError('Steam sent an answer Colony can’t read.');
  }
}

// ── Keeping answers ────────────────────────────────────────────────────────────────────────

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

interface Kept {
  until: number;
  value: Promise<unknown>;
}
const kept = new Map<string, Kept>();

/** One question at a time per key, and its answer for `ttlMs`. A failure isn't kept. */
function keep<T>(key: string, ttlMs: number, read: () => Promise<T>): Promise<T> {
  const now = Date.now();
  for (const [k, v] of kept) if (v.until <= now) kept.delete(k);
  const had = kept.get(key);
  if (had) return had.value as Promise<T>;
  const entry: Kept = { until: Infinity, value: read() };
  kept.set(key, entry);
  entry.value.then(
    () => (entry.until = Date.now() + ttlMs),
    () => kept.get(key) === entry && kept.delete(key),
  );
  return entry.value as Promise<T>;
}

/** Forget everything (tests, and when the module stops). */
export function forget() {
  kept.clear();
  art.clear();
}

// ── Whose account ──────────────────────────────────────────────────────────────────────────

/** A Steam ID as it is, or the custom name in a profile address. */
export function parseProfile(text: string): { id: string } | { name: string } | null {
  const t = text.trim();
  const m = /steamcommunity\.com\/(id|profiles)\/([^/?#\s]+)/i.exec(t);
  const value = m ? m[2]! : t;
  if (/^7656\d{13}$/.test(value)) return { id: value };
  if (m?.[1]?.toLowerCase() === 'profiles') return null;
  return /^[\w-]{2,64}$/.test(value) ? { name: value } : null;
}

function steamId(sdk: Sdk, conn: Conn): Promise<string> {
  const who = parseProfile(conn.profile);
  if (!who)
    throw new SteamError(
      'That isn’t a Steam profile. Use the address of your profile page or your 17-digit Steam ID.',
    );
  if ('id' in who) return Promise.resolve(who.id);
  return keep(`id ${conn.key} ${who.name}`, 24 * HOUR, async () => {
    const r = obj(
      (await get(sdk, conn, 'ISteamUser/ResolveVanityURL/v1', { vanityurl: who.name })).response,
    );
    const id = str(r.steamid);
    if (!id) throw new SteamError(`Steam knows no profile called “${who.name}”.`);
    return id;
  });
}

/** The account's own name. Also tells a wrong key from a private friends list. */
export async function ownerName(sdk: Sdk, conn: Conn): Promise<string> {
  const id = await steamId(sdk, conn);
  return keep(`owner ${conn.key} ${id}`, HOUR, async () => {
    const [me] = await summaries(sdk, conn, [id]);
    if (!me) throw new SteamError('Steam knows no profile with that Steam ID.');
    return me.name;
  });
}

// ── Friends ────────────────────────────────────────────────────────────────────────────────

const PER_REQUEST = 100;
const MAX_FRIENDS = 2000;

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** personastate 0 is offline; 2 (busy) and 5 and 6 (wants to trade or play) are online too. */
const STATES: Record<number, Person['state']> = { 0: 'offline', 3: 'away', 4: 'away' };

function personOf(p: Obj): Person {
  const game = str(p.gameextrainfo);
  const id = num(p.gameid);
  return {
    name: str(p.personaname) ?? 'Someone',
    avatar: https(p.avatarmedium) ?? https(p.avatar),
    url: https(p.profileurl),
    state: STATES[num(p.personastate) ?? 0] ?? 'online',
    // Games added to Steam by hand have ids beyond those of the store.
    game: game ? { name: game, appid: id && id < 2 ** 32 ? id : null } : null,
  };
}

async function summaries(sdk: Sdk, conn: Conn, ids: string[]): Promise<Person[]> {
  const out: Person[] = [];
  for (const some of chunks(ids, PER_REQUEST)) {
    const r = await get(sdk, conn, 'ISteamUser/GetPlayerSummaries/v2', {
      steamids: some.join(','),
    });
    out.push(...arr(obj(r.response).players).map(personOf));
  }
  return out;
}

/** Null when Steam doesn't show them. */
function friendIds(sdk: Sdk, conn: Conn, id: string): Promise<string[] | null> {
  return keep(`friends ${conn.key} ${id}`, 15 * MINUTE, async () => {
    try {
      const r = await get(sdk, conn, 'ISteamUser/GetFriendList/v1', {
        steamid: id,
        relationship: 'friend',
      });
      if (!r.friendslist) return null;
      return arr(obj(r.friendslist).friends)
        .map((f) => str(f.steamid))
        .filter((x) => x !== null)
        .slice(0, MAX_FRIENDS);
    } catch (err) {
      // 401 is a private list, or a wrong key: then asking who the owner is fails as well.
      if (!(err instanceof SteamError) || err.status !== 401) throw err;
      await ownerName(sdk, conn);
      return null;
    }
  });
}

export async function readFriends(sdk: Sdk, conn: Conn): Promise<Friends> {
  const id = await steamId(sdk, conn);
  return keep(`playing ${conn.key} ${id}`, 45_000, async () => {
    const ids = await friendIds(sdk, conn, id);
    return { people: ids && (await summaries(sdk, conn, ids)) };
  });
}

// ── Store ──────────────────────────────────────────────────────────────────────────────────

/** Ids per request: they go in the address, which has a length limit. */
const PER_LOOKUP = 100;
/** Ten lookups, below Colony's burst of 20 requests. */
export const MAX_WISHES = 1000;

export function storeItemOf(v: Obj): StoreItem | null {
  const appid = num(v.appid) ?? num(v.id);
  const name = str(v.name);
  // Not sold in this country, or taken off the store.
  if (!appid || !name || v.visible === false || (v.success !== undefined && v.success !== 1))
    return null;
  const a = obj(v.assets);
  const format = str(a.asset_url_format);
  const file = str(a.header);
  const option = obj(v.best_purchase_option);
  const discount = num(option.discount_pct) ?? 0;
  const cents = num(option.final_price_in_cents);
  const price = str(option.formatted_final_price);
  // Several can run at once; the price holds until the first of them ends.
  const ends = arr(option.active_discounts)
    .map((d) => num(d.discount_end_date))
    .filter((n): n is number => !!n);
  return {
    appid,
    name,
    art: format && file ? ART + format.replace('${FILENAME}', () => file) : null,
    sale:
      discount > 0 && cents !== null && (price || cents === 0)
        ? {
            discount,
            cents,
            price: cents === 0 ? 'Free' : price!,
            was: str(option.formatted_original_price),
            endsAt: ends.length ? new Date(Math.min(...ends) * 1000).toISOString() : null,
          }
        : null,
  };
}

async function lookUp(sdk: Sdk, conn: Conn, appids: number[]): Promise<StoreItem[]> {
  const out: StoreItem[] = [];
  for (const some of chunks(appids, PER_LOOKUP)) {
    const r = await get(sdk, conn, 'IStoreBrowseService/GetItems/v1', {
      input_json: JSON.stringify({
        ids: some.map((appid) => ({ appid })),
        context: { language: 'english', country_code: conn.country, steam_realm: 1 },
        data_request: { include_assets: true },
      }),
    });
    out.push(...arr(obj(r.response).store_items).flatMap((i) => storeItemOf(i) ?? []));
  }
  return out;
}

/** Pictures of games friends play. They hardly change; null when a game has none. */
const art = new Map<number, string | null>();

/** Without them when Steam doesn't give any: the games' names are what matters. */
export async function artOf(sdk: Sdk, conn: Conn, appids: number[]) {
  const missing = [...new Set(appids)].filter((id) => !art.has(id));
  if (missing.length) {
    try {
      const found = new Map(
        // Widgets that refresh together share the question.
        (await keep(`art ${conn.key} ${missing}`, 0, () => lookUp(sdk, conn, missing))).map((i) => [
          i.appid,
          i.art,
        ]),
      );
      if (art.size > 2000) art.clear();
      for (const id of missing) art.set(id, found.get(id) ?? null);
    } catch (err) {
      sdk.log.debug('No game art', { error: err instanceof Error ? err.message : String(err) });
    }
  }
  return art as ReadonlyMap<number, string | null>;
}

export async function readWishlist(sdk: Sdk, conn: Conn): Promise<Wishlist> {
  const id = await steamId(sdk, conn);
  return keep(`wishlist ${conn.key} ${id} ${conn.country}`, 30 * MINUTE, async () => {
    const r = await get(sdk, conn, 'IWishlistService/GetWishlist/v1', { steamid: id });
    const wishes = arr(obj(r.response).items)
      // Priority 0 means never given a place: Steam puts those last, newest first.
      .map((w) => ({
        appid: num(w.appid),
        rank: num(w.priority) || Infinity,
        added: num(w.date_added) ?? 0,
      }))
      .filter((w): w is typeof w & { appid: number } => !!w.appid)
      .sort((a, b) => (a.rank === b.rank ? b.added - a.added : a.rank - b.rank));
    const wanted = wishes.slice(0, MAX_WISHES).map((w) => w.appid);
    const found = new Map((await lookUp(sdk, conn, wanted)).map((i) => [i.appid, i]));
    return { total: wishes.length, items: wanted.flatMap((a) => found.get(a) ?? []) };
  });
}

// ── Playtime ───────────────────────────────────────────────────────────────────────────────

/** A game with its hours so far, as the `steam-playtime` service gives it. */
export interface Played {
  id: string;
  name: string;
  /** Only looked up for games played lately. */
  art: string | null;
  /** All minutes Steam ever counted. */
  minutes: number;
  /** Unix ms. */
  lastPlayed: number | null;
}

/** How long ago a game may have been played to get its picture. */
const LATELY_MS = 100 * 24 * HOUR;

export async function readPlaytime(
  sdk: Sdk,
  conn: Conn,
): Promise<{ id: string; name: string; games: Played[] }> {
  const id = await steamId(sdk, conn);
  const name = await ownerName(sdk, conn);
  const owned = obj(
    (
      await get(sdk, conn, 'IPlayerService/GetOwnedGames/v1', {
        steamid: id,
        include_appinfo: 'true',
        include_played_free_games: 'true',
      })
    ).response,
  );
  // An empty answer: the profile hides its games. An account without games has a count of 0.
  if (owned.game_count === undefined && !Array.isArray(owned.games))
    throw new SteamError(
      'Steam doesn’t show this account’s hours. On your Steam profile, under Edit Profile › Privacy Settings, set Game details to Public and turn off “Always keep my total playtime private”.',
    );
  // Games borrowed from the family aren't owned, but are among the recent ones.
  const recent = obj(
    (await get(sdk, conn, 'IPlayerService/GetRecentlyPlayedGames/v1', { steamid: id, count: '0' }))
      .response,
  );
  const games = new Map<number, Played>();
  for (const g of [...arr(owned.games), ...arr(recent.games)]) {
    const appid = num(g.appid);
    const minutes = num(g.playtime_forever);
    if (!appid || !minutes || minutes < 0) continue;
    const had = games.get(appid);
    games.set(appid, {
      id: String(appid),
      name: had?.name ?? str(g.name) ?? `Game ${appid}`,
      art: null,
      minutes: Math.max(minutes, had?.minutes ?? 0),
      lastPlayed: had?.lastPlayed ?? ((num(g.rtime_last_played) ?? 0) * 1000 || null),
    });
  }
  const since = Date.now() - LATELY_MS;
  const lately = new Set([
    ...arr(recent.games).flatMap((g) => num(g.appid) ?? []),
    ...[...games].filter(([, g]) => (g.lastPlayed ?? 0) > since).map(([appid]) => appid),
  ]);
  const pictures = await artOf(sdk, conn, [...lately]);
  for (const appid of lately) {
    const g = games.get(appid);
    if (g) g.art = pictures.get(appid) ?? null;
  }
  return { id, name, games: [...games.values()] };
}
