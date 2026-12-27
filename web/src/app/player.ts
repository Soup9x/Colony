/**
 * Stand-in for the playlist player, which is being built on claude/project-thread-juh64l and
 * replaces this file when that branch is merged in: nothing ever plays.
 */
export interface Player {
  playlistId: number;
  name: string;
  boardId: number;
  /** Counts from 0. */
  position: number;
  count: number;
  paused: boolean;
  pause(): void;
  resume(): void;
  next(): void;
  previous(): void;
}
export const getPlayer = (): Player | null => null;
export const usePlayer = (): Player | null => null;
