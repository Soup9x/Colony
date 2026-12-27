import type { Sdk } from '@colony/sdk';
import { arr, obj, str, type Xbox } from './client.ts';
import { time, titleFrom } from './people.ts';

/**
 * The owner's own hours per game, for the `xbox-playtime` service. Xbox has a list of the games
 * played, and apart from it a counter of minutes for each, which only moves for games played
 * since.
 */

export interface Played {
  id: string;
  name: string;
  art: string | null;
  /** All minutes Xbox ever counted. */
  minutes: number;
  /** Unix ms. */
  lastPlayed: number | null;
}

/** The games played last; Xbox gives them in that order. */
const MAX_TITLES = 500;
const PER_REQUEST = 50;
/** Minutes can arrive a while after the game ended: until then they are asked for each time. */
const SETTLED_MS = 48 * 3_600_000;

const HISTORY = (xuid: string) =>
  `https://titlehub.xboxlive.com/users/xuid(${xuid})/titles/titlehistory/decoration/image?maxItems=${MAX_TITLES}`;
const STATS = 'https://userstats.xboxlive.com/batch';

export class Playtime {
  /** Per game: its minutes, and the `lastPlayed` they belong to. Null: Xbox doesn't count it. */
  #known = new Map<string, { minutes: number | null; lastPlayed: number }>();
  #whose = '';

  clear() {
    this.#known.clear();
    this.#whose = '';
  }

  async read(sdk: Sdk, xbox: Xbox): Promise<{ id: string; name: string; games: Played[] }> {
    const { xuid, gamertag } = await xbox.who(sdk);
    if (this.#whose !== xuid) this.clear();
    this.#whose = xuid;
    const titles = arr((await xbox.get(sdk, HISTORY, '2')).titles).flatMap((t) => {
      const id = str(t.titleId);
      const title = titleFrom(t);
      const type = str(t.type);
      const devices = Array.isArray(t.devices) ? t.devices : [];
      // Apps, and games from other stores that Windows saw running (Steam has those itself).
      if (!id || !title || (type && type !== 'Game')) return [];
      if (devices.length && devices.every((d) => d === 'Win32')) return [];
      const at = time(obj(t.titleHistory).lastTimePlayed);
      return [{ id, ...title, lastPlayed: at ? Date.parse(at) : 0 }];
    });

    const settled = Date.now() - SETTLED_MS;
    const ask = titles.filter((t) => {
      const had = this.#known.get(t.id);
      return !had || had.lastPlayed !== t.lastPlayed || t.lastPlayed > settled;
    });
    for (let i = 0; i < ask.length; i += PER_REQUEST) {
      const some = ask.slice(i, i + PER_REQUEST);
      const answer = await xbox.get(sdk, STATS, '2', {
        arrangebyfield: 'xuid',
        xuids: [xuid],
        groups: [],
        stats: some.map((t) => ({ name: 'MinutesPlayed', titleId: t.id })),
      });
      const minutes = new Map(
        arr(answer.statlistscollection)
          .flatMap((c) => arr(c.stats))
          .filter((s) => s.name === 'MinutesPlayed')
          .map((s) => [String(s.titleid ?? s.titleId ?? ''), Number(s.value)]),
      );
      for (const t of some) {
        const m = minutes.get(t.id);
        this.#known.set(t.id, {
          minutes: m !== undefined && Number.isFinite(m) ? m : null,
          lastPlayed: t.lastPlayed,
        });
      }
    }
    return {
      id: xuid,
      name: gamertag,
      games: titles.flatMap((t) => {
        const minutes = this.#known.get(t.id)?.minutes;
        return minutes ? [{ ...t, minutes, lastPlayed: t.lastPlayed || null }] : [];
      }),
    };
  }
}
