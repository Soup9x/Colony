import { verticalCompactor } from 'react-grid-layout';
import { effectiveLayouts } from '@colony/sdk/board';
import type { BoardDoc, BoardItem, WidgetType } from '../api.js';
import { widgetIcon } from './widgetIcons.js';

/** Rows a preview always has room for: about a screen of a desktop board. */
export const MIN_ROWS = 7;
/** Longer boards are squeezed up to this many rows, then cut off. */
export const MAX_ROWS = 14;
/** A section's title bar and padding, in rows and columns. */
const HEAD = 0.5;
const PAD = 0.1;

export interface PreviewTile {
  item: BoardItem;
  /** In columns and rows from the board's top left corner. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** A section with something drawn inside it (otherwise it shows its own glyph). */
  filled: boolean;
}

export interface Preview {
  columns: number;
  rows: number;
  tiles: PreviewTile[];
  /** The board goes on below the preview. */
  cut: boolean;
}

/**
 * A board's desktop layout as flat rectangles, sections before what's in them. Folded sections
 * take one row and what's below moves up, as the board's own grid does it.
 */
export function previewOf(
  board: Pick<BoardDoc, 'items' | 'options' | 'columns'>,
  collapsed: Record<string, boolean> = {},
): Preview {
  const eff = effectiveLayouts(board.items, board.options);
  const isCollapsed = (it: BoardItem) =>
    it.kind === 'section' && (collapsed[it.id] ?? it.collapsed);
  const tiles: PreviewTile[] = [];

  /** `scale`: board columns per column of this grid. Nothing is drawn below `bottom`. */
  const place = (
    parent: string | null,
    cols: number,
    x0: number,
    y0: number,
    scale: number,
    bottom: number,
  ): boolean => {
    const children = board.items.filter((it) => it.parentId === parent);
    const layout = children.map((it) => {
      const p = eff.get(it.id)!.lg;
      return { i: it.id, x: p.x, y: p.y, w: p.w, h: isCollapsed(it) ? 1 : p.h };
    });
    const at = new Map(verticalCompactor.compact(layout, cols).map((l) => [l.i, l]));
    let drawn = false;
    for (const it of children) {
      const l = at.get(it.id)!;
      const y = y0 + l.y;
      const h = Math.min(l.h, bottom - y);
      if (h <= 0) continue;
      drawn = true;
      const tile = { item: it, x: x0 + l.x * scale, y, w: l.w * scale, h, filled: false };
      tiles.push(tile);
      if (it.kind === 'section' && !isCollapsed(it)) {
        const inner = ((l.w - 2 * PAD) / l.w) * scale;
        tile.filled = place(it.id, l.w, tile.x + PAD * scale, y + HEAD, inner, y + h - PAD);
      }
    }
    return drawn;
  };
  place(null, board.columns.lg, 0, 0, 1, Infinity);

  const bottom = Math.max(0, ...tiles.map((x) => x.y + x.h));
  const rows = Math.min(MAX_ROWS, Math.max(MIN_ROWS, Math.ceil(bottom)));
  return {
    columns: board.columns.lg,
    rows,
    tiles: tiles.filter((x) => x.y < rows),
    cut: bottom > rows,
  };
}

/** What a tile shows: its own icon (an app's logo) if it has one, and its widget's glyph. */
export function tileIcon(
  item: BoardItem,
  type: WidgetType | undefined,
): { icon: string | null; glyph: string } {
  if (item.kind === 'section' || !item.widget) return { icon: null, glyph: 'section' };
  const field = Object.entries(type?.optionsSchema?.properties ?? {}).find(
    ([, p]) => p.format === 'colony-icon',
  )?.[0];
  const own = field ? item.options[field] : undefined;
  return {
    icon: typeof own === 'string' && own ? own : (item.appearance.icon ?? null),
    glyph: widgetIcon({
      key: item.widget,
      moduleId: item.widget.slice(0, item.widget.indexOf('.')),
    }),
  };
}
