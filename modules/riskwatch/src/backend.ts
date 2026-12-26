import { defineModule, type Json, type Sdk } from '@colony/sdk';
import {
  api,
  frameOrigins,
  gameOn,
  gamesOptions,
  hostOf,
  isLive,
  onAir,
  pickGames,
  playerGames,
  redzone,
  RiskwatchError,
  serverOf,
  summarize,
  title,
  toCard,
  toGame,
  watching,
  type Card,
  type Colors,
  type Dashboard,
  type Game,
  type GamesData,
  type OnAir,
  type PickedGames,
  type PlayerChannels,
  type PlayerData,
  type RedZoneData,
  type RedZoneStatus,
  type ScoreboardData,
  type Server,
  type ServerData,
  type SportsEvent,
  type TeamColor,
  type UpdateStatus,
  type WatchingData,
} from './riskwatch.ts';

/**
 * Riskwatch: a self-hosted sports IPTV server, seen from Colony. Everything goes through
 * Riskwatch's REST API with an API key held by an integration of type `server`.
 *
 * Widgets get their integration from the core. Actions, search and the metrics schedule don't,
 * so the module remembers each server it has seen in a bound widget or a health check: the
 * address in kv and the key in its own encrypted secrets. A server whose integration is gone
 * drops out on its own: its host leaves permissions.network ("integration"), so the next call
 * is refused and the server is forgotten.
 */

interface Known {
  url: string;
  secret: string;
  /** Address for links, when it differs from `url`. */
  links?: string;
  /** Last time this key was refused admin routes (skip them for an hour). */
  notAdminAt?: number;
}

const HOUR = 3_600_000;
const MAX_SERVERS = 10;

async function secretName(url: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  const hex = [...new Uint8Array(d).slice(0, 12)].map((b) => b.toString(16).padStart(2, '0'));
  return `server-${hex.join('')}`;
}

async function knownList(sdk: Sdk): Promise<Known[]> {
  return (await sdk.kv.get<Known[]>('servers')) ?? [];
}

async function saveKnown(sdk: Sdk, list: Known[]) {
  await sdk.kv.set('servers', list as unknown as Json);
}

/** Remember a server seen with its integration's settings. */
export async function remember(sdk: Sdk, server: Server) {
  const list = await knownList(sdk);
  const secret = await secretName(server.url);
  if ((await sdk.secrets.get(secret)) !== server.apiKey)
    await sdk.secrets.set(secret, server.apiKey);
  const links = server.links !== server.url ? server.links : undefined;
  const have = list.find((k) => k.url === server.url);
  if (have) {
    if (have.links === links) return;
    if (links) have.links = links;
    else delete have.links;
    await saveKnown(sdk, list);
    return;
  }
  list.push({ url: server.url, secret, ...(links ? { links } : {}) });
  // Oldest first out, with its key.
  for (const old of list.splice(0, Math.max(0, list.length - MAX_SERVERS))) {
    await sdk.secrets.delete(old.secret);
    await sdk.kv.delete(`events:${old.secret}`);
  }
  await saveKnown(sdk, list);
}

async function forget(sdk: Sdk, url: string) {
  const list = await knownList(sdk);
  const gone = list.filter((k) => k.url === url);
  for (const k of gone) {
    await sdk.secrets.delete(k.secret);
    await sdk.kv.delete(`events:${k.secret}`);
  }
  await saveKnown(
    sdk,
    list.filter((k) => k.url !== url),
  );
  if (gone.length) sdk.log.info('forgot a Riskwatch server', { server: hostOf(url) });
}

async function servers(sdk: Sdk): Promise<(Server & { known: Known })[]> {
  const out: (Server & { known: Known })[] = [];
  for (const k of await knownList(sdk)) {
    const apiKey = await sdk.secrets.get(k.secret);
    if (apiKey) out.push({ url: k.url, apiKey, links: k.links ?? k.url, known: k });
  }
  return out;
}

async function markNotAdmin(sdk: Sdk, url: string, notAdmin: boolean) {
  const list = await knownList(sdk);
  const k = list.find((x) => x.url === url);
  if (!k || Boolean(k.notAdminAt) === notAdmin) return;
  if (notAdmin) k.notAdminAt = Date.now();
  else delete k.notAdminAt;
  await saveKnown(sdk, list);
}

/** The core refused the host: its integration was deleted or its address changed. */
const refusedHost = (e: unknown) => (e as { code?: string }).code === 'ERR_PERMISSION';
const isForbidden = (e: unknown) => e instanceof RiskwatchError && e.status === 403;
const isUnauthorized = (e: unknown) => e instanceof RiskwatchError && e.status === 401;

/** Spoiler-free mode of the key's user, cached for 10 minutes (on by default, like Riskwatch). */
async function spoilerFree(sdk: Sdk, server: Server): Promise<boolean> {
  const key = `spoiler:${await secretName(server.url)}`;
  const cached = await sdk.kv.get<boolean>(key);
  if (cached !== undefined) return cached;
  let v = true;
  try {
    v = (await api<{ spoiler_free: boolean }>(sdk, server, '/me/sports')).spoiler_free !== false;
  } catch (e) {
    if (refusedHost(e) || isUnauthorized(e)) throw e;
  }
  await sdk.kv.set(key, v, { ttlSec: 600 });
  return v;
}

function eventsPath(fromMs: number, toMs: number, extra: Record<string, string> = {}) {
  const q = new URLSearchParams({
    from: new Date(fromMs).toISOString(),
    to: new Date(toMs).toISOString(),
    limit: '1000',
    ...extra,
  });
  return `/sports/events?${q}`;
}

async function gamesAndEvents(
  sdk: Sdk,
  server: Server,
  raw: Record<string, Json>,
): Promise<{ picked: PickedGames; events: SportsEvent[] }> {
  const o = gamesOptions(raw);
  const now = Date.now();
  // Live games started up to 12 h ago (Riskwatch's own window for "live now").
  const from = now - 12 * HOUR;
  const to = now + Math.max(o.hours, 1) * HOUR;
  const extra: Record<string, string> = {};
  // Riskwatch only looks up guide channels when the window spans at most 4 days.
  if (to - from <= 96 * HOUR) extra.watch = 'true';
  if (o.followed) extra.followed = 'true';
  const page = await api<{ items: SportsEvent[] }>(sdk, server, eventsPath(from, to, extra));
  const picked = pickGames(page.items, server, o, now, await spoilerFree(sdk, server));
  return { picked, events: page.items };
}

/** Uncached lookups one widget refresh may make: the core allows a module 5 requests a second. */
const MAX_LOOKUPS = 3;

/** Team colors of these leagues, each kept for a day. Leagues not looked up yet wait a refresh. */
async function teamColors(sdk: Sdk, server: Server, leagues: number[]): Promise<Colors> {
  const colors: Colors = new Map();
  const name = await secretName(server.url);
  let lookups = 0;
  for (const id of new Set(leagues)) {
    const key = `colors:${name}:${id}`;
    let list = await sdk.kv.get<[number, string][]>(key);
    if (!list) {
      if (++lookups > MAX_LOOKUPS) continue;
      try {
        const teams = await api<TeamColor[]>(sdk, server, `/sports/teams?league_id=${id}`);
        list = teams.filter((t) => t.color).map((t) => [t.id, t.color]);
        await sdk.kv.set(key, list, { ttlSec: 24 * 3_600 });
      } catch (e) {
        // Cards work without colors.
        sdk.log.debug('team colors failed', { error: String(e) });
        continue;
      }
    }
    for (const [team, color] of list) colors.set(team, color);
  }
  return colors;
}

/** Games with their teams, colors and logos. */
async function games(sdk: Sdk, server: Server, raw: Record<string, Json>): Promise<GamesData> {
  const { picked, events } = await gamesAndEvents(sdk, server, raw);
  const byId = new Map(events.map((e) => [e.id, e]));
  const leagues = [...picked.live, ...picked.upcoming].flatMap((g) => {
    const e = byId.get(g.id);
    return e?.home && e.away ? [e.league_id] : [];
  });
  const colors = await teamColors(sdk, server, leagues);
  const cards = (list: Game[]) =>
    list.map((g) => toCard(byId.get(g.id)!, g, colors, raw.logos !== false));
  return { ...picked, live: cards(picked.live), upcoming: cards(picked.upcoming) };
}

async function scoreboard(
  sdk: Sdk,
  server: Server,
  raw: Record<string, Json>,
): Promise<ScoreboardData> {
  const d = await games(sdk, server, { limit: 12, ...raw });
  return { server: d.server, cards: [...d.live, ...d.upcoming], more: d.more };
}

/** The live games by channel and stream, kept for a minute. */
async function liveGames(sdk: Sdk, server: Server): Promise<OnAir> {
  const key = `live:${await secretName(server.url)}`;
  const cached = await sdk.kv.get<OnAir>(key);
  if (cached) return cached;
  const now = Date.now();
  const path = eventsPath(now - 12 * HOUR, now + HOUR);
  const live = onAir((await api<{ items: SportsEvent[] }>(sdk, server, path)).items, now);
  try {
    await sdk.kv.set(key, live as unknown as Json, { ttlSec: 60 });
  } catch (e) {
    // Too many games for one value: asked again next time.
    sdk.log.debug('live games not kept', { error: String(e) });
  }
  return live;
}

/** Picture quality by stream id of the channels being watched, kept for 5 minutes. */
async function qualities(
  sdk: Sdk,
  server: Server,
  channels: number[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const name = await secretName(server.url);
  let lookups = 0;
  for (const id of new Set(channels)) {
    const key = `quality:${name}:${id}`;
    let map = await sdk.kv.get<Record<string, string>>(key);
    if (!map) {
      if (++lookups > MAX_LOOKUPS) continue;
      try {
        const c = await api<{ streams: { id: number; quality: { label: string } | null }[] }>(
          sdk,
          server,
          `/channels/${id}`,
        );
        map = {};
        for (const s of c.streams) if (s.quality?.label) map[s.id] = s.quality.label;
        await sdk.kv.set(key, map, { ttlSec: 300 });
      } catch (e) {
        sdk.log.debug('stream quality failed', { error: String(e) });
        continue;
      }
    }
    Object.assign(out, map);
  }
  return out;
}

async function watchingData(
  sdk: Sdk,
  server: Server,
  raw: Record<string, Json>,
): Promise<WatchingData> {
  let dash: Dashboard;
  try {
    dash = await api<Dashboard>(sdk, server, '/dashboard?events=1');
  } catch (e) {
    if (!isForbidden(e)) throw e;
    return { server: hostOf(server.url), admin: false, viewers: 0, channels: [] };
  }
  const active = dash.streams.filter((s) => s.viewers.length > 0);
  const cards = new Map<number, Card>();
  let live: OnAir = { events: [], on: {} };
  if (active.length) {
    try {
      live = await liveGames(sdk, server);
      const on = active.flatMap((s) => gameOn(live, s) ?? []);
      const hidden = await spoilerFree(sdk, server);
      const leagues = on.filter((e) => e.home && e.away).map((e) => e.league_id);
      const colors = await teamColors(sdk, server, leagues);
      for (const e of on) {
        const game = toGame(e, server, Date.now(), hidden);
        cards.set(e.id, toCard(e, game, colors, raw.logos !== false));
      }
    } catch (e) {
      sdk.log.debug('live games failed', { error: String(e) });
    }
  }
  const ids = active.filter((s) => s.channel_id > 0 && !s.preset).map((s) => s.channel_id);
  return watching(
    server,
    active,
    (s) => cards.get(gameOn(live, s)?.id ?? 0) ?? null,
    await qualities(sdk, server, ids),
    raw.showUsers !== false,
  );
}

async function serverData(sdk: Sdk, server: Server): Promise<ServerData> {
  const info = await api<{ version: string }>(sdk, server, '/system/info');
  let dash: Dashboard;
  try {
    dash = await api<Dashboard>(sdk, server, '/dashboard?events=1');
  } catch (e) {
    if (!isForbidden(e)) throw e;
    return {
      server: hostOf(server.url),
      url: server.links,
      admin: false,
      version: info.version,
      viewers: 0,
      eventChannels: 0,
      openIssues: 0,
      providers: [],
      staleGuides: [],
      updateAvailable: false,
      state: 'up',
      reasons: [],
    };
  }
  let update: UpdateStatus | null = null;
  try {
    update = await api<UpdateStatus>(sdk, server, '/system/update');
  } catch {
    // Updates may be off on that server; health doesn't depend on it.
  }
  return summarize(server, dash, update, info.version, Date.now());
}

// ---- Player ----------------------------------------------------------------------------

/** Which sites Riskwatch lets show its player, asked again after a minute. */
async function allowedOrigins(sdk: Sdk, server: Server): Promise<string[] | null> {
  const key = `embed:${await secretName(server.url)}`;
  const cached = await sdk.kv.get<{ origins: string[] | null }>(key);
  if (cached) return cached.origins;
  // The page itself is the same for every channel and needs no key.
  const res = await sdk.http.fetch(`${server.url}/embed/watch/1`, { timeoutMs: 10_000 });
  const origins = res.ok ? frameOrigins(res.headers['content-security-policy']) : null;
  await sdk.kv.set(key, { origins }, { ttlSec: 60 });
  return origins;
}

async function playerData(sdk: Sdk, server: Server): Promise<PlayerData> {
  const now = Date.now();
  const path = eventsPath(now - 12 * HOUR, now + HOUR, { watch: 'true' });
  const [page, allowed] = await Promise.all([
    api<{ items: SportsEvent[] }>(sdk, server, path),
    allowedOrigins(sdk, server),
  ]);
  return {
    server: hostOf(server.url),
    url: server.links,
    allowed,
    games: playerGames(page.items, now),
  };
}

/** Channels by name or number, for the picker's search box. */
async function findChannels(sdk: Sdk, server: Server, q: string): Promise<PlayerChannels> {
  const text = q.trim();
  if (!text) return { channels: [] };
  const page = await api<{
    items: {
      id: number;
      name: string;
      number: number | null;
      enabled: boolean;
      active_stream_count: number;
    }[];
  }>(sdk, server, `/channels?${new URLSearchParams({ q: text, limit: '30' })}`);
  return {
    channels: page.items
      .filter((c) => c.enabled && c.active_stream_count > 0)
      .map(({ id, name, number }) => ({ id, name, number })),
  };
}

// ---- Search cache ----------------------------------------------------------------------

/** Just enough of an event to search and link it. */
interface Cached {
  id: number;
  t: string;
  /** Lowercase words to match: teams, league, meeting. */
  k: string;
  l: string;
  s: string;
  e: string;
  st: SportsEvent['status'];
  w: string | null;
  d: string;
}

async function refreshEvents(sdk: Sdk, server: Server) {
  const now = Date.now();
  const page = await api<{ items: SportsEvent[] }>(
    sdk,
    server,
    eventsPath(now - 12 * HOUR, now + 7 * 24 * HOUR),
  );
  const items: Cached[] = page.items
    .filter((e) => !e.removed && e.status !== 'final' && e.status !== 'canceled')
    .slice(0, 800)
    .map((e) => {
      const g = toGame(e, server, now, true);
      const words = [
        e.name,
        e.short_name,
        e.league_name,
        e.league_abbreviation,
        e.meeting,
        e.session_label,
        e.home?.name,
        e.home?.abbreviation,
        e.away?.name,
        e.away?.abbreviation,
      ];
      return {
        id: e.id,
        t: title(e),
        k: words.filter(Boolean).join(' ').toLowerCase(),
        l: g.league,
        s: e.start_at,
        e: e.estimated_end,
        st: e.status,
        w: g.watchUrl,
        d: g.detailsUrl,
      };
    });
  await sdk.kv.set(`events:${await secretName(server.url)}`, items as unknown as Json, {
    ttlSec: 24 * 3_600,
  });
}

/** Runs a background task against every known server; forgets servers that are gone. */
async function eachServer(sdk: Sdk, fn: (s: Server & { known: Known }) => Promise<void>) {
  for (const s of await servers(sdk)) {
    try {
      await fn(s);
    } catch (e) {
      if (refusedHost(e)) await forget(sdk, s.url);
      else sdk.log.debug('Riskwatch call failed', { server: hostOf(s.url), error: String(e) });
    }
  }
}

async function writeMetrics(sdk: Sdk) {
  await eachServer(sdk, async (s) => {
    if (s.known.notAdminAt && Date.now() - s.known.notAdminAt < HOUR) return;
    let dash: Dashboard;
    try {
      dash = await api<Dashboard>(sdk, s, '/dashboard?events=1');
    } catch (e) {
      if (isForbidden(e)) return markNotAdmin(sdk, s.url, true);
      throw e;
    }
    await markNotAdmin(sdk, s.url, false);
    const server = hostOf(s.url);
    await sdk.metrics.write([
      { key: 'riskwatch.viewers', value: dash.counts.viewers, tags: { server } },
      { key: 'riskwatch.event_channels', value: dash.counts.event_channels, tags: { server } },
      { key: 'riskwatch.open_issues', value: dash.counts.open_issues, tags: { server } },
      ...dash.providers
        .filter((p) => p.enabled)
        .map((p) => ({
          key: 'riskwatch.provider.in_use',
          value: p.in_use,
          tags: { server, provider: p.name },
        })),
    ]);
  });
}

/** One server for an admin action: the only one, else every one that answers. */
async function adminAction(
  sdk: Sdk,
  run: (s: Server) => Promise<string>,
): Promise<{ ok: boolean; message: string }> {
  const list = await servers(sdk);
  if (!list.length)
    return {
      ok: false,
      message:
        'No Riskwatch server yet: add one in Admin → Integrations and press Test connection.',
    };
  const messages: string[] = [];
  let ok = true;
  for (const s of list) {
    const prefix = list.length > 1 ? `${hostOf(s.url)}: ` : '';
    try {
      messages.push(prefix + (await run(s)));
    } catch (e) {
      if (refusedHost(e)) {
        await forget(sdk, s.url);
        continue;
      }
      ok = false;
      messages.push(prefix + (e instanceof Error ? e.message : String(e)));
    }
  }
  if (!messages.length) return { ok: false, message: 'No Riskwatch server answered.' };
  return { ok, message: messages.join(' ') };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---- Mock data (COLONY_MODULE_MOCK=1) --------------------------------------------------

const MOCK_URL = 'http://riskwatch.example:9191';

function mockGames(): GamesData {
  const side = (
    name: string,
    abbreviation: string,
    color: string,
    score: string | null,
    leading = false,
  ) => ({ name, abbreviation, logo: null, color, score, leading });
  const g = (
    id: number,
    title: string,
    league: string,
    h: number,
    teams: Pick<Card, 'away' | 'home'>,
  ): Card => ({
    id,
    title,
    league,
    start: new Date(Date.now() + h * HOUR).toISOString(),
    timeTbd: false,
    live: h < 0,
    detail: h < 0 ? 'Q3 4:12' : '',
    score: teams.away?.score ? `${teams.away.score}–${teams.home?.score}` : null,
    watchUrl: `${MOCK_URL}/watch/${9000 + id}`,
    detailsUrl: `${MOCK_URL}/?event=${id}`,
    ways: 3,
    waiting: false,
    ...teams,
  });
  return {
    server: 'riskwatch.example:9191',
    live: [
      g(1, 'Hawks @ Lakers', 'NBA', -1.5, {
        away: side('Hawks', 'ATL', '#c8102e', '91', true),
        home: side('Lakers', 'LAL', '#552583', '88'),
      }),
      g(2, 'Bears @ Lions', 'NFL', -0.5, {
        away: side('Bears', 'CHI', '#0b1c3a', '14'),
        home: side('Lions', 'DET', '#0076b6', '17', true),
      }),
    ],
    upcoming: [
      g(3, 'Rangers @ Bruins', 'NHL', 1, {
        away: side('Rangers', 'NYR', '#0056ae', null),
        home: side('Bruins', 'BOS', '#fdb71a', null),
      }),
      g(4, 'Abu Dhabi GP · Race', 'F1', 5, { away: null, home: null }),
    ],
    more: 0,
  };
}

function mockScoreboard(): ScoreboardData {
  const { server, live, upcoming, more } = mockGames();
  return { server, cards: [...live, ...upcoming], more };
}

function mockWatching(): WatchingData {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  return {
    server: 'riskwatch.example:9191',
    admin: true,
    viewers: 3,
    channels: [
      {
        name: 'NFL: Bears @ Lions',
        game: mockGames().live[1] ?? null,
        quality: '1080p60',
        watchUrl: `${MOCK_URL}/watch/9002`,
        viewers: [
          { name: 'Alex', device: 'Riskwatch on Apple TV', startedAt: ago(96) },
          { name: 'Sam', device: 'Chrome on Windows', startedAt: ago(12) },
        ],
      },
      {
        name: 'Movie Channel',
        game: null,
        quality: '720p30',
        watchUrl: `${MOCK_URL}/watch/12`,
        viewers: [{ name: 'Robin', device: 'Safari on iPhone', startedAt: ago(41) }],
      },
    ],
  };
}

function mockPlayer(): PlayerData {
  const { server, live } = mockGames();
  return {
    server,
    url: MOCK_URL,
    allowed: null,
    games: live.map((g) => ({
      id: g.id,
      title: g.title,
      league: g.league,
      live: g.live,
      detail: g.detail,
      start: g.start,
      waiting: false,
      ways: [
        { kind: 'channel', id: 9000 + g.id, label: 'Main', title: g.title },
        { kind: 'stream', id: 100 + g.id, label: 'Away', title: `${g.title} · Away` },
      ],
    })),
  };
}

function mockServer(): ServerData {
  return {
    server: 'riskwatch.example:9191',
    url: MOCK_URL,
    admin: true,
    version: '1.0.0',
    viewers: 3,
    eventChannels: 12,
    openIssues: 2,
    providers: [
      { name: 'Main provider', inUse: 2, max: 4, error: '', expiresAt: null },
      { name: 'Backup', inUse: 1, max: 1, error: '', expiresAt: null },
    ],
    staleGuides: [],
    updateAvailable: true,
    state: 'up',
    reasons: [],
  };
}

function mockRedZone(): RedZoneData {
  return {
    server: 'riskwatch.example:9191',
    channels: [
      {
        name: 'RedZone',
        watchUrl: `${MOCK_URL}/watch/8000`,
        playing: true,
        onAir: 'Bears @ Lions',
        locked: false,
        games: [
          { name: 'Bears @ Lions', league: 'NFL', clock: '4th 2:31', why: 'Red zone', hot: true },
          { name: 'Jets @ Bills', league: 'NFL', clock: '3rd 8:02', why: 'One score', hot: false },
        ],
      },
    ],
  };
}

// ---- The module ------------------------------------------------------------------------

export default defineModule({
  async onEnable(sdk) {
    sdk.schedule.every('1m', () => writeMetrics(sdk), { name: 'metrics' });
    sdk.schedule.every('10m', () => eachServer(sdk, (s) => refreshEvents(sdk, s)), {
      name: 'search-cache',
    });
    await sdk.status.set({ state: 'up' });
  },

  async onUninstall(sdk) {
    for (const k of await knownList(sdk)) await sdk.secrets.delete(k.secret);
  },

  widgets: {
    async games(options, { sdk, integration }) {
      if (!integration) throw new Error('Choose a Riskwatch server in the widget settings.');
      const server = serverOf(integration.config, integration.secrets);
      await remember(sdk, server);
      return (await games(sdk, server, options)) as unknown as Json;
    },
    async scoreboard(options, { sdk, integration }) {
      if (!integration) throw new Error('Choose a Riskwatch server in the widget settings.');
      const server = serverOf(integration.config, integration.secrets);
      await remember(sdk, server);
      return (await scoreboard(sdk, server, options)) as unknown as Json;
    },
    async watching(options, { sdk, integration }) {
      if (!integration) throw new Error('Choose a Riskwatch server in the widget settings.');
      const server = serverOf(integration.config, integration.secrets);
      await remember(sdk, server);
      return (await watchingData(sdk, server, options)) as unknown as Json;
    },
    async player(_options, { sdk, integration, params }) {
      if (!integration) throw new Error('Choose a Riskwatch server in the widget settings.');
      const server = serverOf(integration.config, integration.secrets);
      if (params?.q !== undefined)
        return (await findChannels(sdk, server, params.q)) as unknown as Json;
      await remember(sdk, server);
      return (await playerData(sdk, server)) as unknown as Json;
    },
    async server(_options, { sdk, integration }) {
      if (!integration) throw new Error('Choose a Riskwatch server in the widget settings.');
      const server = serverOf(integration.config, integration.secrets);
      await remember(sdk, server);
      return (await serverData(sdk, server)) as unknown as Json;
    },
    async redzone(options, { sdk, integration }) {
      if (!integration) throw new Error('Choose a Riskwatch server in the widget settings.');
      const server = serverOf(integration.config, integration.secrets);
      await remember(sdk, server);
      const per =
        typeof options.games === 'number'
          ? Math.min(10, Math.max(0, Math.round(options.games)))
          : 3;
      const { items } = await api<{ items: RedZoneStatus[] }>(sdk, server, '/redzone');
      return redzone(server, items, per, await spoilerFree(sdk, server)) as unknown as Json;
    },
  },

  mock: {
    widgets: {
      games: mockGames,
      scoreboard: mockScoreboard,
      watching: mockWatching,
      player: mockPlayer,
      server: mockServer,
      redzone: mockRedZone,
    },
  },

  integrations: {
    server: {
      // "Test connection" and Colony's 5-minute health check: the integration's health is
      // Riskwatch's (degraded when a provider fails, an account is about to expire or the
      // guide is running out; that part needs an admin's key).
      async test(config, secrets, { sdk }) {
        let server: Server;
        try {
          server = serverOf(config, secrets);
        } catch (e) {
          return { state: 'down', reason: (e as Error).message };
        }
        let data: ServerData;
        try {
          data = await serverData(sdk, server);
        } catch (e) {
          return { state: 'down', reason: (e as Error).message };
        }
        await remember(sdk, server);
        try {
          await refreshEvents(sdk, server);
        } catch (e) {
          sdk.log.debug('search cache refresh failed', { error: String(e) });
        }
        if (data.state === 'degraded')
          return { state: 'degraded', reason: data.reasons.join('; ') };
        return { state: 'up' };
      },
    },
  },

  actions: {
    async 'refresh-providers'(_target, _params, { sdk }) {
      return adminAction(sdk, async (s) => {
        const providers = await api<{ id: number; enabled: boolean; refreshing: boolean }[]>(
          sdk,
          s,
          '/providers',
        );
        let started = 0;
        for (const p of providers.filter((x) => x.enabled && !x.refreshing)) {
          await api(sdk, s, `/providers/${p.id}/refresh`, { method: 'POST' });
          started++;
        }
        return started
          ? `Refreshing ${plural(started, 'provider')} in the background.`
          : 'No enabled provider to refresh (or they are refreshing already).';
      });
    },
    async 'run-auto'(_target, _params, { sdk }) {
      return adminAction(sdk, async (s) => {
        const r = await api<{
          channels_created: number;
          channels_updated: number;
          channels_removed: number;
          event_channels: number;
          issues: number;
        }>(sdk, s, '/auto/run', { method: 'POST', timeoutMs: 60_000 });
        return (
          `Done: ${plural(r.channels_created, 'channel')} created, ${r.channels_updated} updated, ` +
          `${r.channels_removed} removed; ${plural(r.event_channels, 'event channel')}, ` +
          `${plural(r.issues, 'issue')} to fix.`
        );
      });
    },
    async 'check-updates'(_target, _params, { sdk }) {
      return adminAction(sdk, async (s) => {
        const u = await api<UpdateStatus>(sdk, s, '/system/update/check', {
          method: 'POST',
          timeoutMs: 30_000,
        });
        return u.update_available
          ? `An update is available (${plural(u.changelog.length, 'change')}). Install it from Riskwatch's Admin → Updates.`
          : 'Riskwatch is up to date.';
      });
    },
  },

  // Answers from the cache the health check and a 10-minute schedule keep (the search budget
  // is shared by every module, so no remote calls here).
  async search(query, { sdk }) {
    const words = query
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);
    if (!words.length) return [];
    const now = Date.now();
    const out: { at: string; live: boolean; title: string; subtitle: string; href: string }[] = [];
    for (const k of await knownList(sdk)) {
      const items = (await sdk.kv.get<Cached[]>(`events:${k.secret}`)) ?? [];
      for (const c of items) {
        if (!words.every((w) => c.k.includes(w) || c.t.toLowerCase().includes(w))) continue;
        const live = isLive(
          {
            status: c.st,
            start_at: c.s,
            estimated_end: c.e,
            time_tbd: false,
          } as SportsEvent,
          now,
        );
        if (!live && Date.parse(c.e) < now) continue;
        out.push({
          at: c.s,
          live,
          title: c.t,
          subtitle: live
            ? `Live now · ${c.l}${c.w ? ' · Watch in Riskwatch' : ''}`
            : `${c.l} · ${sdk.format.dateTime(c.s)}`,
          href: c.w && live ? c.w : c.d,
        });
      }
    }
    out.sort((a, b) => Number(b.live) - Number(a.live) || a.at.localeCompare(b.at));
    return out
      .slice(0, 5)
      .map(({ title, subtitle, href }) => ({ title, subtitle, href, icon: 'monitor' }));
  },
});
