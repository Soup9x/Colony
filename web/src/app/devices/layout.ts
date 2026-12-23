/**
 * How the windows on a device's page are arranged. A window is as tall as its content unless
 * someone gave it a height, so positions only say column, width and order: the grid moves
 * every window up as far as it goes. Without a saved layout the windows fill rows in order.
 */

export const COLS = 12;
/** One grid row in px: small, so a window's height follows its content closely. */
export const ROW = 8;

/** A window's saved place (core: DeviceLayout in core/src/hub/devices.ts). */
export interface WindowPlace {
  x: number;
  y: number;
  w: number;
  /** Rows; without it the window is as tall as its content. */
  h?: number;
  /** true: hidden; false: shown even when it has nothing to show. */
  hidden?: boolean;
}
export type DeviceLayout = Record<string, WindowPlace>;

export interface WindowInfo {
  key: string;
  /** Wants the full width by default. */
  wide: boolean;
  /** Has nothing to show on this device: hidden unless someone asked for it. */
  empty: boolean;
}

export interface Placed extends WindowPlace {
  key: string;
}

export const isHidden = (w: WindowInfo, layout: DeviceLayout) => layout[w.key]?.hidden ?? w.empty;

/** Below everything placed by hand; the grid closes the gap. */
const BELOW = 50_000;
/** Taller than any window, so a row never starts above the end of the one before. */
const ROW_STEP = 1000;

/** Where each visible window goes: its saved place, or the next free half or full row. */
export function place(windows: WindowInfo[], layout: DeviceLayout): Placed[] {
  const out: Placed[] = [];
  let y = Object.keys(layout).length ? BELOW : 0;
  let half: Placed | null = null;
  const endRow = () => {
    if (!half) return;
    half.w = COLS; // alone in its row
    half = null;
    y += ROW_STEP;
  };
  for (const w of windows) {
    if (isHidden(w, layout)) continue;
    const saved = layout[w.key];
    // A window shown again after it was hidden by default has no place of its own yet.
    if (saved && saved.w > 0) {
      out.push({ ...saved, key: w.key });
    } else if (w.wide) {
      endRow();
      out.push({ key: w.key, x: 0, y, w: COLS });
      y += ROW_STEP;
    } else if (half) {
      out.push({ key: w.key, x: COLS / 2, y, w: COLS / 2 });
      half = null;
      y += ROW_STEP;
    } else {
      half = { key: w.key, x: 0, y, w: COLS / 2 };
      out.push(half);
    }
  }
  endRow();
  return out;
}

/** What the grid says is where (always with a height: the content's, when none was set). */
export interface GridItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The layout with the grid's positions; heights stay as they were (set, or the content's). */
export function withPositions(layout: DeviceLayout, items: readonly GridItem[]): DeviceLayout {
  const next = { ...layout };
  for (const { i, x, y, w } of items) next[i] = { ...next[i], x, y, w };
  return next;
}

export type Direction = 'up' | 'down' | 'left' | 'right';

/** One keyboard step: past the window above or below, or a column sideways. */
export function nudge(items: readonly GridItem[], key: string, dir: Direction): GridItem[] {
  const out = items.map((i) => ({ ...i }));
  const me = out.find((i) => i.i === key);
  if (!me) return out;
  if (dir === 'left') me.x = Math.max(0, me.x - 1);
  else if (dir === 'right') me.x = Math.min(COLS - me.w, me.x + 1);
  else {
    const near = out
      .filter((i) => i !== me && i.x < me.x + me.w && me.x < i.x + i.w)
      .filter((i) => (dir === 'up' ? i.y < me.y : i.y > me.y))
      .sort((a, b) => (dir === 'up' ? b.y - a.y : a.y - b.y))[0];
    if (near) {
      const [first, second] = dir === 'up' ? [me, near] : [near, me];
      first.y = Math.min(me.y, near.y);
      second.y = first.y + first.h;
    }
  }
  return out;
}

export const MIN_W = 3;

/** One keyboard step of width. */
export const widen = (items: readonly GridItem[], key: string, by: number): GridItem[] =>
  items.map((i) =>
    i.i === key ? { ...i, w: Math.max(MIN_W, Math.min(COLS - i.x, i.w + by)) } : { ...i },
  );
