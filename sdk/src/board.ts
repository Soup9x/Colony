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

/** Rows a section's title bar takes from its inner grid. */
export const SECTION_HEAD_ROWS = 1;

/** Rows these positions take once the grid has closed the gaps above them. */
export function rowsOf(positions: Pos[]): number {
  const placed: Pos[] = [];
  for (const p of [...positions].sort(readingOrder)) {
    let y = 0;
    for (const q of placed) {
      if (q.x < p.x + p.w && p.x < q.x + q.w) y = Math.max(y, q.y + q.h);
    }
    placed.push({ ...p, y });
  }
  return Math.max(0, ...placed.map((p) => p.y + p.h));
}

/**
 * The layout each item actually has at each breakpoint. Customized breakpoints use the stored
 * position (new items without one go to the bottom); others are generated from `lg`. Positions
 * are clamped to their container, so a narrower section never overflows. Where a section's
 * height isn't stored, it grows with its contents, which need more rows in fewer columns
 * (unless it already scrolls at `lg`: then someone chose that).
 */
export function effectiveLayouts<T extends LayoutItem>(
  items: T[],
  opts: { columns?: number; customLayouts?: readonly ('md' | 'sm')[] } = {},
): Map<string, Record<Breakpoint, Pos>> {
  const cols = boardColumns(opts.columns);
  const custom = new Set(opts.customLayouts ?? []);
  const groups = byContainer(items);
  const out = new Map<string, Record<Breakpoint, Pos>>();

  /** Places a container's items and returns the rows they take. */
  const place = (
    parent: string | null,
    width: Record<Breakpoint, number>,
  ): Record<Breakpoint, number> => {
    const children = groups.get(parent) ?? [];
    const stored = (it: T, bp: Breakpoint) =>
      bp === 'lg' ? it.layout.lg : custom.has(bp) ? it.layout[bp] : undefined;
    const widthAt = (it: T, bp: Breakpoint) => {
      const p = stored(it, bp);
      if (p) return clampInt(p.w, 1, width[bp]);
      if (bp === 'sm' && !custom.has(bp)) return width.sm;
      return clampInt((it.layout.lg.w * width[bp]) / width.lg, 1, width[bp]);
    };

    // Widths first: a section's height can depend on how its contents fit in its width.
    const result = new Map<string, Record<Breakpoint, Pos>>();
    for (const it of children) {
      const w = { lg: widthAt(it, 'lg'), md: widthAt(it, 'md'), sm: widthAt(it, 'sm') };
      const rows = it.kind === 'section' ? place(it.id, w) : null;
      const grows = rows !== null && it.layout.lg.h >= rows.lg + SECTION_HEAD_ROWS;
      const at = (bp: Breakpoint): Pos => {
        const h = grows ? Math.max(it.layout.lg.h, rows[bp] + SECTION_HEAD_ROWS) : it.layout.lg.h;
        return { x: 0, y: 0, w: w[bp], h: stored(it, bp)?.h ?? h };
      };
      result.set(it.id, { lg: at('lg'), md: at('md'), sm: at('sm') });
    }

    for (const bp of BREAKPOINTS) {
      const c = width[bp];
      if (bp === 'lg' || custom.has(bp)) {
        let bottom = 0;
        const missing: Pos[] = [];
        for (const it of children) {
          const pos = result.get(it.id)![bp];
          const p = stored(it, bp);
          if (!p) {
            missing.push(pos);
            continue;
          }
          pos.x = clampInt(p.x, 0, c - pos.w);
          pos.y = Math.max(0, p.y);
          bottom = Math.max(bottom, pos.y + pos.h);
        }
        for (const pos of missing) {
          pos.y = bottom;
          bottom += pos.h;
        }
      } else if (bp === 'md') {
        for (const it of children) {
          const pos = result.get(it.id)!.md;
          pos.x = clampInt(Math.floor((it.layout.lg.x * c) / width.lg), 0, c - pos.w);
          pos.y = it.layout.lg.y;
        }
      } else {
        let y = 0;
        for (const it of [...children].sort((a, b) => readingOrder(a.layout.lg, b.layout.lg))) {
          const pos = result.get(it.id)!.sm;
          pos.y = y;
          y += pos.h;
        }
      }
    }
    for (const [id, r] of result) out.set(id, r);
    const rows = (bp: Breakpoint) => rowsOf([...result.values()].map((r) => r[bp]));
    return { lg: rows('lg'), md: rows('md'), sm: rows('sm') };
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
