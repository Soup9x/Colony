import type { BoardItem } from '../api.js';
import { newId } from './editor.js';

/** An item a module page asks to add (`context.boards.addItems`). */
export interface NewItem {
  /** A name for this item within the request, so later items can say `parent: ref`. */
  ref?: string;
  /** `ref` of a section added in the same request, or the id of an existing section. */
  parent?: string;
  kind: 'widget' | 'section';
  widget?: string;
  title?: string | null;
  options?: Record<string, unknown>;
  /** Size in grid cells; clamped to the container. */
  w: number;
  h: number;
}

const MAX_ADD = 200;

/**
 * Append items to a board, flowing them in rows below what's there: top-level items in the
 * board's columns, items in a section in that section's width. A section added here grows
 * to hold what was added into it (plus its header row).
 */
export function placeItems(
  existing: BoardItem[],
  columns: number,
  add: NewItem[],
  makeId: () => string = newId,
): BoardItem[] {
  if (add.length > MAX_ADD) throw new Error(`Add at most ${MAX_ADD} items at once.`);
  const items: BoardItem[] = [...existing];
  const idOf = new Map<string, string>();
  const byId = new Map(items.map((i) => [i.id, i]));
  const cursor = new Map<string | null, { x: number; y: number; rowH: number }>();

  const widthOf = (parentId: string | null) =>
    parentId ? (byId.get(parentId)?.layout.lg.w ?? columns) : columns;
  const startOf = (parentId: string | null) => {
    let bottom = 0;
    for (const it of items)
      if (it.parentId === parentId) bottom = Math.max(bottom, it.layout.lg.y + it.layout.lg.h);
    return { x: 0, y: bottom, rowH: 0 };
  };

  for (const n of add) {
    const parentId = n.parent
      ? (idOf.get(n.parent) ?? (byId.has(n.parent) ? n.parent : null))
      : null;
    if (n.parent && !parentId) throw new Error(`No section "${n.parent}" to add into.`);
    if (parentId && byId.get(parentId)?.kind !== 'section')
      throw new Error('Only sections can contain items.');
    const cols = widthOf(parentId);
    const w = Math.max(1, Math.min(cols, Math.round(n.w)));
    const h = Math.max(1, Math.round(n.h));
    const c = cursor.get(parentId) ?? startOf(parentId);
    if (c.x + w > cols) {
      c.y += c.rowH;
      c.x = 0;
      c.rowH = 0;
    }
    const item: BoardItem = {
      id: makeId(),
      parentId,
      kind: n.kind,
      widget: n.kind === 'widget' ? (n.widget ?? null) : null,
      title: n.title ?? null,
      options: n.options ?? {},
      appearance: {},
      layout: { lg: { x: c.x, y: c.y, w, h } },
      collapsed: false,
      integrationId: null,
    } as BoardItem;
    c.x += w;
    c.rowH = Math.max(c.rowH, h);
    cursor.set(parentId, c);
    items.push(item);
    byId.set(item.id, item);
    if (n.ref) idOf.set(n.ref, item.id);
  }

  // Sections added here hold their new children: header row + content.
  const added = new Set(items.slice(existing.length).map((i) => i.id));
  for (const s of items) {
    if (s.kind !== 'section' || !added.has(s.id)) continue;
    let bottom = 0;
    for (const it of items)
      if (it.parentId === s.id) bottom = Math.max(bottom, it.layout.lg.y + it.layout.lg.h);
    s.layout = { lg: { ...s.layout.lg, h: Math.max(s.layout.lg.h, bottom + 1) } };
  }
  return items;
}
