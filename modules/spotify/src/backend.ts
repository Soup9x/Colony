import { defineModule, type Json, type Sdk, type WidgetContext } from '@colony/sdk';
import { SIGN_IN_MS, Spotify, SpotifyError } from './client.ts';
import {
  deviceOf,
  deviceRows,
  itemOf,
  obj,
  playlistRows,
  queueRows,
  recentRows,
  str,
  type DeviceRow,
  type Item,
  type Row,
} from './views.ts';

/**
 * Player for Spotify: one account, signed in once on the module's page. Colony only asks
 * Spotify while a board with the widget is open, and every widget shares one answer: Spotify
 * counts requests per developer account and doesn't say how many it allows.
 */

export interface NowData {
  /** `setup`: never signed in; `expired`: Spotify wants a new sign-in. */
  state: 'setup' | 'expired' | 'ok';
  playing: boolean;
  item: Item | null;
  /** Where it is now, as of this answer. */
  progressMs: number;
  device: Pick<DeviceRow, 'name' | 'type'> | null;
  shuffle: boolean;
  /** What Spotify allows at the moment (an ad can't be skipped, say). */
  can: { next: boolean; previous: boolean; shuffle: boolean };
  /** With nothing playing: the last track, to pick up again. */
  last: (Row & { link: string | null }) | null;
  /** Why this may be out of date. */
  note: string | null;
}

export type MenuView = 'queue' | 'recent' | 'playlists' | 'devices';
export interface MenuData {
  rows?: Row[];
  devices?: DeviceRow[];
}

export interface AccountData {
  clientId: string;
  /** Null when nobody is signed in. */
  name: string | null;
  expired: boolean;
  connectedAt: string | null;
  /** When Spotify ends this sign-in. */
  until: string | null;
}

export const TIMING = {
  /** How long an answer about what's playing is used: while playing, and while it's quiet. */
  playingMs: 9_000,
  quietMs: 29_000,
  /** Spotify needs a moment before it reports what a command did. */
  settleMs: 700,
  remindMs: 7 * 86_400_000,
};

const MENU: Record<MenuView, { path: string; ttlMs: number; read(a: unknown): MenuData }> = {
  queue: { path: '/me/player/queue', ttlMs: 10_000, read: (a) => ({ rows: queueRows(a) }) },
  recent: {
    path: '/me/player/recently-played?limit=50',
    ttlMs: 60_000,
    read: (a) => ({ rows: recentRows(a) }),
  },
  playlists: {
    path: '/me/playlists?limit=50',
    ttlMs: 5 * 60_000,
    read: (a) => ({ rows: playlistRows(a) }),
  },
  devices: {
    path: '/me/player/devices',
    ttlMs: 5_000,
    read: (a) => ({ devices: deviceRows(a) }),
  },
};

const NOTHING: NowData = {
  state: 'ok',
  playing: false,
  item: null,
  progressMs: 0,
  device: null,
  shuffle: false,
  can: { next: false, previous: false, shuffle: false },
  last: null,
  note: null,
};

let spotify = new Spotify(expired);
let now: { at: number; data: NowData } | null = null;
let asking: Promise<NowData> | null = null;
/** Raised by each command: an answer asked for before it says nothing about what came after. */
let turn = 0;
const menu = new Map<MenuView, { at: number; data: MenuData }>();

function reset() {
  spotify = new Spotify(expired);
  clear();
}
function clear() {
  turn++;
  now = null;
  asking = null;
  menu.clear();
}

async function menuData(sdk: Sdk, view: MenuView): Promise<MenuData> {
  const v = MENU[view];
  const had = menu.get(view);
  if (had && Date.now() - had.at < v.ttlMs) return had.data;
  const mine = turn;
  const data = v.read(await spotify.call(sdk, 'GET', v.path));
  if (mine === turn) menu.set(view, { at: Date.now(), data });
  return data;
}

/** What's playing, straight from Spotify. */
async function askNow(sdk: Sdk): Promise<NowData> {
  const p = await spotify.call(sdk, 'GET', '/me/player?additional_types=track,episode');
  const item = itemOf(p?.item);
  const playing = p?.is_playing === true;
  const device = deviceOf(p?.device);
  const base = { ...NOTHING, device: device && { name: device.name, type: device.type } };
  if (!item) {
    // An ad has no item; otherwise nothing has played for a while.
    if (playing) return { ...base, playing: true };
    const recent = await menuData(sdk, 'recent').catch((): MenuData => ({}));
    const last = recent.rows?.find((r) => r.uri);
    return { ...base, last: last ? { ...last, link: linkOf(last.uri) } : null };
  }
  const not = obj(obj(p!.actions).disallows);
  return {
    ...base,
    playing,
    item,
    progressMs: typeof p!.progress_ms === 'number' ? p!.progress_ms : 0,
    shuffle: p!.shuffle_state === true,
    can: {
      next: not.skipping_next !== true,
      previous: not.skipping_prev !== true,
      shuffle: not.toggling_shuffle !== true,
    },
  };
}

/** `spotify:track:abc` → its page on Spotify. */
function linkOf(uri: string): string | null {
  const [, kind, id] = uri.split(':');
  return kind && id ? `https://open.spotify.com/${kind}/${id}` : null;
}

/** The position moves on between two answers. */
function moved({ at, data }: { at: number; data: NowData }): NowData {
  if (!data.playing || !data.item) return data;
  const progressMs = Math.min(data.item.durationMs, data.progressMs + (Date.now() - at));
  return { ...data, progressMs };
}

async function nowData(sdk: Sdk): Promise<NowData> {
  const account = await spotify.account(sdk);
  if (!account) return { ...NOTHING, state: 'setup' };
  if (account.expired) return { ...NOTHING, state: 'expired' };
  const over =
    now?.data.playing && now.data.item && moved(now).progressMs >= now.data.item.durationMs;
  const ttl = now?.data.playing ? TIMING.playingMs : TIMING.quietMs;
  if (now && !over && Date.now() - now.at < ttl) return moved(now);

  const mine = turn;
  const run = (asking ??= askNow(sdk));
  try {
    const data = await run;
    if (mine === turn && asking === run) now = { at: Date.now(), data };
    return data;
  } catch (err) {
    if (!(err instanceof SpotifyError)) throw err;
    if (err.reason === 'SIGN_IN') return { ...NOTHING, state: 'expired' };
    if (err.reason !== 'PAUSED') throw err;
    const until = sdk.format.time(spotify.pausedUntil);
    const note = `${err.message} Colony asks again at ${until}.`;
    return { ...(now ? moved(now) : NOTHING), note };
  } finally {
    if (asking === run) asking = null;
  }
}

/** Spotify ended the sign-in. */
async function expired(sdk: Sdk) {
  await sdk.status.set({ state: 'degraded', reason: 'Spotify wants you to sign in again.' });
  await sdk.notify({
    title: 'Sign in to Spotify again',
    body: 'Spotify no longer accepts the sign-in Colony has. Open Admin → Spotify account to renew it.',
    severity: 'info',
    dedupKey: 'spotify-expired',
  });
}

/** A week before the sign-in ends, say so once. */
async function remind(sdk: Sdk) {
  const account = await spotify.account(sdk);
  if (!account || account.expired) return;
  const until = Date.parse(account.connectedAt) + SIGN_IN_MS;
  if (until - Date.now() > TIMING.remindMs) return;
  if ((await sdk.kv.get('reminded')) === account.connectedAt) return;
  await sdk.kv.set('reminded', account.connectedAt);
  await sdk.notify({
    title: 'Your Spotify sign-in ends soon',
    body: `Spotify ends every sign-in after six months, this one around ${sdk.format.date(until)}. Open Admin → Spotify account to renew it.`,
    severity: 'info',
    dedupKey: 'spotify-expires',
  });
}

const FAILED = (err: unknown) => {
  if (err instanceof SpotifyError) return { ok: false, message: err.message };
  throw err;
};

/** Run a playback command, then give Spotify a moment before anyone asks what's playing. */
async function command(sdk: Sdk, run: () => Promise<unknown>) {
  try {
    await run();
  } catch (err) {
    return FAILED(err);
  }
  await new Promise((r) => setTimeout(r, TIMING.settleMs));
  clear();
  return { ok: true };
}

/** `uris`: tracks to play in that order, or one album, playlist or artist; none to go on. */
async function play(sdk: Sdk, uris: string[]) {
  const single = uris.every((u) => /^spotify:(track|episode):/.test(u));
  if (!single && uris.length > 1) throw new SpotifyError('Pick one album or playlist.');
  const body: Json | undefined = !uris.length
    ? undefined
    : single
      ? { uris }
      : { context_uri: uris[0]! };
  try {
    await spotify.call(sdk, 'PUT', '/me/player/play', body);
  } catch (err) {
    if (!(err instanceof SpotifyError) || err.reason !== 'NO_ACTIVE_DEVICE') throw err;
    // Spotify forgets which device was used last. With only one around, there's no question.
    const found = deviceRows(await spotify.call(sdk, 'GET', '/me/player/devices'));
    if (found.length !== 1) throw err;
    const id = encodeURIComponent(found[0]!.id);
    await spotify.call(sdk, 'PUT', `/me/player/play?device_id=${id}`, body);
  }
}

const isView = (v: string | undefined): v is MenuView => !!v && Object.hasOwn(MENU, v);

export default defineModule({
  async onEnable(sdk) {
    reset();
    const account = await spotify.account(sdk);
    if (account && !account.expired) await sdk.status.set({ state: 'up' });
    sdk.schedule.every('12h', () => remind(sdk), { name: 'Sign-in reminder' });
    await remind(sdk);
  },
  onDisable: reset,

  widgets: {
    async now(_options, ctx: WidgetContext): Promise<NowData | MenuData> {
      const view = ctx.params.view;
      return isView(view) ? menuData(ctx.sdk, view) : nowData(ctx.sdk);
    },
  },

  pages: {
    async account({ sdk }): Promise<AccountData> {
      const a = await spotify.account(sdk);
      return {
        clientId: a?.clientId ?? '',
        name: a?.name ?? null,
        expired: a?.expired === true,
        connectedAt: a?.connectedAt ?? null,
        until: a ? new Date(Date.parse(a.connectedAt) + SIGN_IN_MS).toISOString() : null,
      };
    },
  },

  actions: {
    play: (_t, params, { sdk }) => command(sdk, () => play(sdk, (params.uris ?? []) as string[])),
    pause: (_t, _p, { sdk }) => command(sdk, () => spotify.call(sdk, 'PUT', '/me/player/pause')),
    next: (_t, _p, { sdk }) => command(sdk, () => spotify.call(sdk, 'POST', '/me/player/next')),
    previous: (_t, _p, { sdk }) =>
      command(sdk, () => spotify.call(sdk, 'POST', '/me/player/previous')),
    shuffle: (_t, { on }, { sdk }) =>
      command(sdk, () => spotify.call(sdk, 'PUT', `/me/player/shuffle?state=${on === true}`)),
    volume: (_t, { percent }, { sdk }) =>
      command(sdk, () =>
        spotify.call(sdk, 'PUT', `/me/player/volume?volume_percent=${Number(percent)}`),
      ),
    device: (_t, { id }, { sdk }) =>
      command(sdk, () => spotify.call(sdk, 'PUT', '/me/player', { device_ids: [str(id)] })),

    async connect(_t, params, { sdk }) {
      try {
        const url = await spotify.begin(sdk, str(params.clientId).trim(), str(params.redirectUri));
        return { ok: true, data: { url } };
      } catch (err) {
        return FAILED(err);
      }
    },
    async finish(_t, params, { sdk }) {
      try {
        const account = await spotify.finish(sdk, str(params.code), str(params.state));
        clear();
        await sdk.status.set({ state: 'up' });
        return { ok: true, message: `Connected as ${account.name}.` };
      } catch (err) {
        return FAILED(err);
      }
    },
    async disconnect(_t, _p, { sdk }) {
      await spotify.forget(sdk);
      clear();
      await sdk.status.set({ state: 'unknown', reason: 'No Spotify account is connected.' });
      return { ok: true };
    },
  },

  mock: {
    widgets: {
      now: () => ({
        ...NOTHING,
        playing: true,
        item: {
          uri: 'spotify:track:mock',
          kind: 'track',
          title: 'Night Drive Home',
          by: 'The Example Band',
          album: 'Mock Sessions',
          image: null,
          link: 'https://open.spotify.com',
          durationMs: 214_000,
        },
        progressMs: 83_000,
        device: { name: 'Living room', type: 'Speaker' },
        can: { next: true, previous: true, shuffle: true },
      }),
    },
  },
});
