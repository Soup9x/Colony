/**
 * What the widget shows, taken out of Spotify's answers. Anything can be missing there (local
 * files have no address, a deleted playlist is null), so nothing is assumed.
 */

export interface Item {
  /** `spotify:track:…`; null for a local file. */
  uri: string | null;
  kind: 'track' | 'episode';
  title: string;
  /** Artists, or a podcast's name. */
  by: string;
  album: string;
  image: string | null;
  /** Where it opens in Spotify. */
  link: string | null;
  durationMs: number;
}

export interface Row {
  uri: string;
  title: string;
  sub: string;
  image: string | null;
  /** When it was played (recent tracks). */
  at?: string;
}

export interface DeviceRow {
  id: string;
  name: string;
  /** Spotify's word: Computer, Smartphone, Speaker, TV… */
  type: string;
  active: boolean;
  /** Null when Spotify can't set it on this device. */
  volume: number | null;
}

type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
export const list = (v: unknown): Obj[] =>
  Array.isArray(v) ? v.filter((x): x is Obj => !!x && typeof x === 'object') : [];
export const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Only addresses on Spotify's own image servers and site reach the browser. */
const https = (v: unknown) => (/^https:\/\//.test(str(v)) ? str(v) : null);

/** The smallest picture that is still at least `px` wide, else the largest. */
function image(images: unknown, px: number): string | null {
  const all = list(images)
    .filter((i) => https(i.url))
    .sort((a, b) => num(a.width) - num(b.width));
  return https((all.find((i) => num(i.width) >= px) ?? all.at(-1))?.url);
}

export function itemOf(raw: unknown, px = 300): Item | null {
  const o = obj(raw);
  const title = str(o.name);
  if (!title) return null;
  const episode = o.type === 'episode';
  const show = obj(o.show);
  const album = obj(o.album);
  return {
    uri: str(o.uri).startsWith('spotify:local') ? null : str(o.uri) || null,
    kind: episode ? 'episode' : 'track',
    title,
    by: episode
      ? str(show.name)
      : list(o.artists)
          .map((a) => str(a.name))
          .filter(Boolean)
          .join(', '),
    album: episode ? '' : str(album.name),
    image: image(episode ? (list(o.images).length ? o.images : show.images) : album.images, px),
    link: https(obj(o.external_urls).spotify),
    durationMs: num(o.duration_ms),
  };
}

const row = (i: Item, at?: string): Row => ({
  uri: i.uri ?? '',
  title: i.title,
  sub: i.by,
  image: i.image,
  ...(at ? { at } : {}),
});

/** Spotify repeats a single track or a short list to fill the queue: show each once. */
function unique(rows: Row[], max: number): Row[] {
  const seen = new Set<string>();
  return rows
    .filter((r) => {
      const key = r.uri || `${r.title}/${r.sub}`;
      return !seen.has(key) && seen.add(key);
    })
    .slice(0, max);
}

export const queueRows = (answer: unknown): Row[] =>
  unique(
    list(obj(answer).queue).flatMap((q) => {
      const i = itemOf(q, 64);
      return i ? [row(i)] : [];
    }),
    15,
  );

export const recentRows = (answer: unknown): Row[] =>
  unique(
    list(obj(answer).items).flatMap((h) => {
      const i = itemOf(h.track, 64);
      return i ? [row(i, str(h.played_at))] : [];
    }),
    20,
  );

export const playlistRows = (answer: unknown): Row[] =>
  list(obj(answer).items).flatMap((p) => {
    if (!str(p.uri) || !str(p.name)) return [];
    // Since February 2026 the count is in `items`; it was `tracks`.
    const total = obj(p.items ?? p.tracks).total;
    const owner = str(obj(p.owner).display_name);
    const count = typeof total === 'number' ? `${total} ${total === 1 ? 'track' : 'tracks'}` : '';
    return [
      {
        uri: str(p.uri),
        title: str(p.name),
        sub: [count, owner].filter(Boolean).join(' · '),
        image: image(p.images, 64),
      },
    ];
  });

export function deviceOf(raw: unknown): DeviceRow | null {
  const d = obj(raw);
  if (!str(d.name)) return null;
  return {
    id: str(d.id),
    name: str(d.name),
    type: str(d.type),
    active: d.is_active === true,
    volume:
      d.supports_volume !== false && typeof d.volume_percent === 'number' ? d.volume_percent : null,
  };
}

/** Devices Colony may control: some (a car, a restricted speaker) refuse every command. */
export const deviceRows = (answer: unknown): DeviceRow[] =>
  list(obj(answer).devices).flatMap((d) => {
    const v = deviceOf(d);
    return v?.id && d.is_restricted !== true ? [v] : [];
  });
