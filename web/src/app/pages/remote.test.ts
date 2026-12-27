import { describe, expect, it } from 'vitest';
import type { Screen } from '../api.js';
import { carriedOut } from './RemotePage.js';

const playlist = { id: 7, name: 'Evening', position: 1, count: 3, paused: false };
const screen = (over: Partial<Screen> = {}): Screen => ({
  id: 'screen-1',
  name: '',
  browser: 'Chrome',
  system: 'Windows',
  width: 1080,
  height: 1920,
  boardId: 1,
  playlist: null,
  username: null,
  ...over,
});

/** The remote waits until the screen itself says that it did what was asked. */
describe('carriedOut', () => {
  it('a board counts once it is shown by itself, not as part of a playlist', () => {
    const c = { type: 'show', boardId: 2 } as const;
    const before = screen({ playlist });
    expect(carriedOut(c, before, before)).toBe(false);
    expect(carriedOut(c, before, screen({ boardId: 2, playlist }))).toBe(false);
    expect(carriedOut(c, before, screen({ boardId: 2 }))).toBe(true);
  });

  it('a playlist counts once it plays, also when it was paused', () => {
    const c = { type: 'play', playlistId: 7 } as const;
    const paused = screen({ playlist: { ...playlist, paused: true } });
    expect(carriedOut(c, screen(), screen())).toBe(false);
    expect(carriedOut(c, paused, paused)).toBe(false);
    expect(carriedOut(c, paused, screen({ playlist }))).toBe(true);
  });

  it('pausing and moving on', () => {
    const on = screen({ playlist });
    const paused = screen({ playlist: { ...playlist, paused: true } });
    expect(carriedOut({ type: 'pause' }, on, on)).toBe(false);
    expect(carriedOut({ type: 'pause' }, on, paused)).toBe(true);
    expect(carriedOut({ type: 'resume' }, paused, on)).toBe(true);
    expect(carriedOut({ type: 'next' }, on, on)).toBe(false);
    expect(
      carriedOut({ type: 'next' }, on, screen({ playlist: { ...playlist, position: 2 } })),
    ).toBe(true);
    // The playlist ended meanwhile: there's nothing left to wait for.
    expect(carriedOut({ type: 'pause' }, on, screen())).toBe(true);
  });
});
