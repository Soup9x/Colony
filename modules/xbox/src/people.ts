import { arr, obj, str } from './client.ts';

/** Reading Xbox's answers: friends with what they do right now, and a game's name and art. */

export interface Person {
  name: string;
  avatar: string | null;
  favorite: boolean;
  state: 'online' | 'away' | 'offline';
  /** `Xbox`, `PC` or `Phone`, when Xbox says so. */
  device: string | null;
  game: { id: string; name: string; doing: string | null } | null;
  /** Something else than a game: an app, or Xbox's home screen. */
  doing: string | null;
  lastSeen: string | null;
}

export interface Title {
  name: string;
  art: string | null;
}

type Obj = Record<string, unknown>;

/** Xbox gives plain http for some pictures, from a server that also has them over https. */
export function secure(v: unknown): string | null {
  try {
    const u = new URL(str(v));
    if (u.hostname === 'images-eds.xboxlive.com') u.hostname = 'images-eds-ssl.xboxlive.com';
    if (u.protocol === 'http:') u.protocol = 'https:';
    return u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/** A gamerpic in a small size; the original can be a megapixel. */
function avatarOf(v: unknown): string | null {
  const s = secure(v);
  if (!s) return null;
  // Not through searchParams, which would write the picture's own ID differently.
  const clean = s.replace(/&(mode|w|h)=[^&]*/g, '');
  return clean.includes('images-eds-ssl.xboxlive.com/image?') ? `${clean}&w=64&h=64` : clean;
}

function deviceOf(v: unknown): string | null {
  const d = str(v);
  if (/^(xbox|scarlett|durango)/i.test(d)) return 'Xbox';
  if (/^win/i.test(d)) return 'PC';
  return /^(ios|android)/i.test(d) ? 'Phone' : null;
}

export const time = (v: unknown) => {
  const t = Date.parse(str(v));
  // "Never" is the year 1.
  return t > 0 ? new Date(t).toISOString() : null;
};

export function personOf(p: Obj): Person {
  const state = str(p.presenceState).toLowerCase();
  const online = state === 'online' || state === 'away';
  const active = online
    ? arr(p.presenceDetails).filter((d) => str(d.State).toLowerCase() === 'active')
    : [];
  const first = (list: Obj[]) => list.find((d) => d.IsPrimary === true) ?? list[0];
  const game = first(active.filter((d) => d.IsGame === true && str(d.TitleId)));
  const shown = game ?? first(active);
  const text = str(shown?.PresenceText) || str(p.presenceText);
  const rich = str(shown?.RichPresenceText);
  const title = obj(p.titlePresence);
  const name =
    game && ((title.TitleId === game.TitleId && str(title.TitleName)) || str(game.PresenceText));
  return {
    name: str(p.modernGamertag) || str(p.gamertag) || str(p.displayName) || 'Someone',
    avatar: avatarOf(p.displayPicRaw),
    favorite: p.isFavorite === true,
    state: state === 'away' ? 'away' : online ? 'online' : 'offline',
    device: deviceOf(shown?.Device),
    game: game
      ? {
          id: str(game.TitleId),
          name: name || 'A game',
          doing: rich && rich !== name ? rich : null,
        }
      : null,
    doing: online && !game && text && !/^(online|away)$/i.test(text) ? text : null,
    lastSeen: time(p.lastSeenDateTimeUtc),
  };
}

/** Wide art first: that is how the widget shows it. */
const ART = ['SuperHeroArt', 'TitledHeroArt', 'BrandedKeyArt'];

export function titleOf(answer: Obj): Title | null {
  return titleFrom(arr(answer.titles)[0]);
}

export function titleFrom(t: Obj | undefined): Title | null {
  const name = str(t?.name);
  if (!t || !name) return null;
  const images = arr(t.images);
  const wide = ART.map((type) => images.find((i) => i.type === type)?.url).find(Boolean);
  return { name, art: secure(wide ?? t.displayImage) };
}
