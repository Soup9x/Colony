import type { Json, Sdk } from '@colony/sdk';

/**
 * Talking to Riskwatch's REST API (`/api/v1`, OpenAPI in the Riskwatch repo) and turning its
 * answers into the small shapes the widgets show. Only the fields used here are typed.
 */

/** A Riskwatch server as an integration of type `server` holds it. */
export interface Server {
  /** Where Colony calls the API, without a trailing slash, e.g. `http://riskwatch.lan:9191`. */
  url: string;
  apiKey: string;
  /** Where the browser opens Riskwatch (Watch and details links): `linkUrl`, else `url`. */
  links: string;
}

export class RiskwatchError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

/** The address as an origin plus any path prefix (a reverse proxy may serve it under one). */
export function baseUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw)) throw new Error('Not an http(s) URL.');
  const u = new URL(raw);
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

export function serverOf(config: Record<string, Json>, secrets: Record<string, string>): Server {
  const apiKey = secrets.apiKey ?? '';
  if (!apiKey) throw new RiskwatchError('No API key is set.', 0, 'no_key');
  const url = baseUrl(config.url);
  const link = typeof config.linkUrl === 'string' ? config.linkUrl.trim() : '';
  return { url, apiKey, links: link ? baseUrl(link) : url };
}

/** One API call. Errors carry Riskwatch's `{error:{code,message}}` when it sent one. */
export async function api<T>(
  sdk: Sdk,
  server: Server,
  path: string,
  opts: { method?: 'GET' | 'POST'; body?: Json; timeoutMs?: number } = {},
): Promise<T> {
  const res = await sdk.http.fetch(`${server.url}/api/v1${path}`, {
    method: opts.method ?? 'GET',
    timeoutMs: opts.timeoutMs ?? 10_000,
    headers: {
      authorization: `Bearer ${server.apiKey}`,
      accept: 'application/json',
      ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  if (!res.ok) {
    let code = `http_${res.status}`;
    let message = `Riskwatch answered HTTP ${res.status}.`;
    try {
      const e = res.json<{ error?: { code?: string; message?: string } }>().error;
      if (e?.code) code = e.code;
      if (e?.message) message = e.message;
    } catch {
      // not JSON
    }
    if (res.status === 401) message = 'Riskwatch refused the API key (revoked or mistyped?).';
    if (res.status === 403 && code !== 'two_factor_required')
      message = "This needs an admin's API key.";
    throw new RiskwatchError(message, res.status, code);
  }
  return res.json<T>();
}

// ---- Riskwatch's shapes (subset) -------------------------------------------------------

export interface TeamRef {
  id: number;
  name: string;
  short_name: string;
  abbreviation: string;
  /** The image's original address (ESPN, TheSportsDB); see `teamLogo`. */
  logo_url: string;
}

export interface TeamColor {
  id: number;
  /** "552583", without a #; empty when the source has none. */
  color: string;
}

export interface WatchChannel {
  channel_id: number;
  name: string;
  kind: 'event' | 'guide';
  feed: string;
  waiting: boolean;
}

export interface SportsEvent {
  id: number;
  league_id: number;
  league_name: string;
  league_abbreviation: string;
  sport: string;
  kind: string;
  name: string;
  short_name: string;
  start_at: string;
  time_tbd: boolean;
  status: 'scheduled' | 'live' | 'final' | 'postponed' | 'canceled';
  status_detail: string;
  home: TeamRef | null;
  away: TeamRef | null;
  meeting: string;
  session_label: string;
  removed: boolean;
  home_score: string;
  away_score: string;
  estimated_end: string;
  streams: {
    stream_id: number;
    feed: string;
    alternate?: boolean;
    provider_name?: string;
  }[];
  channels: WatchChannel[];
}

export interface ActiveStream {
  channel_id: number;
  channel_name: string;
  preset: string;
  stream_id: number;
  viewers: {
    id: number;
    username: string;
    device: string;
    output: string;
    started_at: string;
  }[];
}

export interface Dashboard {
  streams: ActiveStream[];
  providers: {
    id: number;
    name: string;
    enabled: boolean;
    max_connections: number;
    in_use: number;
    last_error: string;
    streams: number;
    last_success_at: string | null;
    account_expires_at: string | null;
  }[];
  guides: {
    name: string;
    enabled: boolean;
    guide_end: string | null;
    last_error: string;
  }[];
  counts: {
    viewers: number;
    open_issues: number;
    event_channels: number;
    enabled_channels: number;
  };
}

export interface UpdateStatus {
  update_available: boolean;
  changelog: unknown[];
  running?: { version?: string; commit?: string };
}

export interface RedZoneStatus {
  channel_id: number;
  name: string;
  enabled: boolean;
  playing: boolean;
  on_air_event_id: number;
  on_air_since: string | null;
  locked_event_id: number;
  games: {
    event_id: number;
    name: string;
    league: string;
    score: number;
    clock: string;
    break: boolean;
    moment: boolean;
    followed: boolean;
    reasons: { text: string; spoiler: boolean }[];
  }[];
}

// ---- What the widgets get --------------------------------------------------------------

export interface Game {
  id: number;
  title: string;
  league: string;
  start: string;
  timeTbd: boolean;
  live: boolean;
  /** "Q3 4:12", "Halftime"; empty before the game. */
  detail: string;
  /** "21–17" when scores are known and the user isn't spoiler-free. */
  score: string | null;
  /** Riskwatch's pop-out player for the game's main channel, if a channel carries it. */
  watchUrl: string | null;
  /** The game's details in Riskwatch (where to watch, feeds). */
  detailsUrl: string;
  ways: number;
  /** Every event channel shows the provider's waiting screen (no picture yet). */
  waiting: boolean;
  followed?: boolean;
}

/** The games to show, before their teams are looked up. */
export interface PickedGames {
  server: string;
  live: Game[];
  upcoming: Game[];
  /** More games matched than `limit` allowed. */
  more: number;
}
export interface GamesData extends PickedGames {
  live: Card[];
  upcoming: Card[];
}

/** The UI stops trusting a `live` status 3 h after the estimated end (Riskwatch's STALE_LIVE). */
const STALE_LIVE_MS = 3 * 3_600_000;

export function isLive(e: SportsEvent, now: number): boolean {
  if (e.status === 'final' || e.status === 'postponed' || e.status === 'canceled') return false;
  const start = Date.parse(e.start_at);
  const end = Date.parse(e.estimated_end) || start + 3 * 3_600_000;
  if (e.status === 'live') return now < end + STALE_LIVE_MS;
  return !e.time_tbd && start <= now && now < end;
}

/** The channel Watch opens: an event channel's main feed, else any channel. */
export function mainChannel(e: SportsEvent): WatchChannel | null {
  return (
    e.channels.find((c) => c.kind === 'event' && !c.feed) ??
    e.channels.find((c) => c.kind === 'event') ??
    e.channels[0] ??
    null
  );
}

export function title(e: SportsEvent): string {
  if (e.away && e.home)
    return `${e.away.short_name || e.away.name} @ ${e.home.short_name || e.home.name}`;
  if (e.meeting && e.session_label) return `${e.meeting} · ${e.session_label}`;
  return e.short_name || e.name;
}

export function watchable(e: SportsEvent): boolean {
  return e.channels.length > 0 || e.streams.some((s) => !s.alternate);
}

export function toGame(e: SportsEvent, server: Server, now: number, spoilerFree: boolean): Game {
  const live = isLive(e, now);
  const ch = mainChannel(e);
  const events = e.channels.filter((c) => c.kind === 'event');
  const scored = (live || e.status === 'final') && e.home_score !== '' && e.away_score !== '';
  return {
    id: e.id,
    title: title(e),
    league: e.league_abbreviation || e.league_name,
    start: e.start_at,
    timeTbd: e.time_tbd,
    live,
    detail: live ? e.status_detail : '',
    // Away first, like the title.
    score: scored && !spoilerFree ? `${e.away_score}–${e.home_score}` : null,
    watchUrl: ch ? `${server.links}/watch/${ch.channel_id}` : null,
    detailsUrl: `${server.links}/?event=${e.id}`,
    ways: e.channels.length + e.streams.filter((s) => !s.alternate).length,
    waiting: events.length > 0 && events.every((c) => c.waiting),
  };
}

export interface GamesOptions {
  hours: number;
  followed: boolean;
  watchable: boolean;
  limit: number;
}

export function gamesOptions(o: Record<string, Json>): GamesOptions {
  const int = (v: Json | undefined, d: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : d;
  return {
    hours: int(o.hours, 12, 0, 168),
    followed: o.followed === true,
    watchable: o.watchable !== false,
    limit: int(o.limit, 20, 1, 100),
  };
}

/** Live games first (earliest start first), then the ones starting within `hours`. */
export function pickGames(
  events: SportsEvent[],
  server: Server,
  o: GamesOptions,
  now: number,
  spoilerFree: boolean,
): PickedGames {
  const until = now + o.hours * 3_600_000;
  const live: Game[] = [];
  const upcoming: Game[] = [];
  for (const e of events) {
    if (e.removed || (o.watchable && !watchable(e))) continue;
    const g = toGame(e, server, now, spoilerFree);
    if (g.live) live.push(g);
    else if (e.status === 'scheduled' && Date.parse(e.start_at) > now - 15 * 60_000) {
      if (Date.parse(e.start_at) <= until) upcoming.push(g);
    }
  }
  const byStart = (a: Game, b: Game) =>
    a.start.localeCompare(b.start) || a.title.localeCompare(b.title);
  live.sort(byStart);
  upcoming.sort(byStart);
  const total = live.length + upcoming.length;
  const keepLive = live.slice(0, o.limit);
  const keepNext = upcoming.slice(0, Math.max(0, o.limit - keepLive.length));
  return {
    server: hostOf(server.url),
    live: keepLive,
    upcoming: keepNext,
    more: total - keepLive.length - keepNext.length,
  };
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

// ---- Server health ---------------------------------------------------------------------

export interface ServerData {
  server: string;
  url: string;
  admin: boolean;
  version: string;
  viewers: number;
  eventChannels: number;
  openIssues: number;
  providers: {
    name: string;
    inUse: number;
    max: number;
    error: string;
    expiresAt: string | null;
  }[];
  /** Enabled guide sources whose programmes end within a day (or that failed). */
  staleGuides: string[];
  updateAvailable: boolean;
  /** Up, degraded (provider or guide problems), down is reported by the shell's stale state. */
  state: 'up' | 'degraded';
  reasons: string[];
}

const DAY = 86_400_000;

export function summarize(
  server: Server,
  dash: Dashboard,
  update: UpdateStatus | null,
  version: string,
  now: number,
): ServerData {
  const providers = dash.providers
    .filter((p) => p.enabled)
    .map((p) => ({
      name: p.name,
      inUse: p.in_use,
      max: p.max_connections,
      error: p.last_error,
      expiresAt: p.account_expires_at,
    }));
  const staleGuides = dash.guides
    .filter(
      (g) => g.enabled && (g.last_error || !g.guide_end || Date.parse(g.guide_end) < now + DAY),
    )
    .map((g) => g.name);
  const reasons: string[] = [];
  for (const p of providers) {
    if (p.error) reasons.push(`${p.name}: refresh failed`);
    if (p.expiresAt && Date.parse(p.expiresAt) < now + 7 * DAY)
      reasons.push(`${p.name}: account expires ${p.expiresAt.slice(0, 10)}`);
  }
  if (staleGuides.length) reasons.push(`Guide running out: ${staleGuides.join(', ')}`);
  return {
    server: hostOf(server.url),
    url: server.links,
    admin: true,
    version,
    viewers: dash.counts.viewers,
    eventChannels: dash.counts.event_channels,
    openIssues: dash.counts.open_issues,
    providers,
    staleGuides,
    updateAvailable: update?.update_available ?? false,
    state: reasons.length ? 'degraded' : 'up',
    reasons,
  };
}

// ---- RedZone ---------------------------------------------------------------------------

export interface RedZoneData {
  server: string;
  channels: {
    name: string;
    watchUrl: string;
    playing: boolean;
    onAir: string | null;
    locked: boolean;
    games: { name: string; league: string; clock: string; why: string; hot: boolean }[];
  }[];
}

export function redzone(
  server: Server,
  items: RedZoneStatus[],
  perChannel: number,
  spoilerFree: boolean,
): RedZoneData {
  return {
    server: hostOf(server.url),
    channels: items
      .filter((c) => c.enabled)
      .map((c) => ({
        name: c.name,
        watchUrl: `${server.links}/watch/${c.channel_id}`,
        playing: c.playing,
        onAir: c.games.find((g) => g.event_id === c.on_air_event_id)?.name ?? null,
        locked: c.locked_event_id !== 0,
        games: c.games.slice(0, perChannel).map((g) => ({
          name: g.name,
          league: g.league,
          clock: g.break ? 'Break' : g.clock,
          why: g.reasons
            .filter((r) => !(spoilerFree && r.spoiler))
            .map((r) => r.text)
            .join(' · '),
          hot: g.moment,
        })),
      })),
  };
}

// ---- Scoreboard ------------------------------------------------------------------------

export interface Side {
  name: string;
  abbreviation: string;
  logo: string | null;
  /** "#552583", or null when Riskwatch knows no color for the team. */
  color: string | null;
  /** Null before the game and for spoiler-free users. */
  score: string | null;
  /** Ahead right now; never set without a score. */
  leading: boolean;
}

export interface Card extends Game {
  /** Null for races and other events without two teams. */
  away: Side | null;
  home: Side | null;
}

export interface ScoreboardData {
  server: string;
  cards: Card[];
  /** More games matched than were asked for. */
  more: number;
}

/**
 * Team logos load in the browser straight from the sports sites Riskwatch gets its schedules
 * from. Any other host could be the IPTV provider's, which Riskwatch never lets a browser
 * contact, so those are dropped.
 */
const LOGO_HOSTS = ['espncdn.com', 'thesportsdb.com'];

export function teamLogo(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const known = LOGO_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
    return u.protocol === 'https:' && known ? u.href : null;
  } catch {
    return null;
  }
}

export type Colors = Map<number, string>;

export function toCard(e: SportsEvent, game: Game, colors: Colors, logos: boolean): Card {
  if (!e.away || !e.home) return { ...game, away: null, home: null };
  const away = Number(e.away_score);
  const home = Number(e.home_score);
  const side = (t: TeamRef, score: string, ahead: boolean): Side => {
    const color = colors.get(t.id) ?? '';
    return {
      name: t.short_name || t.name,
      abbreviation: t.abbreviation || (t.short_name || t.name).slice(0, 3).toUpperCase(),
      logo: logos ? teamLogo(t.logo_url) : null,
      color: /^[0-9a-f]{6}$/i.test(color) ? `#${color}` : null,
      // toGame decides whether scores may show at all.
      score: game.score === null ? null : score,
      leading: game.score !== null && ahead,
    };
  };
  return {
    ...game,
    away: side(e.away, e.away_score, away > home),
    home: side(e.home, e.home_score, home > away),
  };
}

// ---- Now watching ----------------------------------------------------------------------

/** The live games, and which of them (by index) each channel and provider stream shows. */
export interface OnAir {
  events: SportsEvent[];
  on: Record<string, number>;
}

export interface WatchingData {
  server: string;
  admin: boolean;
  viewers: number;
  channels: {
    name: string;
    /** The game on the channel, when the schedule knows it. */
    game: Card | null;
    /** "1080p60", or empty when Riskwatch hasn't measured the stream. */
    quality: string;
    watchUrl: string | null;
    viewers: { name: string | null; device: string; startedAt: string }[];
  }[];
}

export function onAir(events: SportsEvent[], now: number): OnAir {
  const out: OnAir = { events: [], on: {} };
  for (const e of events) {
    if (e.removed || !isLive(e, now)) continue;
    const n = out.events.length;
    for (const s of e.streams) out.on[`s${s.stream_id}`] = n;
    for (const c of e.channels) if (c.kind === 'event') out.on[`c${c.channel_id}`] = n;
    // Kept without them: a game can have dozens of streams.
    out.events.push({ ...e, streams: [], channels: [] });
  }
  return out;
}

/** The game a relay shows, when the schedule knows it. */
export function gameOn(live: OnAir, s: Pick<ActiveStream, 'channel_id' | 'stream_id'>) {
  const n = live.on[`c${s.channel_id}`] ?? live.on[`s${s.stream_id}`];
  return n === undefined ? null : (live.events[n] ?? null);
}

/** Channels people watch, busiest first. Relays that only background checks read are left out. */
export function watching(
  server: Server,
  streams: ActiveStream[],
  gameOf: (s: ActiveStream) => Card | null,
  quality: Record<string, string>,
  showNames: boolean,
): WatchingData {
  const byChannel = new Map<number, WatchingData['channels'][number]>();
  for (const s of streams) {
    if (!s.viewers.length) continue;
    // A channel has one relay per transcoding preset: show it once.
    let c = byChannel.get(s.channel_id);
    if (!c) {
      c = {
        name: s.channel_name,
        game: gameOf(s),
        quality: s.preset ? '' : (quality[s.stream_id] ?? ''),
        // Negative ids are single feeds of a game, which have no player page.
        watchUrl: s.channel_id > 0 ? `${server.links}/watch/${s.channel_id}` : null,
        viewers: [],
      };
      byChannel.set(s.channel_id, c);
    } else if (!c.quality && !s.preset) c.quality = quality[s.stream_id] ?? '';
    for (const v of s.viewers)
      c.viewers.push({
        name: showNames ? v.username : null,
        device: v.device,
        startedAt: v.started_at,
      });
  }
  const channels = [...byChannel.values()];
  for (const c of channels) c.viewers.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  channels.sort((a, b) => b.viewers.length - a.viewers.length || a.name.localeCompare(b.name));
  return {
    server: hostOf(server.url),
    admin: true,
    viewers: channels.reduce((n, c) => n + c.viewers.length, 0),
    channels,
  };
}

// ---- Player ----------------------------------------------------------------------------

/** Something Riskwatch's player can play: a channel, or one provider feed of a game. */
export interface Playable {
  kind: 'channel' | 'stream';
  id: number;
  /** "Main", "Away", "ESPN": which one of a game's it is. */
  label: string;
  /** What it is on its own, for the bar above the picture. */
  title: string;
}

export interface PlayerGame {
  id: number;
  title: string;
  league: string;
  live: boolean;
  detail: string;
  start: string;
  waiting: boolean;
  /** The best one first; never empty. */
  ways: Playable[];
}

export interface PlayerData {
  server: string;
  /** Where the browser opens Riskwatch. */
  url: string;
  /**
   * The sites Riskwatch lets show its player (its RISKWATCH_EMBED_ORIGINS). Null when it lets
   * none: not set, or a Riskwatch from before the player page.
   */
  allowed: string[] | null;
  games: PlayerGame[];
}

/** What the picker's search finds (`context.load`). */
export interface PlayerChannels {
  channels: { id: number; name: string; number: number | null }[];
}

/** The origins in a `frame-ancestors` policy, which only Riskwatch's player pages have. */
export function frameOrigins(csp: string | undefined): string[] | null {
  const rule = /(?:^|;)\s*frame-ancestors\s+([^;]*)/i.exec(csp ?? '');
  const list = (rule?.[1] ?? '').split(/\s+/).filter((s) => /^https?:\/\//i.test(s));
  return list.length ? list : null;
}

/** Everything that carries a game: its own channels, guide channels, then provider feeds. */
export function waysOf(e: SportsEvent): Playable[] {
  const name = title(e);
  const rank = (c: WatchChannel) => (c.kind === 'event' ? (c.feed ? 1 : 0) : 2);
  const channels = [...e.channels].sort((a, b) => rank(a) - rank(b));
  const feeds = [...e.streams].sort((a, b) => Number(!!a.alternate) - Number(!!b.alternate));
  return [
    ...channels.map((c): Playable => {
      const label = c.kind === 'event' ? c.feed || 'Main' : c.name;
      const id = c.channel_id;
      return { kind: 'channel', id, label, title: label === 'Main' ? name : `${name} · ${label}` };
    }),
    ...feeds.map((s): Playable => {
      const label = s.feed || (s.alternate ? 'Alternate view' : s.provider_name || 'Provider feed');
      return { kind: 'stream', id: s.stream_id, label, title: `${name} · ${label}` };
    }),
  ];
}

/** Channels are often on air with the pregame show about this early. */
const SOON_MS = 30 * 60_000;

/** The games to pick from: live, then starting within half an hour. */
export function playerGames(events: SportsEvent[], now: number): PlayerGame[] {
  const out: PlayerGame[] = [];
  for (const e of events) {
    if (e.removed) continue;
    const live = isLive(e, now);
    const start = Date.parse(e.start_at);
    const soon = e.status === 'scheduled' && !e.time_tbd && start > now && start <= now + SOON_MS;
    const ways = live || soon ? waysOf(e) : [];
    if (!ways.length) continue;
    const own = e.channels.filter((c) => c.kind === 'event');
    out.push({
      id: e.id,
      title: title(e),
      league: e.league_abbreviation || e.league_name,
      live,
      detail: live ? e.status_detail : '',
      start: e.start_at,
      waiting: own.length > 0 && own.every((c) => c.waiting),
      ways,
    });
  }
  return out.sort(
    (a, b) =>
      Number(b.live) - Number(a.live) ||
      a.start.localeCompare(b.start) ||
      a.title.localeCompare(b.title),
  );
}
