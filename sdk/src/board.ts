/**
 * Board layout rules, shared by the core (validation, effective layouts for viewers and
 * kiosks) and the web editor (live while editing). Internal to Colony: not part of the
 * module API (colonyApi), so it may change between versions.
 *
 * A board has a top-level grid; a section item has its own grid inside it whose column count
 * is the section's width. Layouts are stored per breakpoint. `lg` always; `md` and `sm` only
 * after someone customized that breakpoint (board options `customLayouts`). Until then they're
 * generated from `lg`: `md` scales it, `sm` stacks items in reading order.
 */

export const BREAKPOINTS = ['lg', 'md', 'sm'] as const;
export type Breakpoint = (typeof BREAKPOINTS)[number];
/** Min viewport width per breakpoint (px). */
export const BREAKPOINT_WIDTHS: Record<Breakpoint, number> = { lg: 1200, md: 768, sm: 0 };
export const DEFAULT_COLUMNS = 12;
export const MIN_COLUMNS = 4;
export const MAX_COLUMNS = 24;
export const MAX_SECTION_DEPTH = 3;
export const MAX_ITEMS = 500;
export const MAX_ROWS = 10_000;
export const MAX_ITEM_HEIGHT = 100;

export interface Pos {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ItemLayout = { lg: Pos } & Partial<Record<'md' | 'sm', Pos>>;

/** The parts of an item layout code needs. */
export interface LayoutItem {
  id: string;
  parentId: string | null;
  kind: 'widget' | 'section';
  layout: ItemLayout;
}

/** Top-level grid columns per breakpoint for a board's `columns` option. */
export function boardColumns(columns = DEFAULT_COLUMNS): Record<Breakpoint, number> {
  const lg = Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, Math.round(columns)));
  return { lg, md: Math.min(8, lg), sm: Math.min(4, lg) };
}

const clampInt = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));

/** Items grouped by container (null = top level), keeping input order. */
export function byContainer<T extends LayoutItem>(items: T[]): Map<string | null, T[]> {
  const m = new Map<string | null, T[]>();
  for (const it of items) {
    const list = m.get(it.parentId) ?? [];
    list.push(it);
    m.set(it.parentId, list);
  }
  return m;
}

/** Reading order: top to bottom, then left to right. */
const readingOrder = (a: Pos, b: Pos) => a.y - b.y || a.x - b.x;

/**
 * The layout each item actually has at each breakpoint. Customized breakpoints use the stored
 * position (new items without one go to the bottom); others are generated from `lg`. Positions
 * are clamped to their container, so a narrower section never overflows.
 */
export function effectiveLayouts<T extends LayoutItem>(
  items: T[],
  opts: { columns?: number; customLayouts?: readonly ('md' | 'sm')[] } = {},
): Map<string, Record<Breakpoint, Pos>> {
  const cols = boardColumns(opts.columns);
  const custom = new Set(opts.customLayouts ?? []);
  const groups = byContainer(items);
  const out = new Map<string, Record<Breakpoint, Pos>>();

  const place = (parent: string | null, width: Record<Breakpoint, number>) => {
    const children = groups.get(parent) ?? [];
    const result: Record<string, Partial<Record<Breakpoint, Pos>>> = {};
    for (const bp of BREAKPOINTS) {
      const c = width[bp];
      if (bp === 'lg' || custom.has(bp)) {
        let bottom = 0;
        const missing: T[] = [];
        for (const it of children) {
          const p = bp === 'lg' ? it.layout.lg : it.layout[bp];
          if (!p) {
            missing.push(it);
            continue;
          }
          const w = clampInt(p.w, 1, c);
          const pos = { x: clampInt(p.x, 0, c - w), y: Math.max(0, p.y), w, h: p.h };
          (result[it.id] ??= {})[bp] = pos;
          bottom = Math.max(bottom, pos.y + pos.h);
        }
        for (const it of missing) {
          const lg = it.layout.lg;
          const w = clampInt((lg.w * c) / width.lg, 1, c);
          (result[it.id] ??= {})[bp] = { x: 0, y: bottom, w, h: lg.h };
          bottom += lg.h;
        }
      } else if (bp === 'md') {
        for (const it of children) {
          const lg = it.layout.lg;
          const w = clampInt((lg.w * c) / width.lg, 1, c);
          const x = clampInt(Math.floor((lg.x * c) / width.lg), 0, c - w);
          (result[it.id] ??= {}).md = { x, y: lg.y, w, h: lg.h };
        }
      } else {
        let y = 0;
        for (const it of [...children].sort((a, b) => readingOrder(a.layout.lg, b.layout.lg))) {
          (result[it.id] ??= {}).sm = { x: 0, y, w: c, h: it.layout.lg.h };
          y += it.layout.lg.h;
        }
      }
    }
    for (const it of children) {
      const r = result[it.id] as Record<Breakpoint, Pos>;
      out.set(it.id, r);
      if (it.kind === 'section') place(it.id, { lg: r.lg.w, md: r.md.w, sm: r.sm.w });
    }
  };
  place(null, cols);
  return out;
}

/** Where a new item of this size goes in a container: below everything at `lg`. */
export function nextPosition(
  items: LayoutItem[],
  parentId: string | null,
  w: number,
  h: number,
): Pos {
  let bottom = 0;
  for (const it of items) {
    if (it.parentId === parentId) bottom = Math.max(bottom, it.layout.lg.y + it.layout.lg.h);
  }
  return { x: 0, y: bottom, w, h };
}

export type LayoutProblem = { itemId: string; message: string };

/**
 * Structural checks for a board document: unique ids, parents that are sections in the same
 * board, no cycles, nesting depth, positions inside their container.
 */
export function checkLayout(items: LayoutItem[], opts: { columns?: number } = {}): LayoutProblem[] {
  const problems: LayoutProblem[] = [];
  const byId = new Map<string, LayoutItem>();
  for (const it of items) {
    if (byId.has(it.id)) problems.push({ itemId: it.id, message: 'Duplicate item id.' });
    byId.set(it.id, it);
  }
  if (items.length > MAX_ITEMS) {
    problems.push({ itemId: '', message: `A board holds at most ${MAX_ITEMS} items.` });
  }
  const depth = (it: LayoutItem): number => {
    const seen = new Set<string>();
    let d = 0;
    for (let p = it.parentId; p !== null;) {
      if (seen.has(p)) return Infinity;
      seen.add(p);
      d++;
      p = byId.get(p)?.parentId ?? null;
    }
    return d;
  };
  const cols = boardColumns(opts.columns);
  for (const it of items) {
    if (it.parentId !== null) {
      const parent = byId.get(it.parentId);
      if (!parent) {
        problems.push({ itemId: it.id, message: `Parent ${it.parentId} isn't on this board.` });
        continue;
      }
      if (parent.kind !== 'section') {
        problems.push({ itemId: it.id, message: 'Only sections can contain items.' });
        continue;
      }
    }
    const d = depth(it);
    if (d === Infinity) {
      problems.push({ itemId: it.id, message: 'Sections contain each other in a loop.' });
      continue;
    }
    if (it.kind === 'section' && d >= MAX_SECTION_DEPTH) {
      problems.push({
        itemId: it.id,
        message: `Sections nest at most ${MAX_SECTION_DEPTH} deep.`,
      });
    }
    for (const bp of BREAKPOINTS) {
      const p = it.layout[bp];
      if (!p) continue;
      const parent = it.parentId ? byId.get(it.parentId) : undefined;
      const width = parent ? (parent.layout[bp] ?? parent.layout.lg).w : cols[bp];
      if (p.x + p.w > width) {
        problems.push({
          itemId: it.id,
          message: `At ${bp} it reaches column ${p.x + p.w}, past the ${width} columns available.`,
        });
      }
    }
  }
  return problems;
}
