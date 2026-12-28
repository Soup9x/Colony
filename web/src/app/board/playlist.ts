import type { TFunction } from 'i18next';
import { get, type Playlist } from '../api.js';

export const playlistsQuery = {
  queryKey: ['playlists'],
  queryFn: () => get<{ items: Playlist[] }>('/playlists'),
};
export const playPath = (id: number) => `/play/${id}?full=1`;

/** What the editor offers; a time set through the API is offered next to these. */
export const TIMES = [10, 15, 20, 30, 45, 60, 120, 300, 600, 900, 1800, 3600];

/** 30 → "30 seconds", 120 → "2 minutes", 90 → "90 seconds". */
export function timeLabel(t: TFunction, seconds: number): string {
  const [unit, size] =
    seconds % 3600 === 0
      ? (['hours', 3600] as const)
      : seconds % 60 === 0
        ? (['minutes', 60] as const)
        : (['seconds', 1] as const);
  return t(`playlist.${unit}`, { count: seconds / size });
}

/** `list` with the entry at `from` moved to `to`. */
export function moved<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
