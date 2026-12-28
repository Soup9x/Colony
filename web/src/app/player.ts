import { useSyncExternalStore } from 'react';

/**
 * The playlist this tab is playing, for whatever isn't inside the player: PlaylistPage writes
 * it, anything else may read it and press its buttons.
 */
export interface Player {
  playlistId: number;
  name: string;
  boardId: number;
  /** From 0, over the boards this person may see. */
  position: number;
  count: number;
  paused: boolean;
  pause: () => void;
  resume: () => void;
  /** Both change the board at once, also while someone is using it. */
  next: () => void;
  previous: () => void;
}

let player: Player | null = null;
const listeners = new Set<() => void>();

export const getPlayer = () => player;
export function setPlayer(p: Player | null): void {
  if (p === player) return;
  player = p;
  for (const l of listeners) l();
}
export function onPlayer(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const usePlayer = () => useSyncExternalStore(onPlayer, getPlayer);
