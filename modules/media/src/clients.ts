import type { HttpRequest, HttpResponse, Json, Sdk, WidgetIntegration } from '@colony/sdk';

/**
 * One small client per service. Each turns the service's own answer into the few fields a
 * widget shows; nothing here keeps state. Answers are read defensively: these are other
 * people's APIs, and a field that is missing or of another type must not break a widget.
 */

export type Service =
  | 'plex'
  | 'jellyfin'
  | 'tautulli'
  | 'tracearr'
  | 'sonarr'
  | 'radarr'
  | 'prowlarr'
  | 'overseerr'
  | 'qbittorrent';

export const SERVICE_NAMES: Record<Service, string> = {
  plex: 'Plex',
  jellyfin: 'Jellyfin',
  tautulli: 'Tautulli',
  tracearr: 'Tracearr',
  sonarr: 'Sonarr',
  radarr: 'Radarr',
  prowlarr: 'Prowlarr',
  overseerr: 'Seerr',
  qbittorrent: 'qBittorrent',
};

export interface Conn {
  service: Service;
  /** Without a trailing slash; may have a path (a URL base behind a reverse proxy). */
  base: string;
  key: string;
  /** qBittorrent only; without one, `key` is an API key. */
  user?: string;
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
  const user = typeof config.username === 'string' ? config.username.trim() : '';
  const caCert = typeof config.caCert === 'string' ? config.caCert.trim() : '';
  return {
    service,
    base: url.replace(/\/+$/, ''),
    key,
    ...(user ? { user } : {}),
    ...(caCert ? { caCert } : {}),
  };
}

/** The connection of the integration a widget is bound to, if it is one of `allowed`. */
export function connFor(integration: WidgetIntegration | undefined, allowed: Service[]): Conn {
  const list = serviceList(allowed);
  if (!integration) throw new MediaError(`Choose a ${list} integration in the widget settings.`);
  const service = integration.type.split('.').pop() as Service;
  if (!allowed.includes(service)) throw new MediaError(`This widget needs ${list}.`);
  return connOf(service, integration.config, integration.secrets);
}

export function serviceList(services: Service[]): string {
  const names = services.map((s) => SERVICE_NAMES[s]);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0]!;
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
  else if (c.service === 'tracearr') h.authorization = `Bearer ${c.key}`;
  else if (c.service === 'qbittorrent') {
    if (usesApiKey(c)) h.authorization = `Bearer ${c.key}`;
  } else if (c.service !== 'tautulli') h['x-api-key'] = c.key;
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

/**
 * Colony lets a module make 5 requests per second (20 at once after a pause) with 10 under
 * way, and refuses more. A board of these widgets asks for more than that when it opens, so
 * requests take turns, a little below those limits.
 */
const PACE = { burst: 15, everyMs: 220, concurrent: 6 };
/** Pictures have a count of their own: 10 per second, 40 at once after a pause. */
const ART_PACE = { burst: 35, everyMs: 110, concurrent: 4 };
interface Turns {
  /** When the next request may start, if the burst were used up. */
  next: number;
  busy: number;
  waiting: (() => void)[];
}
const turnsOf = new WeakMap<Sdk, Turns>();
const artTurnsOf = new WeakMap<Sdk, Turns>();

async function inTurn<T>(sdk: Sdk, art: boolean, run: () => Promise<T>): Promise<T> {
  const pace = art ? ART_PACE : PACE;
  const turns = art ? artTurnsOf : turnsOf;
  let t = turns.get(sdk);
  if (!t) turns.set(sdk, (t = { next: 0, busy: 0, waiting: [] }));
  // Whoever finishes hands its place on, so `busy` stays as it is then.
  if (t.busy >= pace.concurrent) await new Promise<void>((go) => t.waiting.push(go));
  else t.busy++;
  try {
    const now = Date.now();
    t.next = Math.max(t.next, now - pace.burst * pace.everyMs) + pace.everyMs;
    if (t.next > now) await new Promise((r) => setTimeout(r, t.next - now));
    return await run();
  } finally {
    const next = t.waiting.shift();
    if (next) next();
    else t.busy--;
  }
}

/** One request. `path` starts with a slash and never carries the key (errors name it). */
async function send(
  sdk: Sdk,
  c: Conn,
  path: string,
  init: HttpRequest = {},
): Promise<HttpResponse> {
  const name = SERVICE_NAMES[c.service];
  // Tautulli takes its key as a parameter on every version; the header only on newer ones.
  const url =
    c.service === 'tautulli'
      ? `${c.base}${path}${path.includes('?') ? '&' : '?'}apikey=${encodeURIComponent(c.key)}`
      : `${c.base}${path}`;
  try {
    return await inTurn(sdk, init.encoding !== undefined, () =>
      sdk.http.fetch(url, {
        timeoutMs: 10_000,
        ...init,
        headers: { ...headers(c), ...init.headers },
        ...(c.caCert ? { caCert: c.caCert } : {}),
      }),
    );
  } catch (err) {
    const e = err as Error & { code?: string };
    if (e.code === 'ERR_PERMISSION') throw err;
    const certificate = certificateProblem(c, e.message);
    if (certificate) throw new MediaError(certificate);
    throw new MediaError(`${name} did not answer: ${clip(e.message.replace(c.key, '…'), 160)}`);
  }
}

/** GET a JSON answer. */
export async function get(sdk: Sdk, c: Conn, path: string, timeoutMs = 10_000): Promise<unknown> {
  return parse(c, path, await send(sdk, c, path, { timeoutMs }));
}

function parse(c: Conn, path: string, res: HttpResponse): unknown {
  const name = SERVICE_NAMES[c.service];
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

/** A picture's address, only when any browser can load it: https and on the internet. */
const picture = (v: unknown): string | null => {
  const s = str(v);
  return /^https:\/\/[^\s"'<>\\]{4,500}$/i.test(s) ? s : null;
};

/** Sonarr's and Radarr's poster of a series or movie, from the site they got it from. */
function poster(images: unknown): string | null {
  const url = picture(arr(images).find((i) => str(i.coverType) === 'poster')?.remoteUrl);
  // TMDB serves any size; the original is megabytes.
  return url?.replace(/^(https:\/\/image\.tmdb\.org\/t\/p\/)original\//, '$1w185/') ?? null;
}

/** The wide picture of a series or movie, for behind its text. */
function fanart(images: unknown): string | null {
  const url = picture(arr(images).find((i) => str(i.coverType) === 'fanart')?.remoteUrl);
  return url?.replace(/^(https:\/\/image\.tmdb\.org\/t\/p\/)original\//, '$1w780/') ?? null;
}

const tmdbPicture = (path: unknown, size: string): string | null =>
  /^\/[\w.-]{3,100}$/.test(str(path)) ? `https://image.tmdb.org/t/p/${size}${str(path)}` : null;

// ── Artwork of the media server ─────────────────────────────────────────────────────────────

/** Where a picture is: a path on the service, without the key. */
export interface Art {
  poster: string | null;
  backdrop: string | null;
}

/**
 * Pictures travel inside the widget's data, to every open board on each refresh. So they are
 * asked for small, and one that comes back large is left out.
 */
const MAX_ART_BYTES = 90_000;
const ART_TYPES = /^image\/(jpeg|png|webp)$/;
const ART_TTL_MS = 6 * 3600_000;
const ART_RETRY_MS = 5 * 60_000;
const ART_KEPT = 150;
/** How long a widget waits for its pictures. Late ones are there on the next refresh. */
const ART_WAIT_MS = 5000;

const artCache = new Map<string, { until: number; data: Promise<string | null> }>();

/**
 * A picture as a `data:` address, or null. The browser can't load it from the media server
 * itself: that needs the key, and often the server is on plain http or out of its reach.
 */
export function artwork(sdk: Sdk, c: Conn, path: string | null): Promise<string | null> {
  if (!path) return Promise.resolve(null);
  const id = JSON.stringify([c.service, c.base, c.key, path]);
  const hit = artCache.get(id);
  if (hit && hit.until > Date.now()) return hit.data;
  artCache.delete(id);
  // The oldest goes first.
  if (artCache.size >= ART_KEPT) artCache.delete(artCache.keys().next().value!);
  const entry = { until: Date.now() + ART_TTL_MS, data: loadArt(sdk, c, path) };
  artCache.set(id, entry);
  void entry.data.then((d) => {
    if (!d) entry.until = Date.now() + ART_RETRY_MS;
  });
  return entry.data;
}

async function loadArt(sdk: Sdk, c: Conn, path: string): Promise<string | null> {
  try {
    const res = await send(sdk, c, path, { encoding: 'base64', headers: { accept: 'image/*' } });
    const type = (res.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (!res.ok || !ART_TYPES.test(type) || !res.body) return null;
    if (res.body.length * 0.75 > MAX_ART_BYTES || !/^[A-Za-z0-9+/]+=*$/.test(res.body)) return null;
    return `data:${type};base64,${res.body}`;
  } catch {
    return null; // a picture is a bonus
  }
}

const NO_ART: Art = { poster: null, backdrop: null };

/** Load the pictures of a few things at once; those that take too long are null for now. */
export async function withArt<T extends { art: Art }>(
  sdk: Sdk,
  c: Conn,
  items: T[],
  take: number,
): Promise<(Omit<T, 'art'> & Art)[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(r, ART_WAIT_MS, null)));
  const load = (path: string | null) => Promise.race([artwork(sdk, c, path), late]);
  try {
    return await Promise.all(
      items.map(async ({ art, ...rest }, n) => {
        const [poster, backdrop] =
          n < take ? await Promise.all([load(art.poster), load(art.backdrop)]) : [null, null];
        return { ...rest, poster, backdrop };
      }),
    );
  } finally {
    clearTimeout(timer);
  }
}

/** The same for things that show a poster only. */
export async function withPosters<T extends { art: Art }>(
  sdk: Sdk,
  c: Conn,
  items: T[],
  take: number,
): Promise<(Omit<T, 'art'> & Pick<Art, 'poster'>)[]> {
  const bare = items.map((i) => ({ art: { ...i.art, backdrop: null } }));
  const loaded = await withArt(sdk, c, bare, take);
  return items.map(({ art: _art, ...rest }, n) => ({ ...rest, poster: loaded[n]!.poster }));
}

const POSTER = { width: 160, height: 240 };
const COVER = { width: 200, height: 200 };
const BACKDROP = { width: 400, height: 225 };
type Box = { width: number; height: number };

/** Plex (and Tautulli, which passes it on) resizes a picture given by its own path. */
function plexArt(c: Conn, image: unknown, { width, height }: Box): string | null {
  const path = str(image);
  if (!/^\/library\/[\w/.:-]{1,300}$/.test(path)) return null;
  const size = `width=${width}&height=${height}`;
  return c.service === 'tautulli'
    ? `/api/v2?cmd=pms_image_proxy&img=${encodeURIComponent(path)}&${size}&img_format=jpg`
    : `/photo/:/transcode?${size}&minSize=1&upscale=1&url=${encodeURIComponent(path)}`;
}

/** An episode's own picture is a still: its series' poster is the one people know. */
function plexArts(c: Conn, s: Obj, names: { show: string; album: string }): Art {
  const music = str(s.type || s.media_type) === 'track';
  const poster = music
    ? s[names.album] || s[names.show] || s.thumb
    : s[names.show] || s[names.album] || s.thumb;
  return {
    poster: plexArt(c, poster, music ? COVER : POSTER),
    backdrop: plexArt(c, s.art, BACKDROP),
  };
}

function jellyfinArt(item: Obj): Art {
  const image = (id: unknown, kind: string, { width, height }: Box) =>
    /^[\w-]{1,64}$/.test(str(id))
      ? `/Items/${str(id)}/Images/${kind}?fillWidth=${width}&fillHeight=${height}&quality=80&format=Jpg`
      : null;
  const music = str(item.Type) === 'Audio';
  const poster = item.SeriesPrimaryImageTag
    ? item.SeriesId
    : music && item.AlbumPrimaryImageTag
      ? item.AlbumId
      : obj(item.ImageTags).Primary
        ? item.Id
        : null;
  const own = Array.isArray(item.BackdropImageTags) && item.BackdropImageTags.length > 0;
  return {
    poster: image(poster, 'Primary', music ? COVER : POSTER),
    backdrop: image(own ? item.Id : item.ParentBackdropItemId, 'Backdrop', BACKDROP),
  };
}

/** Tracearr gives an address of its own. Only one on the integration's server is asked. */
function tracearrArt(c: Conn, s: Obj): Art {
  if (!str(s.posterUrl)) return NO_ART;
  try {
    const base = new URL(c.base);
    const url = new URL(str(s.posterUrl), `${c.base}/`);
    if (url.origin !== base.origin) return NO_ART;
    const prefix = base.pathname.replace(/\/+$/, '');
    const path = url.pathname.startsWith(`${prefix}/`)
      ? url.pathname.slice(prefix.length)
      : url.pathname;
    return { poster: `${path}${url.search}`, backdrop: null };
  } catch {
    return NO_ART;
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
    case 'tracearr': {
      const m = obj(await get(sdk, c, '/api/v1/public/health'));
      if (!m.version || !Array.isArray(m.servers)) throw new MediaError('That is not Tracearr.');
      const offline = arr(m.servers)
        .filter((s) => s.online === false)
        .map((s) => str(s.name));
      const version = `Tracearr ${str(m.version)}`;
      return clip(offline.length ? `${version}; it can't reach ${offline.join(', ')}` : version);
    }
    case 'overseerr': {
      const m = obj(await get(sdk, c, '/api/v1/status'));
      await get(sdk, c, '/api/v1/request/count'); // the status is public: this checks the key
      return `Seerr ${str(m.version)}`.trim();
    }
    case 'qbittorrent': {
      const version = (await qbGet(sdk, c, '/api/v2/app/version')).body.trim();
      if (!/^v?\d[\w.+-]{0,30}$/.test(version)) throw new MediaError('That is not qBittorrent.');
      return `qBittorrent ${version}`;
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
  kind: 'video' | 'music';
  user: string;
  player: string;
  state: 'playing' | 'paused' | 'buffering';
  /** 0..1 */
  progress: number | null;
  /** Seconds until it ends. */
  left: number | null;
  /** `data:` addresses. */
  poster: string | null;
  backdrop: string | null;
  /** The server converts the video for this player. */
  transcoding: boolean;
  /** The media server, when streams of several are listed together (Tracearr). */
  from?: string;
}

/** A stream whose pictures aren't loaded yet. */
export type Playing = Omit<Stream, keyof Art> & { art: Art };

const kindOf = (type: string): Stream['kind'] =>
  type === 'track' || type === 'audio' ? 'music' : 'video';
/** Seconds between two times in units of 1/`perSecond` s. */
const leftOf = (at: number | null, end: number | null, perSecond: number): number | null =>
  at === null || !end || end < at ? null : Math.round((end - at) / perSecond);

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

export async function streams(sdk: Sdk, c: Conn): Promise<Playing[]> {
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
        kind: kindOf(str(s.type)),
        user: str(obj(s.User).title),
        player: str(player.title) || str(player.product),
        state: stateOf(str(player.state)),
        progress: fraction(num(s.viewOffset), num(s.duration)),
        left: leftOf(num(s.viewOffset), num(s.duration), 1000),
        art: plexArts(c, s, { show: 'grandparentThumb', album: 'parentThumb' }),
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
          kind: kindOf(str(item.Type).toLowerCase()),
          user: str(s.UserName),
          player: str(s.DeviceName) || str(s.Client),
          state: play.IsPaused === true ? 'paused' : 'playing',
          progress: fraction(num(play.PositionTicks), num(item.RunTimeTicks)),
          left: leftOf(num(play.PositionTicks), num(item.RunTimeTicks), 10_000_000),
          art: jellyfinArt(item),
          transcoding: str(play.PlayMethod) === 'Transcode',
        };
      });
  }
  if (c.service === 'tracearr') {
    const list = arr(obj(await get(sdk, c, '/api/v1/public/streams')).data);
    const several = new Set(list.map((s) => str(s.serverId))).size > 1;
    return list.map((s) => ({
      ...tracearrTitles(s),
      kind: kindOf(str(s.mediaType)),
      user: str(s.username),
      player: tracearrPlayer(s),
      state: stateOf(str(s.state)),
      progress: fraction(num(s.progressMs), num(s.durationMs)),
      left: leftOf(num(s.progressMs), num(s.durationMs), 1000),
      art: tracearrArt(c, s),
      transcoding: str(s.videoDecision) === 'transcode',
      ...(several ? { from: str(s.serverName) } : {}),
    }));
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
      kind: kindOf(str(s.media_type)),
      user: str(s.friendly_name) || str(s.user),
      player: str(s.player) || str(s.product),
      state: stateOf(str(s.state)),
      progress: percent === null ? null : Math.min(1, Math.max(0, percent / 100)),
      left: leftOf(num(s.view_offset), num(s.duration), 1000),
      art: plexArts(c, s, { show: 'grandparent_thumb', album: 'parent_thumb' }),
      transcoding: str(s.video_decision || s.transcode_decision) === 'transcode',
    };
  });
}

// ── Tracearr ───────────────────────────────────────────────────────────────────────────────

// Its public API, version 1: every Tracearr has it, also those that have version 2 as well.

const tracearrTitles = (s: Obj) =>
  titles(
    str(s.mediaType),
    str(s.mediaTitle) || 'Unknown title',
    str(s.showTitle),
    s.seasonNumber,
    s.episodeNumber,
    s.year,
    str(s.artistName),
  );
const tracearrPlayer = (s: Obj) => str(s.player) || str(s.device) || str(s.product);

export interface Play {
  title: string;
  subtitle: string;
  kind: Stream['kind'];
  poster: string | null;
  user: string;
  player: string;
  /** The media server. */
  from: string;
  /** ISO time: when it stopped, or when it started while it is still on. */
  at: string;
  playing: boolean;
  /** Tracearr counts it as watched (85% or more). */
  watched: boolean;
  /** How far they got, 0..1 */
  progress: number | null;
}
/** One whose poster isn't loaded yet. */
type Played = Omit<Play, 'poster'> & { art: Art };
export interface Today {
  plays: number;
  hours: number;
  users: number;
}

const TRACEARR_ITEMS = 20;

export async function plays(sdk: Sdk, c: Conn): Promise<Played[]> {
  const page = obj(await get(sdk, c, `/api/v1/public/history?page=1&pageSize=${TRACEARR_ITEMS}`));
  return arr(page.data).map((s) => {
    const playing = !s.stoppedAt && str(s.state) !== 'stopped';
    return {
      ...tracearrTitles(s),
      kind: kindOf(str(s.mediaType)),
      art: tracearrArt(c, s),
      user: str(obj(s.user).username),
      player: tracearrPlayer(s),
      from: str(s.serverName),
      at: str(s.stoppedAt) || str(s.startedAt),
      playing,
      watched: s.watched === true,
      progress: fraction(num(s.progressMs), num(s.totalDurationMs)),
    };
  });
}

export async function today(sdk: Sdk, c: Conn, timezone: string): Promise<Today> {
  const m = obj(
    await get(sdk, c, `/api/v1/public/stats/today?timezone=${encodeURIComponent(timezone)}`),
  );
  return {
    plays: num(m.todayPlays) ?? 0,
    hours: num(m.watchTimeHours) ?? 0,
    users: num(m.activeUsersToday) ?? 0,
  };
}

export interface Ranked {
  name: string;
  /** A movie's year. */
  detail: string;
  plays: number;
  /** How many different people; null when that isn't known. */
  people: number | null;
  hours: number | null;
  poster: string | null;
}
/** One whose poster isn't loaded yet. */
type Counted = Omit<Ranked, 'poster'> & { art: Art };
export interface Popular {
  movies: Counted[];
  shows: Counted[];
  people: Counted[];
  /** What it was watched on: "Apple TV", "Android". */
  devices: Counted[];
  /** Set when there were more plays than Colony asks for: only the latest so many count. */
  only: number | null;
}

const RANKED = 10;
/** Tracearr has no ready-made ranking, so its history is counted here, up to this many plays. */
const HISTORY_PAGES = 10;
const HISTORY_PAGE = 100;

export async function popular(
  sdk: Sdk,
  c: Conn,
  days: number,
  timezone: string,
  now = Date.now(),
): Promise<Popular> {
  return c.service === 'tautulli'
    ? tautulliPopular(sdk, c, days)
    : tracearrPopular(sdk, c, days, timezone, now);
}

async function tautulliPopular(sdk: Sdk, c: Conn, days: number): Promise<Popular> {
  const r = obj(
    obj(await get(sdk, c, `/api/v2?cmd=get_home_stats&time_range=${days}&stats_count=${RANKED}`))
      .response,
  );
  if (r.result !== 'success')
    throw new MediaError(`Tautulli: ${str(r.message) || 'no statistics'}.`);
  const rows = (id: string) => arr(arr(r.data).find((s) => s.stat_id === id)?.rows);
  const ranked = (top: string, name: (row: Obj) => string, popularId = ''): Counted[] => {
    // Only the "popular" lists say how many people; a title may be missing there.
    const people = new Map(rows(popularId).map((p) => [str(p.rating_key), num(p.users_watched)]));
    return rows(top).map((row) => {
      const seconds = num(row.total_duration);
      return {
        name: name(row) || 'Unknown',
        detail: top === 'top_movies' ? str(row.year) : '',
        plays: num(row.total_plays) ?? 0,
        people: people.get(str(row.rating_key)) ?? null,
        hours: seconds === null ? null : seconds / 3600,
        art: {
          ...NO_ART,
          poster: popularId ? plexArt(c, row.grandparent_thumb || row.thumb, POSTER) : null,
        },
      };
    });
  };
  return {
    movies: ranked('top_movies', (x) => str(x.title), 'popular_movies'),
    shows: ranked('top_tv', (x) => str(x.title), 'popular_tv'),
    people: ranked('top_users', (x) => str(x.friendly_name) || str(x.user)),
    devices: ranked('top_platforms', (x) => str(x.platform)),
    only: null,
  };
}

async function tracearrPopular(
  sdk: Sdk,
  c: Conn,
  days: number,
  timezone: string,
  now: number,
): Promise<Popular> {
  const query = new URLSearchParams({
    pageSize: String(HISTORY_PAGE),
    startDate: new Date(now - days * 86400_000).toISOString(),
    timezone,
  }).toString();
  const page = async (n: number) =>
    obj(await get(sdk, c, `/api/v1/public/history?page=${n}&${query}`, 20_000));
  const first = await page(1);
  const total = num(obj(first.meta).total) ?? 0;
  const pages = Math.min(HISTORY_PAGES, Math.ceil(total / HISTORY_PAGE));
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, pages - 1) }, (_, n) => page(n + 2)),
  );

  interface Tally extends Counted {
    who: Set<string>;
    ms: number;
  }
  const tallies = {
    movies: new Map<string, Tally>(),
    shows: new Map<string, Tally>(),
    people: new Map<string, Tally>(),
    devices: new Map<string, Tally>(),
  };
  // A play that starts while the pages are read moves the others: count each once.
  const seen = new Set<string>();
  for (const s of [first, ...rest].flatMap((p) => arr(p.data))) {
    const id = str(s.id);
    if (id && seen.has(id)) continue;
    seen.add(id);
    const ms = num(s.durationMs);
    // Tracearr's own numbers leave out plays under two minutes too.
    if (ms !== null && ms < 120_000) continue;
    const user = obj(s.user);
    const who = str(user.id) || str(user.username);
    const count = (kind: keyof typeof tallies, key: string, name: string, more = {}) => {
      if (!key || !name) return;
      let t = tallies[kind].get(key);
      if (!t) {
        t = {
          name,
          detail: '',
          plays: 0,
          people: 0,
          hours: 0,
          art: NO_ART,
          who: new Set(),
          ms: 0,
        };
        tallies[kind].set(key, Object.assign(t, more));
      }
      t.plays++;
      t.ms += ms ?? 0;
      if (who) t.who.add(who);
    };
    const type = str(s.mediaType);
    const art = tracearrArt(c, s);
    // By title, not id: the same movie may be on several servers.
    if (type === 'movie') {
      const title = str(s.mediaTitle);
      const year = num(s.year) ? str(s.year) : '';
      count('movies', `${title.toLowerCase()}|${year}`, title, { detail: year, art });
    } else if (type === 'episode') {
      const show = str(s.showTitle);
      count('shows', show.toLowerCase(), show, { art });
    }
    count('people', who, str(user.username));
    const device = str(s.platform) || str(s.product) || str(s.device);
    count('devices', device.toLowerCase(), device);
  }
  const top = (kind: keyof typeof tallies): Counted[] =>
    [...tallies[kind].values()]
      .sort((a, b) => b.plays - a.plays || b.who.size - a.who.size || b.ms - a.ms)
      .slice(0, RANKED)
      .map(({ who, ms, ...t }) => ({
        ...t,
        people: kind === 'people' ? null : who.size,
        hours: ms / 3600_000,
      }));
  return {
    movies: top('movies'),
    shows: top('shows'),
    people: top('people'),
    devices: top('devices'),
    only: total > HISTORY_PAGES * HISTORY_PAGE ? HISTORY_PAGES * HISTORY_PAGE : null,
  };
}

export interface Alert {
  rule: string;
  user: string;
  severity: 'low' | 'warning' | 'high';
  /** Someone has marked it as seen in Tracearr. */
  acknowledged: boolean;
  /** The media server. */
  from: string;
  /** ISO time. */
  at: string;
}

/** The latest rule violations. What exactly happened differs per rule and is left to Tracearr. */
export async function alerts(sdk: Sdk, c: Conn): Promise<Alert[]> {
  const page = obj(await get(sdk, c, '/api/v1/public/violations?page=1&pageSize=100'));
  return arr(page.data).map((v) => {
    const rule = obj(v.rule);
    const severity = str(v.severity);
    return {
      rule: clip(str(rule.name) || str(rule.type).replace(/_/g, ' ') || 'A rule', 120),
      user: str(obj(v.user).username),
      severity: severity === 'high' || severity === 'low' ? severity : 'warning',
      acknowledged: v.acknowledged === true,
      from: str(v.serverName),
      at: str(v.createdAt),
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

/** Something new in the library, a series once however many of its episodes are. */
export interface Recent {
  title: string;
  poster: string | null;
}

const RECENT = 10;

export async function recentlyAdded(sdk: Sdk, c: Conn): Promise<Recent[]> {
  const found: { title: string; art: Art }[] = [];
  if (c.service === 'jellyfin') {
    const q =
      'recursive=true&includeItemTypes=Movie,Episode&sortBy=DateCreated&sortOrder=Descending&limit=50&enableTotalRecordCount=false';
    for (const i of arr(obj(await get(sdk, c, `/Items?${q}`)).Items))
      found.push({ title: str(i.SeriesName) || str(i.Name), art: jellyfinArt(i) });
  } else {
    const q = 'X-Plex-Container-Start=0&X-Plex-Container-Size=50';
    const m = obj(obj(await get(sdk, c, `/library/recentlyAdded?${q}`)).MediaContainer);
    for (const i of arr(m.Metadata)) {
      // Seasons and episodes under their series' name.
      const title = str(i.grandparentTitle) || str(i.parentTitle) || str(i.title);
      found.push({
        title,
        art: plexArts(c, i, { show: 'grandparentThumb', album: 'parentThumb' }),
      });
    }
  }
  const seen = new Set<string>();
  const items = found
    .filter((i) => i.title && i.art.poster && !seen.has(i.title) && seen.add(i.title))
    .slice(0, RECENT);
  return withPosters(sdk, c, items, RECENT);
}

// ── Upcoming ───────────────────────────────────────────────────────────────────────────────

export interface Upcoming {
  title: string;
  subtitle: string;
  /** ISO time. */
  at: string;
  /** Already downloaded. */
  have: boolean;
  poster: string | null;
  backdrop: string | null;
}

const MOVIE_DATES: [string, string][] = [
  ['digitalRelease', 'Digital'],
  ['physicalRelease', 'Physical'],
  ['inCinemas', 'In cinemas'],
];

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
        poster: poster(obj(e.series).images),
        backdrop: fanart(obj(e.series).images),
      });
    }
  } else {
    for (const m of arr(await get(sdk, c, `/api/v3/calendar?${range}`))) {
      // A movie has up to three dates; show the one that put it in this period.
      const hit = MOVIE_DATES.map(([field, label]) => ({ at: str(m[field]), label }))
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
        poster: poster(m.images),
        backdrop: fanart(m.images),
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
  poster: string | null;
  backdrop: string | null;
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
      poster: poster(obj(c.service === 'sonarr' ? r.series : r.movie).images),
      backdrop: fanart(obj(c.service === 'sonarr' ? r.series : r.movie).images),
    };
  });
  return { total: num(page.totalRecords) ?? items.length, items };
}

// ── Missing ────────────────────────────────────────────────────────────────────────────────

export interface Missing {
  title: string;
  /** "S02E05 · The episode", or a movie's year. */
  subtitle: string;
  kind: 'movie' | 'episode';
  poster: string | null;
}

/** What is monitored but not there: movies by title, episodes with the latest first. */
export async function missing(
  sdk: Sdk,
  c: Conn,
  take: number,
): Promise<{ total: number; items: Missing[] }> {
  const tv = c.service === 'sonarr';
  const sort = tv
    ? 'sortKey=episodes.airDateUtc&sortDirection=descending&includeSeries=true'
    : 'sortKey=movieMetadata.sortTitle&sortDirection=ascending';
  const page = obj(
    await get(sdk, c, `/api/v3/wanted/missing?page=1&pageSize=${take}&monitored=true&${sort}`),
  );
  const items = arr(page.records).map((r): Missing => {
    const series = obj(r.series);
    return tv
      ? {
          title: str(series.title) || 'Unknown series',
          subtitle: `${episodeCode(r.seasonNumber, r.episodeNumber)} · ${str(r.title)}`,
          kind: 'episode',
          poster: poster(series.images),
        }
      : {
          title: str(r.title) || 'Unknown movie',
          subtitle: num(r.year) ? str(r.year) : '',
          kind: 'movie',
          poster: poster(r.images),
        };
  });
  return { total: num(page.totalRecords) ?? items.length, items };
}

// ── Release calendar ───────────────────────────────────────────────────────────────────────

export interface Release {
  title: string;
  subtitle: string;
  kind: 'movie' | 'episode';
  /** ISO time. A movie's is a date: midnight UTC. */
  at: string;
  have: boolean;
  poster: string | null;
}

/** Everything that comes out between two times. A movie is there once for each of its dates. */
export async function releases(sdk: Sdk, c: Conn, from: number, to: number): Promise<Release[]> {
  const range = `start=${new Date(from).toISOString()}&end=${new Date(to).toISOString()}`;
  if (c.service === 'sonarr') {
    return arr(await get(sdk, c, `/api/v3/calendar?${range}&includeSeries=true`))
      .filter((e) => !Number.isNaN(Date.parse(str(e.airDateUtc))))
      .map((e) => ({
        title: str(obj(e.series).title) || 'Unknown series',
        subtitle: `${episodeCode(e.seasonNumber, e.episodeNumber)} · ${str(e.title)}`,
        kind: 'episode',
        at: str(e.airDateUtc),
        have: e.hasFile === true,
        poster: poster(obj(e.series).images),
      }));
  }
  return arr(await get(sdk, c, `/api/v3/calendar?${range}`)).flatMap((m) =>
    MOVIE_DATES.flatMap(([field, label]): Release[] => {
      const at = Date.parse(str(m[field]));
      if (!(at >= from && at < to)) return [];
      return [
        {
          title: str(m.title) || 'Unknown movie',
          subtitle: label,
          kind: 'movie',
          at: str(m[field]),
          have: m.hasFile === true,
          poster: poster(m.images),
        },
      ];
    }),
  );
}

// ── Requests ───────────────────────────────────────────────────────────────────────────────

export interface Request {
  title: string;
  kind: 'movie' | 'tv';
  by: string;
  /** ISO time. */
  at: string;
  year: string;
  poster: string | null;
  /** A wide picture for behind the text. */
  backdrop: string | null;
  /** The requester's picture. */
  avatar: string | null;
  /** What was decided about the request. */
  status: 'pending' | 'approved' | 'declined' | 'failed' | 'completed';
  /** Whether it can be watched. */
  media: 'requested' | 'partial' | 'available' | 'deleted';
}
export interface Requests {
  pending: number;
  processing: number;
  available: number;
  total: number;
  /** The waiting ones first, then the latest. */
  items: Request[];
}

type Details = Pick<Request, 'title' | 'year' | 'poster' | 'backdrop'>;

/** Requests name a TMDB id, not a title; titles hardly change, so remember them. */
const detailsCache = new Map<string, Details>();

async function requestDetails(
  sdk: Sdk,
  c: Conn,
  kind: 'movie' | 'tv',
  tmdbId: number | null,
): Promise<Details> {
  const unknown = (title: string) => ({ title, year: '', poster: null, backdrop: null });
  if (tmdbId === null) return unknown(kind === 'movie' ? 'A movie' : 'A series');
  const id = `${c.base}|${kind}|${tmdbId}`;
  const known = detailsCache.get(id);
  if (known) return known;
  try {
    const m = obj(await get(sdk, c, `/api/v1/${kind}/${tmdbId}`, 6000));
    const details: Details = {
      title: str(kind === 'movie' ? m.title : m.name) || `#${tmdbId}`,
      year: /^\d{4}/.exec(str(kind === 'movie' ? m.releaseDate : m.firstAirDate))?.[0] ?? '',
      poster: tmdbPicture(m.posterPath, 'w185'),
      backdrop: tmdbPicture(m.backdropPath, 'w780'),
    };
    if (detailsCache.size > 2000) detailsCache.clear();
    detailsCache.set(id, details);
    return details;
  } catch {
    return unknown(kind === 'movie' ? `Movie #${tmdbId}` : `Series #${tmdbId}`);
  }
}

// Seerr's numbers (server/constants/media.ts), the same in Overseerr and Jellyseerr.
const REQUEST_STATUS: Record<number, Request['status']> = {
  1: 'pending',
  2: 'approved',
  3: 'declined',
  4: 'failed',
  5: 'completed',
};
const MEDIA_STATUS: Record<number, Request['media']> = {
  4: 'partial',
  5: 'available',
  7: 'deleted',
};

export async function requests(sdk: Sdk, c: Conn, waitingOnly = false): Promise<Requests> {
  const list = (filter: string, take: number) =>
    get(sdk, c, `/api/v1/request?take=${take}&skip=0&filter=${filter}&sort=added`).then((p) =>
      arr(obj(p).results),
    );
  const [count, waiting, latest] = await Promise.all([
    get(sdk, c, '/api/v1/request/count').then(obj),
    list('pending', waitingOnly ? 20 : 10),
    waitingOnly ? [] : list('all', 20),
  ]);
  const seen = new Set(waiting.map((r) => num(r.id)));
  const shown = [...waiting, ...latest.filter((r) => !seen.has(num(r.id)))].slice(0, 20);
  const items = await Promise.all(
    shown.map(async (r): Promise<Request> => {
      const media = obj(r.media);
      const kind = str(r.type) === 'tv' || str(media.mediaType) === 'tv' ? 'tv' : 'movie';
      const by = obj(r.requestedBy);
      return {
        ...(await requestDetails(sdk, c, kind, num(media.tmdbId))),
        kind,
        by: str(by.displayName) || str(by.username) || str(by.plexUsername) || str(by.email),
        avatar: picture(by.avatar),
        at: str(r.createdAt),
        status: REQUEST_STATUS[num(r.status) ?? 0] ?? 'pending',
        media:
          MEDIA_STATUS[num(r.is4k === true ? media.status4k : media.status) ?? 0] ?? 'requested',
      };
    }),
  );
  return {
    pending: num(count.pending) ?? waiting.length,
    processing: num(count.processing) ?? 0,
    available: num(count.available) ?? 0,
    total: num(count.total) ?? 0,
    items,
  };
}

// ── Indexers ───────────────────────────────────────────────────────────────────────────────

export interface Indexer {
  id: number;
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
        id: id ?? 0,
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

export interface IndexerTest {
  id: number;
  ok: boolean;
  /** Why it failed, in Prowlarr's words. */
  message: string;
}

/** Have Prowlarr try every indexer that is switched on, as its own "Test All" does. */
export async function testIndexers(sdk: Sdk, c: Conn): Promise<IndexerTest[]> {
  const path = '/api/v1/indexer/testall';
  const res = await send(sdk, c, path, { method: 'POST', timeoutMs: 55_000 });
  // HTTP 400 with the same list means that some failed.
  const answer = parse(c, path, res.status === 400 ? { ...res, ok: true } : res);
  if (!Array.isArray(answer)) throw new MediaError('Prowlarr could not run the test.');
  return arr(answer).map((r) => ({
    id: num(r.id) ?? 0,
    ok: r.isValid === true,
    message: clip(
      arr(r.validationFailures)
        .map((f) => str(f.errorMessage))
        .filter(Boolean)
        .join(' '),
    ),
  }));
}

// ── qBittorrent ────────────────────────────────────────────────────────────────────────────

/** An API key (qBittorrent 5.2 and newer) instead of a user name and password. */
const usesApiKey = (c: Conn) => !c.user || c.key.startsWith('qbt_');

/** What we keep per connection, in memory only. */
interface QbSession {
  cookie: string;
  signIn: Promise<void> | null;
  refused: { until: number; message: string } | null;
  /** sync/maindata sends only what changed since `rid`. */
  rid: number;
  server: Obj;
  noMaindata: boolean;
}
const qbSessions = new Map<string, QbSession>();

/** qBittorrent blocks an address after a few failed sign-ins, so don't keep trying. */
const QB_REFUSED_MS = 15 * 60_000;

function qbSession(c: Conn): QbSession {
  const id = JSON.stringify([c.base, c.user ?? '', c.key]);
  let s = qbSessions.get(id);
  if (!s) {
    if (qbSessions.size > 50) qbSessions.clear();
    s = { cookie: '', signIn: null, refused: null, rid: 0, server: {}, noMaindata: false };
    qbSessions.set(id, s);
  }
  return s;
}

async function qbSignIn(sdk: Sdk, c: Conn, s: QbSession): Promise<void> {
  if (s.refused && s.refused.until > Date.now()) throw new MediaError(s.refused.message);
  const res = await send(sdk, c, '/api/v2/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: c.user ?? '', password: c.key }).toString(),
  });
  const refuse = (message: string) => {
    s.refused = { until: Date.now() + QB_REFUSED_MS, message };
    return new MediaError(message);
  };
  if (res.status === 403)
    throw refuse(
      'qBittorrent is blocking Colony after too many failed sign-ins. It lifts that by itself after a while (an hour, usually).',
    );
  // 401 since 5.2; "Fails." before.
  if (res.status === 401 || /^Fails/.test(res.body))
    throw refuse(
      'qBittorrent refused the user name or password. Colony tries again in 15 minutes, or as soon as you change them here.',
    );
  if (!res.ok) throw new MediaError(`qBittorrent answered HTTP ${res.status} to the sign-in.`);
  s.refused = null;
  s.rid = 0;
  s.server = {};
  // "SID=…" before 5.2, then "QBT_SID_<port>=…". None when qBittorrent lets Colony's address
  // in without signing in.
  s.cookie =
    /(?:^|[\s,])((?:QBT_)?SID\w*=[^;,\s]+)/.exec(res.headers['set-cookie'] ?? '')?.[1] ?? '';
}

async function qbGet(sdk: Sdk, c: Conn, path: string): Promise<HttpResponse> {
  const s = qbSession(c);
  const ask = () => send(sdk, c, path, s.cookie ? { headers: { cookie: s.cookie } } : {});
  const signIn = () => (s.signIn ??= qbSignIn(sdk, c, s).finally(() => (s.signIn = null)));
  if (!usesApiKey(c) && !s.cookie) await signIn();
  const used = s.cookie;
  let res = await ask();
  if (res.status === 403 && !usesApiKey(c)) {
    // The session ran out. Another request may have signed in again already.
    if (s.cookie === used) await signIn();
    res = await ask();
  }
  if (res.status === 401 || res.status === 403)
    throw new MediaError(
      usesApiKey(c)
        ? 'qBittorrent refused the API key. To use a password instead, fill in the user name too.'
        : 'qBittorrent refused the request. If you use a host name, add it under Options → WebUI → Server domains.',
    );
  if (!res.ok)
    throw new MediaError(`qBittorrent answered HTTP ${res.status} for ${path.split('?')[0]}.`);
  return res;
}

export interface Torrent {
  name: string;
  state: 'downloading' | 'stalled' | 'seeding' | 'paused' | 'queued' | 'checking' | 'error';
  /** 0..1 */
  progress: number;
  /** Seconds until it is done, or until it stops seeding; null when there is no telling. */
  eta: number | null;
  ratio: number | null;
  size: number | null;
  /** Bytes per second. */
  down: number;
  up: number;
}
export interface Torrents {
  total: number;
  down: number;
  up: number;
  /** All-time upload over download; null when nothing was downloaded yet. */
  ratio: number | null;
  items: Torrent[];
}

const TORRENT_LIMIT = 200;

function torrentState(s: string): Torrent['state'] {
  if (s === 'error' || s === 'missingFiles') return 'error';
  if (s.startsWith('checking') || s === 'moving' || s === 'allocating') return 'checking';
  // "stopped" since 5.0, "paused" before.
  if (s.startsWith('stopped') || s.startsWith('paused')) return 'paused';
  if (s.startsWith('queued')) return 'queued';
  if (s === 'stalledDL') return 'stalled';
  if (s === 'uploading' || s.endsWith('UP')) return 'seeding';
  return 'downloading';
}

export async function torrents(sdk: Sdk, c: Conn): Promise<Torrents> {
  const infoPath = `/api/v2/torrents/info?sort=added_on&reverse=true&limit=${TORRENT_LIMIT}`;
  const items = arr(parse(c, infoPath, await qbGet(sdk, c, infoPath))).map((t): Torrent => {
    const eta = num(t.eta);
    const ratio = num(t.ratio);
    const size = num(t.size);
    return {
      name: clip(str(t.name) || 'Unnamed', 300),
      state: torrentState(str(t.state)),
      progress: fraction(num(t.progress), 1) ?? 0,
      // 8640000 (100 days) is qBittorrent's "never".
      eta: eta !== null && eta >= 0 && eta < 8_640_000 ? eta : null,
      ratio: ratio !== null && ratio >= 0 ? ratio : null,
      size: size !== null && size > 0 ? size : null,
      down: num(t.dlspeed) ?? 0,
      up: num(t.upspeed) ?? 0,
    };
  });
  let total = items.length;
  if (total === TORRENT_LIMIT) {
    const count = await qbGet(sdk, c, '/api/v2/torrents/count').catch(() => null);
    total = Math.max(total, num(count?.body) ?? 0);
  }

  // The totals are a bonus: with thousands of torrents this answer can be too large.
  const s = qbSession(c);
  if (!s.noMaindata) {
    try {
      const path = `/api/v2/sync/maindata?rid=${s.rid}`;
      const main = obj(parse(c, path, await qbGet(sdk, c, path)));
      s.server =
        main.full_update === true
          ? obj(main.server_state)
          : { ...s.server, ...obj(main.server_state) };
      s.rid = num(main.rid) ?? 0;
    } catch (err) {
      s.noMaindata = /larger than/.test((err as Error).message);
      s.rid = 0;
      s.server = {};
    }
  }
  const sum = (k: 'down' | 'up') => items.reduce((n, t) => n + t[k], 0);
  return {
    total,
    down: num(s.server.dl_info_speed) ?? sum('down'),
    up: num(s.server.up_info_speed) ?? sum('up'),
    ratio: num(s.server.global_ratio), // "-" until something was downloaded
    items,
  };
}
