/**
 * Board editor state: the board's items plus undo/redo. Pure functions, no React, so every
 * command is unit-tested. Positions follow @colony/sdk/board, the same rules the core uses.
 */
import {
  boardColumns,
  effectiveLayouts,
  MAX_SECTION_DEPTH,
  nextPosition,
  rowsOf,
  SECTION_HEAD_ROWS,
  type Breakpoint,
  type Pos,
} from '@colony/sdk/board';
import type { BoardItem } from '../api.js';

export const HISTORY_LIMIT = 100;

export interface EditorDoc {
  items: BoardItem[];
  customLayouts: ('md' | 'sm')[];
}

export interface EditorState {
  doc: EditorDoc;
  /** Board column count (option), needed to generate layouts. */
  columns: number;
  past: EditorDoc[];
  future: EditorDoc[];
  /** Changed since the last save. */
  dirty: boolean;
}

export type GridPos = Pos & { i: string };

export type Command =
  /**
   * Positions of one container's items after a drag or resize, at a breakpoint. A drag
   * (`moved`) never changes sizes: the grid reports it after a transfer too, with the heights
   * from before the transfer, which must not undo a section's growth.
   */
  | {
      type: 'layout';
      container: string | null;
      bp: Breakpoint;
      positions: GridPos[];
      moved?: boolean;
    }
  /** An item dragged into another container (section or top level). */
  | {
      type: 'transfer';
      id: string;
      to: string | null;
      bp: Breakpoint;
      source: GridPos[];
      target: GridPos[];
    }
  | { type: 'add'; item: Omit<BoardItem, 'layout'> & { size: { w: number; h: number } } }
  | { type: 'remove'; id: string }
  | { type: 'duplicate'; id: string }
  /** Put items of one container into a new section, where they are now. */
  | { type: 'group'; ids: string[]; section: Pick<BoardItem, 'id' | 'title'> }
  /** Remove a section but keep what's in it, in its place. */
  | { type: 'ungroup'; id: string }
  | {
      type: 'update';
      id: string;
      patch: Partial<
        Pick<BoardItem, 'title' | 'collapsed' | 'appearance' | 'options' | 'integrationId'>
      >;
    }
  /** Go back to generated tablet and phone layouts (or just one of them). */
  | { type: 'resetLayouts'; bp?: 'md' | 'sm' }
  /** Make one breakpoint's layout the other's, scaled to its columns. */
  | { type: 'copyLayout'; from: Breakpoint; to: Breakpoint }
  | { type: 'undo' }
  | { type: 'redo' }
  /** Replace everything (load from the server); clears history. */
  | { type: 'load'; doc: EditorDoc; columns: number }
  /** The server saved this doc. */
  | { type: 'saved' };

/** Short random id; works on plain-HTTP LAN addresses where crypto.randomUUID doesn't. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0'))
    .join('')
    .slice(0, 20);
}

export function initialState(doc: EditorDoc, columns: number): EditorState {
  return { doc, columns, past: [], future: [], dirty: false };
}

/** Each item's position at each breakpoint, as rendered. */
export const effective = (s: Pick<EditorState, 'doc' | 'columns'>) =>
  effectiveLayouts(s.doc.items, { columns: s.columns, customLayouts: s.doc.customLayouts });

const strip = ({ i: _i, ...p }: GridPos): Pos => ({ x: p.x, y: p.y, w: p.w, h: p.h });

/** The ids of an item and everything inside it. */
export function subtree(items: BoardItem[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const it of items) {
      if (it.parentId && out.has(it.parentId) && !out.has(it.id)) {
        out.add(it.id);
        grew = true;
      }
    }
  }
  return out;
}

const sectionDepth = (items: BoardItem[], id: string | null): number => {
  let d = 0;
  for (let p = id; p !== null; p = items.find((x) => x.id === p)?.parentId ?? null) d++;
  return d;
};

/** How deep the deepest section inside `id` goes (0 for a widget). */
const innerDepth = (items: BoardItem[], id: string): number => {
  const it = items.find((x) => x.id === id);
  if (!it || it.kind !== 'section') return 0;
  return (
    1 + Math.max(0, ...items.filter((x) => x.parentId === id).map((c) => innerDepth(items, c.id)))
  );
};

/** May `id` move into container `to`? Not into itself, and not past the nesting limit. */
export function canMove(items: BoardItem[], id: string, to: string | null): boolean {
  if (to !== null && subtree(items, id).has(to)) return false;
  return sectionDepth(items, to) + innerDepth(items, id) <= MAX_SECTION_DEPTH;
}

/**
 * Before the first hand edit at a tablet/phone breakpoint, store the generated layout on every
 * item, so editing one container doesn't send the others to the bottom.
 */
function materialize(doc: EditorDoc, columns: number, bp: Breakpoint): EditorDoc {
  if (bp === 'lg' || doc.customLayouts.includes(bp)) return doc;
  const eff = effectiveLayouts(doc.items, { columns, customLayouts: doc.customLayouts });
  return {
    customLayouts: [...doc.customLayouts, bp],
    items: doc.items.map((it) => ({ ...it, layout: { ...it.layout, [bp]: eff.get(it.id)![bp] } })),
  };
}

function setPositions(items: BoardItem[], bp: Breakpoint, positions: GridPos[]): BoardItem[] {
  const by = new Map(positions.map((p) => [p.i, strip(p)]));
  return items.map((it) => {
    const p = by.get(it.id);
    return p ? { ...it, layout: { ...it.layout, [bp]: p } } : it;
  });
}

/**
 * Copy the layout as shown at `from` to `to`, scaled to `to`'s columns, container by
 * container (a section's inner grid scales with the section). Rounding can make items overlap:
 * those move down until they fit.
 */
function copyLayout(doc: EditorDoc, columns: number, from: Breakpoint, to: Breakpoint): EditorDoc {
  const eff = effectiveLayouts(doc.items, { columns, customLayouts: doc.customLayouts });
  const cols = boardColumns(columns);
  const next = new Map<string, Pos>();
  const place = (parent: string | null, fromWidth: number, toWidth: number) => {
    const children = doc.items
      .filter((it) => it.parentId === parent)
      .sort((a, b) => {
        const pa = eff.get(a.id)![from];
        const pb = eff.get(b.id)![from];
        return pa.y - pb.y || pa.x - pb.x;
      });
    const r = toWidth / Math.max(1, fromWidth);
    const placed: Pos[] = [];
    for (const it of children) {
      const p = eff.get(it.id)![from];
      // Equal widths stay equal. On a collision (rounding), move right next to the item in the
      // way, narrowing a little if needed; only when there's no room, move down.
      const want = Math.min(toWidth, Math.max(1, Math.round(p.w * r)));
      const least = Math.min(want, Math.max(1, Math.floor(p.w * r)));
      const startX = Math.min(toWidth - want, Math.round(p.x * r));
      const pos = { x: startX, y: p.y, w: want, h: p.h };
      for (
        let hit = placed.find((q) => overlaps(q, pos));
        hit;
        hit = placed.find((q) => overlaps(q, pos))
      ) {
        const right = hit.x + hit.w;
        if (right + least <= toWidth) {
          pos.x = right;
          pos.w = Math.min(want, toWidth - right);
        } else {
          pos.y++;
          pos.x = startX;
          pos.w = want;
        }
      }
      placed.push(pos);
      next.set(it.id, pos);
      if (it.kind === 'section') place(it.id, p.w, pos.w);
    }
  };
  place(null, cols[from], cols[to]);
  return {
    customLayouts:
      to === 'lg' || doc.customLayouts.includes(to)
        ? doc.customLayouts
        : [...doc.customLayouts, to],
    items: doc.items.map((it) => ({ ...it, layout: { ...it.layout, [to]: next.get(it.id)! } })),
  };
}

const overlaps = (a: Pos, b: Pos) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Keep every stored position inside its container, at every breakpoint: the core refuses a
 * board where one isn't (checkLayout), and a command only places what it moved. Narrowing a
 * section, or moving an item into one while another breakpoint has its own layout, leaves
 * positions that were right for the old width.
 */
export function fit(doc: EditorDoc, columns: number): EditorDoc {
  const cols = boardColumns(columns);
  const byId = new Map(doc.items.map((it) => [it.id, it]));
  const done = new Map<string, BoardItem>();
  const fitted = (it: BoardItem, seen = new Set<string>()): BoardItem => {
    const have = done.get(it.id);
    if (have) return have;
    const up = it.parentId !== null && !seen.has(it.id) ? byId.get(it.parentId) : undefined;
    const parent = up && fitted(up, new Set(seen).add(it.id));
    let layout = it.layout;
    for (const bp of ['lg', 'md', 'sm'] as const) {
      const p = layout[bp];
      if (!p) continue;
      const width = Math.max(1, parent ? (parent.layout[bp] ?? parent.layout.lg).w : cols[bp]);
      if (p.x + p.w <= width) continue;
      const w = Math.min(p.w, width);
      layout = { ...layout, [bp]: { ...p, w, x: Math.min(p.x, width - w) } };
    }
    const out = layout === it.layout ? it : { ...it, layout };
    done.set(it.id, out);
    return out;
  };
  const items = doc.items.map((it) => fitted(it));
  return items.every((it, i) => it === doc.items[i]) ? doc : { ...doc, items };
}

/** The breakpoints a board stores positions for. */
const storedBps = (doc: EditorDoc): Breakpoint[] => ['lg', ...doc.customLayouts];

/**
 * Move a container's other items down until nothing overlaps the ones in `fixed`, which stay
 * where they are. (The grid closes the gaps this leaves.)
 */
function makeRoom(
  items: BoardItem[],
  parent: string | null,
  bp: Breakpoint,
  fixed: Set<string>,
): BoardItem[] {
  const at = (it: BoardItem) => it.layout[bp] ?? it.layout.lg;
  const siblings = items.filter((it) => it.parentId === parent && it.layout[bp]);
  const placed = siblings.filter((it) => fixed.has(it.id)).map(at);
  const moved = new Map<string, Pos>();
  const rest = siblings.filter((it) => !fixed.has(it.id));
  for (const it of rest.sort((a, b) => at(a).y - at(b).y || at(a).x - at(b).x)) {
    const pos = { ...at(it) };
    for (let hit; (hit = placed.find((q) => overlaps(q, pos)));) pos.y = hit.y + hit.h;
    placed.push(pos);
    if (pos.y !== at(it).y) moved.set(it.id, pos);
  }
  if (moved.size === 0) return items;
  return items.map((it) =>
    moved.has(it.id) ? { ...it, layout: { ...it.layout, [bp]: moved.get(it.id)! } } : it,
  );
}

function group(
  s: EditorState,
  { ids, section }: Extract<Command, { type: 'group' }>,
): EditorDoc | null {
  const { doc } = s;
  const chosen = doc.items.filter((it) => ids.includes(it.id));
  const parentId = chosen[0]?.parentId ?? null;
  if (chosen.length === 0 || chosen.some((it) => it.parentId !== parentId)) return null;
  const deepest = Math.max(...chosen.map((it) => innerDepth(doc.items, it.id)));
  if (sectionDepth(doc.items, parentId) + 1 + deepest > MAX_SECTION_DEPTH) return null;

  const eff = effective(s);
  const box: Partial<Record<Breakpoint, Pos>> = {};
  const inside = new Map(chosen.map((it) => [it.id, {} as Partial<Record<Breakpoint, Pos>>]));
  for (const bp of storedBps(doc)) {
    const at = chosen.map((it) => eff.get(it.id)![bp]);
    const x = Math.min(...at.map((p) => p.x));
    const y = Math.min(...at.map((p) => p.y));
    const w = Math.max(...at.map((p) => p.x + p.w)) - x;
    box[bp] = { x, y, w, h: rowsOf(at) + SECTION_HEAD_ROWS };
    chosen.forEach((it, i) => {
      inside.get(it.id)![bp] = { ...at[i]!, x: at[i]!.x - x, y: at[i]!.y - y };
    });
  }
  let items: BoardItem[] = doc.items.map((it) =>
    inside.has(it.id)
      ? { ...it, parentId: section.id, layout: { ...it.layout, ...inside.get(it.id) } }
      : it,
  );
  items.push({
    id: section.id,
    parentId,
    kind: 'section',
    widget: null,
    title: section.title,
    options: {},
    appearance: {},
    collapsed: false,
    integrationId: null,
    layout: box as BoardItem['layout'],
  });
  for (const bp of storedBps(doc)) items = makeRoom(items, parentId, bp, new Set([section.id]));
  return { ...doc, items };
}

function ungroup(s: EditorState, id: string): EditorDoc | null {
  const { doc } = s;
  const section = doc.items.find((it) => it.id === id && it.kind === 'section');
  if (!section) return null;
  const eff = effective(s);
  const freed = new Set(doc.items.filter((it) => it.parentId === id).map((it) => it.id));
  let items = doc.items
    .filter((it) => it.id !== id)
    .map((it) => {
      if (!freed.has(it.id)) return it;
      const layout = { ...it.layout };
      for (const bp of storedBps(doc)) {
        const outer = eff.get(id)![bp];
        const p = eff.get(it.id)![bp];
        layout[bp] = { ...p, x: outer.x + p.x, y: outer.y + p.y };
      }
      return { ...it, parentId: section.parentId, layout };
    });
  for (const bp of storedBps(doc)) items = makeRoom(items, section.parentId, bp, freed);
  return { ...doc, items };
}

/** Commands that change what's in a section, or how it's arranged. */
const CONTENT_COMMANDS = new Set<Command['type']>([
  'layout',
  'transfer',
  'add',
  'remove',
  'duplicate',
  'group',
  'ungroup',
]);

/**
 * Keep sections as tall as their contents after a command. One that fitted its contents
 * exactly keeps doing so; one with room to spare only grows. A section someone made shorter
 * than its contents scrolls, and stays that way; so does any height the command itself set.
 */
function growSections(before: EditorState, doc: EditorDoc): EditorDoc {
  const was = effective(before);
  let items = doc.items;
  const rows = (list: BoardItem[], eff: ReturnType<typeof effective>, id: string, bp: Breakpoint) =>
    rowsOf(list.filter((it) => it.parentId === id).map((it) => eff.get(it.id)![bp]));
  // Innermost first: a section that grows can make the one around it grow.
  const sections = items
    .filter((it) => it.kind === 'section' && was.has(it.id))
    .sort((a, b) => sectionDepth(items, b.id) - sectionDepth(items, a.id));
  for (const bp of storedBps(doc)) {
    for (const { id } of sections) {
      const now = effective({ doc: { ...doc, items }, columns: before.columns });
      const pos = now.get(id)![bp];
      const h = was.get(id)![bp].h;
      const oldRows = rows(before.doc.items, was, id, bp);
      const newRows = rows(items, now, id, bp);
      if (pos.h !== h || newRows === oldRows || newRows === 0) continue;
      if (h < oldRows + SECTION_HEAD_ROWS) continue;
      const fits = newRows + SECTION_HEAD_ROWS;
      const next = oldRows > 0 && h === oldRows + SECTION_HEAD_ROWS ? fits : Math.max(h, fits);
      if (next === h) continue;
      items = items.map((it) =>
        it.id === id ? { ...it, layout: { ...it.layout, [bp]: { ...pos, h: next } } } : it,
      );
      const parentId = items.find((it) => it.id === id)!.parentId;
      items = makeRoom(items, parentId, bp, new Set([id]));
    }
  }
  return items === doc.items ? doc : { ...doc, items };
}

function apply(s: EditorState, cmd: Command): EditorDoc | null {
  const { doc, columns } = s;
  const items = doc.items;
  switch (cmd.type) {
    case 'layout': {
      const d = materialize(doc, columns, cmd.bp);
      if (!cmd.moved) return { ...d, items: setPositions(d.items, cmd.bp, cmd.positions) };
      const sizes = new Map(d.items.map((it) => [it.id, it.layout[cmd.bp]]));
      const positions = cmd.positions.map((p) => ({ ...p, h: sizes.get(p.i)?.h ?? p.h }));
      const items = setPositions(d.items, cmd.bp, positions);
      return { ...d, items: makeRoom(items, cmd.container, cmd.bp, new Set()) };
    }
    case 'transfer': {
      if (!canMove(items, cmd.id, cmd.to)) return null;
      const d = materialize(doc, columns, cmd.bp);
      let next = d.items.map((it) => (it.id === cmd.id ? { ...it, parentId: cmd.to } : it));
      next = setPositions(next, cmd.bp, [...cmd.source, ...cmd.target]);
      if (cmd.bp !== 'lg') {
        // Give the moved item a desktop position too: the bottom of its new container.
        const eff = effectiveLayouts(next, { columns, customLayouts: d.customLayouts });
        const width = cmd.to ? eff.get(cmd.to)!.lg.w : Math.max(columns, 1);
        const moved = next.find((x) => x.id === cmd.id)!;
        const w = Math.min(moved.layout.lg.w, width);
        const pos = nextPosition(
          next.filter((x) => x.id !== cmd.id),
          cmd.to,
          w,
          moved.layout.lg.h,
        );
        next = next.map((it) =>
          it.id === cmd.id ? { ...it, layout: { ...it.layout, lg: pos } } : it,
        );
      }
      return { ...d, items: next };
    }
    case 'add': {
      const { size, ...rest } = cmd.item;
      const lg = nextPosition(items, rest.parentId, Math.min(size.w, columns), size.h);
      return { ...doc, items: [...items, { ...rest, layout: { lg } }] };
    }
    case 'remove': {
      const gone = subtree(items, cmd.id);
      return { ...doc, items: items.filter((it) => !gone.has(it.id)) };
    }
    case 'duplicate': {
      const ids = subtree(items, cmd.id);
      const map = new Map([...ids].map((i) => [i, newId()]));
      const top = items.find((x) => x.id === cmd.id);
      if (!top) return null;
      const lg = nextPosition(items, top.parentId, top.layout.lg.w, top.layout.lg.h);
      const copies = items
        .filter((it) => ids.has(it.id))
        .map((it) => ({
          ...structuredClone(it),
          id: map.get(it.id)!,
          parentId: it.id === cmd.id ? it.parentId : map.get(it.parentId!)!,
          // Copies follow the desktop layout; tablet/phone place them at the bottom.
          layout: { lg: it.id === cmd.id ? lg : { ...it.layout.lg } },
        }));
      return { ...doc, items: [...items, ...copies] };
    }
    case 'group':
      return group(s, cmd);
    case 'ungroup':
      return ungroup(s, cmd.id);
    case 'update':
      if (!items.some((x) => x.id === cmd.id)) return null;
      return {
        ...doc,
        items: items.map((it) => (it.id === cmd.id ? { ...it, ...cmd.patch } : it)),
      };
    case 'resetLayouts': {
      const drop = cmd.bp ? [cmd.bp] : (['md', 'sm'] as const);
      if (!drop.some((bp) => doc.customLayouts.includes(bp))) return null;
      return {
        customLayouts: doc.customLayouts.filter((bp) => !drop.includes(bp)),
        items: items.map((it) => {
          const layout = { ...it.layout };
          for (const bp of drop) delete layout[bp];
          return { ...it, layout };
        }),
      };
    }
    case 'copyLayout':
      return cmd.from === cmd.to ? null : copyLayout(doc, columns, cmd.from, cmd.to);
    default:
      return null;
  }
}

const same = (a: EditorDoc, b: EditorDoc) => JSON.stringify(a) === JSON.stringify(b);

export function reduce(s: EditorState, cmd: Command): EditorState {
  switch (cmd.type) {
    case 'load':
      return initialState(cmd.doc, cmd.columns);
    case 'saved':
      return { ...s, dirty: false };
    case 'undo': {
      const prev = s.past.at(-1);
      if (!prev) return s;
      return {
        ...s,
        doc: prev,
        past: s.past.slice(0, -1),
        future: [s.doc, ...s.future],
        dirty: true,
      };
    }
    case 'redo': {
      const [next, ...rest] = s.future;
      if (!next) return s;
      return { ...s, doc: next, past: [...s.past, s.doc], future: rest, dirty: true };
    }
    default: {
      const changed = apply(s, cmd);
      let doc = changed && fit(changed, s.columns);
      if (doc && CONTENT_COMMANDS.has(cmd.type)) doc = growSections(s, doc);
      // Nothing changed (e.g. a click that didn't move anything): no history entry.
      if (!doc || same(doc, s.doc)) return s;
      return {
        ...s,
        doc,
        past: [...s.past, s.doc].slice(-HISTORY_LIMIT),
        future: [],
        dirty: true,
      };
    }
  }
}
