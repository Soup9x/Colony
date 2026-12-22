import type { Json, Sdk, WidgetIntegration } from '@colony/sdk';

/**
 * One small client per service. Each turns the service's own answer into the few fields a
 * widget shows; nothing here keeps state. Answers are read defensively: these are other
 * people's APIs, and a field that is missing or of another type must not break a widget.
 */

export type Service =
  'plex' | 'jellyfin' | 'tautulli' | 'sonarr' | 'radarr' | 'prowlarr' | 'overseerr';

export const SERVICE_NAMES: Record<Service, string> = {
  plex: 'Plex',
  jellyfin: 'Jellyfin',
  tautulli: 'Tautulli',
  sonarr: 'Sonarr',
  radarr: 'Radarr',
  prowlarr: 'Prowlarr',
  overseerr: 'Overseerr',
};

export interface Conn {
  service: Service;
  /** Without a trailing slash; may have a path (a URL base behind a reverse proxy). */
  base: string;
  key: string;
  /** PEM: a CA or self-signed certificate to trust besides the public ones. */
  caCert?: string;
}

/** A problem worth showing as it is (the widget's error line, an integration's reason). */
export class MediaError extends Error {}

export function connOf(
  service: Service,
  config: Record<string, Json>,
  secrets: Record<string, string>,
): Conn {
  const url = typeof config.url === 'string' ? config.url.trim() : '';
  if (!/^https?:\/\//i.test(url)) throw new MediaError('The address must start with http(s)://.');
  const key = secrets.apiKey ?? '';
  if (!key) throw new MediaError('The API key is missing.');
  const caCert = typeof config.caCert === 'string' ? config.caCert.trim() : '';
  return { service, base: url.replace(/\/+$/, ''), key, ...(caCert ? { caCert } : {}) };
}

/** The connection of the integration a widget is bound to, if it is one of `allowed`. */
export function connFor(integration: WidgetIntegration | undefined, allowed: Service[]): Conn {
  const names = allowed.map((s) => SERVICE_NAMES[s]);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0];
  if (!integration) throw new MediaError(`Choose a ${list} integration in the widget settings.`);
  const service = integration.type.split('.').pop() as Service;
  if (!allowed.includes(service)) throw new MediaError(`This widget needs ${list}.`);
  return connOf(service, integration.config, integration.secrets);
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const clip = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const fraction = (part: number | null, whole: number | null): number | null =>
  part === null || !whole || whole <= 0 ? null : Math.min(1, Math.max(0, part / whole));
const pad2 = (n: number | null) => (n === null ? '?' : String(n).padStart(2, '0'));
const episodeCode = (season: unknown, episode: unknown) =>
  `S${pad2(num(season))}E${pad2(num(episode))}`;

function headers(c: Conn): Record<string, string> {
  const h: Record<string, string> = { accept: 'application/json' };
  if (c.service === 'plex') h['x-plex-token'] = c.key;
  else if (c.service === 'jellyfin') h.authorization = `MediaBrowser Token="${c.key}"`;
  else if (c.service !== 'tautulli') h['x-api-key'] = c.key;
  return h;
}

/** What to do about a certificate Colony refused; null when that wasn't the problem. */
function certificateProblem(c: Conn, message: string): string | null {
  const name = SERVICE_NAMES[c.service];
  if (/SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|CERT_UNTRUSTED/.test(message)) {
    return c.caCert
      ? `${name}'s certificate isn't the one you gave, or isn't signed by it. Paste it again under Certificate to trust.`
      : `Colony doesn't trust ${name}'s certificate. Edit the integration and paste the certificate under Certificate to trust.`;
  }
  if (/ALTNAME/.test(message)) {
    return `${name}'s certificate is for another name. Use the address the certificate was made for.`;
  }
  if (/CERT_HAS_EXPIRED|CERT_NOT_YET_VALID/.test(message)) {
    return `${name}'s certificate has expired, or isn't valid yet.`;
  }
  return null;
}

/** GET a JSON answer. `path` starts with a slash and never carries the key (errors name it). */
export async function get(sdk: Sdk, c: Conn, path: string, timeoutMs = 10_000): Promise<unknown> {
  const name = SERVICE_NAMES[c.service];
  // Tautulli takes its key as a parameter on every version; the header only on newer ones.
  const url =
    c.service === 'tautulli'
      ? `${c.base}${path}${path.includes('?') ? '&' : '?'}apikey=${encodeURIComponent(c.key)}`
      : `${c.base}${path}`;
  let res;
  try {
    res = await sdk.http.fetch(url, {
      headers: headers(c),
      timeoutMs,
      ...(c.caCert ? { caCert: c.caCert } : {}),
    });
  } catch (err) {
    const e = err as Error & { code?: string };
    if (e.code === 'ERR_PERMISSION') throw err;
    const certificate = certificateProblem(c, e.message);
    if (certificate) throw new MediaError(certificate);
    throw new MediaError(`${name} did not answer: ${clip(e.message.replace(c.key, '…'), 160)}`);
  }
  if (res.status === 401 || res.status === 403)
    throw new MediaError(`${name} refused the ${c.service === 'plex' ? 'token' : 'API key'}.`);
  if (!res.ok)
    throw new MediaError(`${name} answered HTTP ${res.status} for ${path.split('?')[0]}.`);
  try {
    return JSON.parse(res.body) as unknown;
  } catch {
    throw new MediaError(`${name} did not answer with JSON. Is the address right?`);
  }
}

// ── Health ─────────────────────────────────────────────────────────────────────────────────

/** What "Test connection" says: the server's own name and version. Throws when it fails. */
export async function identify(sdk: Sdk, c: Conn): Promise<string> {
  switch (c.service) {
    case 'plex': {
      const m = obj(obj(await get(sdk, c, '/')).MediaContainer);
      if (!m.machineIdentifier && !m.version) throw new MediaError('That is not a Plex server.');
      return [str(m.friendlyName) || 'Plex', str(m.version).split('-')[0]]
        .filter(Boolean)
        .join(' ');
    }
    case 'jellyfin': {
      const m = obj(await get(sdk, c, '/System/Info'));
      if (!m.Version) throw new MediaError('That is not a Jellyfin server.');
      return `${str(m.ServerName) || 'Jellyfin'} ${str(m.Version)}`;
    }
    case 'tautulli': {
      const r = obj(obj(await get(sdk, c, '/api/v2?cmd=get_tautulli_info')).response);
      if (r.result !== 'success')
        throw new MediaError(`Tautulli: ${str(r.message) || 'the API key was refused'}.`);
      return `Tautulli ${str(obj(r.data).tautulli_version)}`.trim();
    }
    case 'overseerr': {
      const m = obj(await get(sdk, c, '/api/v1/status'));
      await get(sdk, c, '/api/v1/request/count'); // the status is public: this checks the key
      return `Overseerr ${str(m.version)}`.trim();
    }
    default: {
      const api = c.service === 'prowlarr' ? 'v1' : 'v3';
      const m = obj(await get(sdk, c, `/api/${api}/system/status`));
      const app = str(m.appName);
      if (app && app.toLowerCase() !== c.service)
        throw new MediaError(`That address is ${app}, not ${SERVICE_NAMES[c.service]}.`);
      return `${app || SERVICE_NAMES[c.service]} ${str(m.version)}`.trim();
    }
  }
}

// ── Now playing ────────────────────────────────────────────────────────────────────────────

export interface Stream {
  title: string;
  /** "S02E05 · The episode", a year, an album. */
  subtitle: string;
  user: string;
  player: string;
  state: 'playing' | 'paused' | 'buffering';
  /** 0..1 */
  progress: number | null;
  /** The server converts the video for this player. */
  transcoding: boolean;
}

const stateOf = (s: string): Stream['state'] =>
  s === 'paused' ? 'paused' : s === 'buffering' ? 'buffering' : 'playing';

function titles(
  type: string,
  title: string,
  show: string,
  season: unknown,
  episode: unknown,
  year: unknown,
  artist = '',
): Pick<Stream, 'title' | 'subtitle'> {
  if (type === 'episode' && show)
    return { title: show, subtitle: `${episodeCode(season, episode)} · ${title}` };
  if (type === 'track' || type === 'audio') return { title, subtitle: artist || show };
  return { title, subtitle: str(year) };
}

export async function streams(sdk: Sdk, c: Conn): Promise<Stream[]> {
  if (c.service === 'plex') {
    const m = obj(obj(await get(sdk, c, '/status/sessions')).MediaContainer);
    return arr(m.Metadata).map((s) => {
      const player = obj(s.Player);
      const transcode = obj(s.TranscodeSession);
      return {
        ...titles(
          str(s.type),
          str(s.title),
          str(s.grandparentTitle),
          s.parentIndex,
          s.index,
          s.year,
          str(s.grandparentTitle),
        ),
        user: str(obj(s.User).title),
        player: str(player.title) || str(player.product),
        state: stateOf(str(player.state)),
        progress: fraction(num(s.viewOffset), num(s.duration)),
        transcoding: str(transcode.videoDecision) === 'transcode',
      };
    });
  }
  if (c.service === 'jellyfin') {
    const list = arr(await get(sdk, c, '/Sessions?activeWithinSeconds=960'));
    return list
      .filter((s) => s.NowPlayingItem)
      .map((s) => {
        const item = obj(s.NowPlayingItem);
        const play = obj(s.PlayState);
        return {
          ...titles(
            str(item.Type).toLowerCase(),
            str(item.Name),
            str(item.SeriesName),
            item.ParentIndexNumber,
            item.IndexNumber,
            item.ProductionYear,
            str(item.AlbumArtist) || str(item.Album),
          ),
          user: str(s.UserName),
          player: str(s.DeviceName) || str(s.Client),
          state: play.IsPaused === true ? 'paused' : 'playing',
          progress: fraction(num(play.PositionTicks), num(item.RunTimeTicks)),
          transcoding: str(play.PlayMethod) === 'Transcode',
        };
      });
  }
  const r = obj(obj(await get(sdk, c, '/api/v2?cmd=get_activity')).response);
  if (r.result !== 'success') throw new MediaError(`Tautulli: ${str(r.message) || 'no activity'}.`);
  return arr(obj(r.data).sessions).map((s) => {
    const percent = num(s.progress_percent);
    return {
      ...titles(
        str(s.media_type),
        str(s.title) || str(s.full_title),
        str(s.grandparent_title),
        s.parent_media_index,
        s.media_index,
        s.year,
        str(s.grandparent_title),
      ),
      user: str(s.friendly_name) || str(s.user),
      player: str(s.player) || str(s.product),
      state: stateOf(str(s.state)),
      progress: percent === null ? null : Math.min(1, Math.max(0, percent / 100)),
      transcoding: str(s.video_decision || s.transcode_decision) === 'transcode',
    };
  });
}

// ── Library ────────────────────────────────────────────────────────────────────────────────

export interface Count {
  label: string;
  count: number;
}

async function plexTotal(sdk: Sdk, c: Conn, key: string, type?: number): Promise<number | null> {
  const q = `X-Plex-Container-Start=0&X-Plex-Container-Size=0${type ? `&type=${type}` : ''}`;
  const m = obj(
    obj(await get(sdk, c, `/library/sections/${encodeURIComponent(key)}/all?${q}`)).MediaContainer,
  );
  return num(m.totalSize) ?? num(m.size);
}

/** Totals over a server's libraries, biggest things first. Zeroes are left out. */
export async function library(sdk: Sdk, c: Conn): Promise<Count[]> {
  const totals = { Movies: 0, Series: 0, Episodes: 0, Artists: 0, Songs: 0 };
  if (c.service === 'jellyfin') {
    const m = obj(await get(sdk, c, '/Items/Counts'));
    totals.Movies = num(m.MovieCount) ?? 0;
    totals.Series = num(m.SeriesCount) ?? 0;
    totals.Episodes = num(m.EpisodeCount) ?? 0;
    totals.Artists = num(m.ArtistCount) ?? 0;
    totals.Songs = num(m.SongCount) ?? 0;
  } else {
    const m = obj(obj(await get(sdk, c, '/library/sections')).MediaContainer);
    // A handful of requests per library: cap it for servers with very many.
    for (const d of arr(m.Directory).slice(0, 20)) {
      const key = str(d.key);
      const type = str(d.type);
      if (!key) continue;
      if (type === 'movie') totals.Movies += (await plexTotal(sdk, c, key)) ?? 0;
      else if (type === 'show') {
        totals.Series += (await plexTotal(sdk, c, key)) ?? 0;
        totals.Episodes += (await plexTotal(sdk, c, key, 4)) ?? 0;
      } else if (type === 'artist') {
        totals.Artists += (await plexTotal(sdk, c, key)) ?? 0;
        totals.Songs += (await plexTotal(sdk, c, key, 10)) ?? 0;
      }
    }
  }
  return Object.entries(totals)
    .filter(([, count]) => count > 0)
    .map(([label, count]) => ({ label, count }));
}

// ── Upcoming ───────────────────────────────────────────────────────────────────────────────

export interface Upcoming {
  title: string;
  subtitle: string;
  /** ISO time. */
  at: string;
  /** Already downloaded. */
  have: boolean;
}

export async function upcoming(
  sdk: Sdk,
  c: Conn,
  days: number,
  now = Date.now(),
): Promise<Upcoming[]> {
  // From the start of today (UTC), so what aired this morning is still on the list.
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + (days + 1) * 86400_000);
  const range = `start=${start.toISOString()}&end=${end.toISOString()}`;
  const out: Upcoming[] = [];
  if (c.service === 'sonarr') {
    for (const e of arr(await get(sdk, c, `/api/v3/calendar?${range}&includeSeries=true`))) {
      const at = str(e.airDateUtc);
      if (!at) continue;
      out.push({
        title: str(obj(e.series).title) || 'Unknown series',
        subtitle: `${episodeCode(e.seasonNumber, e.episodeNumber)} · ${str(e.title)}`,
        at,
        have: e.hasFile === true,
      });
    }
  } else {
    const kinds: [string, string][] = [
      ['digitalRelease', 'Digital'],
      ['physicalRelease', 'Physical'],
      ['inCinemas', 'In cinemas'],
    ];
    for (const m of arr(await get(sdk, c, `/api/v3/calendar?${range}`))) {
      // A movie has up to three dates; show the one that put it in this period.
      const hit = kinds
        .map(([field, label]) => ({ at: str(m[field]), label }))
        .filter(
          (k) => k.at && Date.parse(k.at) >= start.getTime() && Date.parse(k.at) < end.getTime(),
        )
        .sort((a, b) => a.at.localeCompare(b.at))[0];
      if (!hit) continue;
      out.push({
        title: str(m.title) || 'Unknown movie',
        subtitle: [hit.label, str(m.year)].filter(Boolean).join(' · '),
        at: hit.at,
        have: m.hasFile === true,
      });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at)).slice(0, 50);
}

// ── Downloads ──────────────────────────────────────────────────────────────────────────────

export interface Download {
  title: string;
  subtitle: string;
  /** 0..1 */
  progress: number | null;
  /** "01:23:45", as the service gives it. */
  timeLeft: string;
  status: string;
  /** Needs a look: the service flagged a warning or an error. */
  problem: string | null;
}

export async function queue(sdk: Sdk, c: Conn): Promise<{ total: number; items: Download[] }> {
  const include =
    c.service === 'sonarr' ? 'includeSeries=true&includeEpisode=true' : 'includeMovie=true';
  const page = obj(await get(sdk, c, `/api/v3/queue?page=1&pageSize=50&${include}`));
  const items = arr(page.records).map((r): Download => {
    const size = num(r.size);
    const left = num(r.sizeleft);
    const episode = obj(r.episode);
    const flagged = ['warning', 'error'].includes(str(r.trackedDownloadStatus).toLowerCase());
    const messages = arr(r.statusMessages)
      .flatMap((m) => (Array.isArray(m.messages) ? m.messages.map(str) : []))
      .filter(Boolean);
    return {
      title:
        c.service === 'sonarr'
          ? str(obj(r.series).title) || str(r.title)
          : str(obj(r.movie).title) || str(r.title),
      subtitle:
        c.service === 'sonarr'
          ? episode.title
            ? `${episodeCode(episode.seasonNumber, episode.episodeNumber)} · ${str(episode.title)}`
            : ''
          : str(obj(r.movie).year),
      progress: fraction(size === null || left === null ? null : size - left, size),
      timeLeft: str(r.timeleft),
      status: str(r.status) || 'unknown',
      problem: flagged ? clip(str(r.errorMessage) || messages[0] || 'Needs attention', 200) : null,
    };
  });
  return { total: num(page.totalRecords) ?? items.length, items };
}

// ── Requests ───────────────────────────────────────────────────────────────────────────────

export interface Request {
  title: string;
  kind: 'movie' | 'tv';
  by: string;
  /** ISO time. */
  at: string;
}
export interface Requests {
  pending: number;
  processing: number;
  available: number;
  total: number;
  /** The pending ones, newest first. */
  items: Request[];
}

/** Overseerr's requests name a TMDB id, not a title; titles don't change, so remember them. */
const titleCache = new Map<string, string>();

async function requestTitle(sdk: Sdk, c: Conn, kind: 'movie' | 'tv', tmdbId: number | null) {
  if (tmdbId === null) return kind === 'movie' ? 'A movie' : 'A series';
  const id = `${c.base}|${kind}|${tmdbId}`;
  const known = titleCache.get(id);
  if (known) return known;
  try {
    const m = obj(await get(sdk, c, `/api/v1/${kind}/${tmdbId}`, 6000));
    const title = str(kind === 'movie' ? m.title : m.name) || `#${tmdbId}`;
    if (titleCache.size > 2000) titleCache.clear();
    titleCache.set(id, title);
    return title;
  } catch {
    return kind === 'movie' ? `Movie #${tmdbId}` : `Series #${tmdbId}`;
  }
}

export async function requests(sdk: Sdk, c: Conn): Promise<Requests> {
  const [count, page] = await Promise.all([
    get(sdk, c, '/api/v1/request/count').then(obj),
    get(sdk, c, '/api/v1/request?take=10&skip=0&filter=pending&sort=added').then(obj),
  ]);
  const items = await Promise.all(
    arr(page.results).map(async (r): Promise<Request> => {
      const media = obj(r.media);
      const kind = str(r.type) === 'tv' || str(media.mediaType) === 'tv' ? 'tv' : 'movie';
      const by = obj(r.requestedBy);
      return {
        title: await requestTitle(sdk, c, kind, num(media.tmdbId)),
        kind,
        by: str(by.displayName) || str(by.username) || str(by.plexUsername) || str(by.email),
        at: str(r.createdAt),
      };
    }),
  );
  return {
    pending: num(count.pending) ?? items.length,
    processing: num(count.processing) ?? 0,
    available: num(count.available) ?? 0,
    total: num(count.total) ?? 0,
    items,
  };
}

// ── Indexers ───────────────────────────────────────────────────────────────────────────────

export interface Indexer {
  name: string;
  /** ok, failing (Prowlarr stopped using it for now) or off (disabled by you). */
  state: 'ok' | 'failing' | 'off';
  /** ISO time until which Prowlarr leaves it alone. */
  until: string | null;
  queries: number | null;
  grabs: number | null;
  responseMs: number | null;
}

export async function indexers(sdk: Sdk, c: Conn, now = Date.now()): Promise<Indexer[]> {
  const [list, status, stats] = await Promise.all([
    get(sdk, c, '/api/v1/indexer').then(arr),
    get(sdk, c, '/api/v1/indexerstatus').then(arr, () => []),
    // Statistics are a bonus: an older Prowlarr or a slow one doesn't take the list down.
    get(sdk, c, '/api/v1/indexerstats').then(
      (s) => arr(obj(s).indexers),
      () => [],
    ),
  ]);
  const blocked = new Map(status.map((s) => [num(s.indexerId), str(s.disabledTill)]));
  const stat = new Map(stats.map((s) => [num(s.indexerId), s]));
  const rank = { failing: 0, ok: 1, off: 2 };
  return list
    .map((i): Indexer => {
      const id = num(i.id);
      const until = blocked.get(id) ?? '';
      const failing = !!until && Date.parse(until) > now;
      const s = obj(stat.get(id));
      const ms = num(s.averageResponseTime);
      return {
        name: str(i.name) || `#${id}`,
        state: i.enable === false ? 'off' : failing ? 'failing' : 'ok',
        until: failing ? until : null,
        queries: num(s.numberOfQueries),
        grabs: num(s.numberOfGrabs),
        responseMs: ms === null ? null : Math.round(ms),
      };
    })
    .sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name));
}
