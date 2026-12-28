import { describe, expect, it } from 'vitest';
import { checkLayout } from '@colony/sdk/board';
import type { BoardItem } from '../api.js';
import {
  canMove,
  effective,
  initialState,
  reduce,
  type Command,
  type EditorState,
} from './editor.js';

const item = (
  id: string,
  lg: [number, number, number, number],
  extra: Partial<BoardItem> = {},
): BoardItem => ({
  id,
  parentId: null,
  kind: 'widget',
  widget: 'm.w',
  options: {},
  appearance: {},
  collapsed: false,
  layout: { lg: { x: lg[0], y: lg[1], w: lg[2], h: lg[3] } },
  ...extra,
});
const section = (
  id: string,
  lg: [number, number, number, number],
  extra: Partial<BoardItem> = {},
) => item(id, lg, { kind: 'section', widget: null, title: 'S', ...extra });

const start = (items: BoardItem[]) => initialState({ items, customLayouts: [] }, 12);
const run = (s: EditorState, ...cmds: Command[]) => cmds.reduce(reduce, s);
const pos = (s: EditorState, id: string) => s.doc.items.find((x) => x.id === id)!.layout;

describe('board editor', () => {
  it('records layout changes with undo and redo', () => {
    const s0 = start([item('a', [0, 0, 6, 2]), item('b', [6, 0, 6, 2])]);
    const s1 = run(s0, {
      type: 'layout',
      container: null,
      bp: 'lg',
      positions: [
        { i: 'a', x: 6, y: 0, w: 6, h: 2 },
        { i: 'b', x: 0, y: 0, w: 6, h: 2 },
      ],
    });
    expect(pos(s1, 'a').lg.x).toBe(6);
    expect(s1).toMatchObject({ dirty: true, past: [s0.doc], future: [] });
    const undone = run(s1, { type: 'undo' });
    expect(pos(undone, 'a').lg.x).toBe(0);
    expect(pos(run(undone, { type: 'redo' }), 'a').lg.x).toBe(6);
    // A new change after undo drops the redo branch.
    expect(run(undone, { type: 'remove', id: 'b' }).future).toEqual([]);
  });

  it('keeps a section’s contents inside it when the section is narrowed', () => {
    const s0 = start([
      section('s', [0, 0, 12, 4]),
      item('a', [0, 0, 6, 2], { parentId: 's' }),
      item('b', [6, 0, 6, 2], { parentId: 's' }),
    ]);
    const s1 = run(s0, {
      type: 'layout',
      container: null,
      bp: 'lg',
      positions: [{ i: 's', x: 0, y: 0, w: 6, h: 4 }],
    });
    expect(pos(s1, 'b').lg).toMatchObject({ x: 0, w: 6 });
    // What the core checks on save.
    expect(checkLayout(s1.doc.items, { columns: 12 })).toEqual([]);
  });

  it('fits a moved item’s other layouts to its new section', () => {
    const wide = item('a', [0, 0, 12, 2]);
    wide.layout.md = { x: 2, y: 0, w: 6, h: 2 };
    const s0 = initialState(
      { items: [section('s', [0, 4, 4, 4]), wide], customLayouts: ['md'] },
      12,
    );
    const s1 = run(s0, {
      type: 'transfer',
      id: 'a',
      to: 's',
      bp: 'lg',
      source: [],
      target: [{ i: 'a', x: 0, y: 0, w: 4, h: 2 }],
    });
    expect(checkLayout(s1.doc.items, { columns: 12 })).toEqual([]);
  });

  it("doesn't add history for changes that change nothing", () => {
    const s0 = start([item('a', [0, 0, 6, 2])]);
    const s1 = run(s0, {
      type: 'layout',
      container: null,
      bp: 'lg',
      positions: [{ i: 'a', x: 0, y: 0, w: 6, h: 2 }],
    });
    expect(s1).toBe(s0);
    expect(run(s0, { type: 'undo' })).toBe(s0);
  });

  it('stores every item the first time a phone layout is edited', () => {
    const s0 = start([
      item('a', [0, 0, 6, 2]),
      section('s', [6, 0, 6, 4]),
      item('c', [0, 0, 3, 1], { parentId: 's' }),
    ]);
    const s1 = run(s0, {
      type: 'layout',
      container: null,
      bp: 'sm',
      positions: [
        { i: 's', x: 0, y: 0, w: 4, h: 4 },
        { i: 'a', x: 0, y: 4, w: 4, h: 2 },
      ],
    });
    expect(s1.doc.customLayouts).toEqual(['sm']);
    expect(pos(s1, 'c').sm).toEqual({ x: 0, y: 0, w: 4, h: 1 }); // materialized, untouched
    expect(pos(s1, 'a').sm).toEqual({ x: 0, y: 4, w: 4, h: 2 });
    expect(pos(s1, 'a').lg).toEqual({ x: 0, y: 0, w: 6, h: 2 }); // desktop unchanged
    const reset = run(s1, { type: 'resetLayouts' });
    expect(reset.doc.customLayouts).toEqual([]);
    expect(pos(reset, 'a')).toEqual({ lg: { x: 0, y: 0, w: 6, h: 2 } });
  });

  it('adds items below the others and duplicates sections with their content', () => {
    const s0 = start([section('s', [0, 0, 12, 4]), item('in', [0, 0, 4, 2], { parentId: 's' })]);
    const s1 = run(s0, {
      type: 'add',
      item: {
        id: 'new',
        parentId: null,
        kind: 'widget',
        widget: 'm.w',
        options: {},
        appearance: {},
        collapsed: false,
        size: { w: 20, h: 2 },
      },
    });
    expect(pos(s1, 'new').lg).toEqual({ x: 0, y: 4, w: 12, h: 2 }); // clamped to 12 columns
    const s2 = run(s1, { type: 'duplicate', id: 's' });
    const copies = s2.doc.items.slice(3);
    expect(copies).toHaveLength(2);
    const [cs, cin] = copies;
    expect(cs).toMatchObject({ kind: 'section', parentId: null, layout: { lg: { y: 6 } } });
    expect(cin).toMatchObject({ parentId: cs!.id, layout: { lg: { x: 0, y: 0 } } });
    expect(new Set(s2.doc.items.map((i) => i.id)).size).toBe(5);
  });

  it('removes sections with everything inside', () => {
    const s0 = start([
      section('s', [0, 0, 12, 4]),
      section('t', [0, 0, 6, 2], { parentId: 's' }),
      item('x', [0, 0, 2, 1], { parentId: 't' }),
      item('y', [0, 4, 2, 1]),
    ]);
    expect(run(s0, { type: 'remove', id: 's' }).doc.items.map((i) => i.id)).toEqual(['y']);
  });

  it('moves items between containers, refusing loops and too-deep nesting', () => {
    const items = [
      section('s1', [0, 0, 12, 6]),
      section('s2', [0, 0, 12, 4], { parentId: 's1' }),
      section('s3', [0, 0, 12, 2], { parentId: 's2' }),
      section('free', [0, 6, 6, 2]),
      item('w', [6, 6, 3, 1]),
    ];
    expect(canMove(items, 's1', 's3')).toBe(false); // into itself
    expect(canMove(items, 'free', 's3')).toBe(false); // would be a 4th level
    expect(canMove(items, 'free', 's2')).toBe(true);
    expect(canMove(items, 'w', 's3')).toBe(true);

    const s0 = start(items);
    const moved = run(s0, {
      type: 'transfer',
      id: 'w',
      to: 's3',
      bp: 'lg',
      source: [{ i: 'free', x: 0, y: 6, w: 6, h: 2 }],
      target: [{ i: 'w', x: 2, y: 0, w: 3, h: 1 }],
    });
    expect(moved.doc.items.find((i) => i.id === 'w')).toMatchObject({
      parentId: 's3',
      layout: { lg: { x: 2, y: 0 } },
    });
    expect(
      run(s0, { type: 'transfer', id: 's1', to: 's3', bp: 'lg', source: [], target: [] }),
    ).toBe(s0);
  });

  it('gives an item moved at phone size a desktop place at the bottom of its new section', () => {
    const s0 = start([
      section('s', [0, 0, 6, 4]),
      item('in', [0, 0, 6, 2], { parentId: 's' }),
      item('w', [6, 0, 6, 2]),
    ]);
    const s1 = run(s0, {
      type: 'transfer',
      id: 'w',
      to: 's',
      bp: 'sm',
      source: [{ i: 's', x: 0, y: 0, w: 4, h: 4 }],
      target: [{ i: 'w', x: 0, y: 2, w: 4, h: 2 }],
    });
    expect(pos(s1, 'w')).toMatchObject({
      lg: { x: 0, y: 2, w: 6, h: 2 },
      sm: { x: 0, y: 2, w: 4, h: 2 },
    });
    expect(effective(s1).get('w')!.md.w).toBe(4);
  });

  describe('copying a layout between breakpoints', () => {
    // The Home board that started this: arranged on a tablet-width window (md, 8 columns)
    // while the desktop layout (lg, 12 columns) stayed one stacked column.
    const md = (x: number, y: number, w: number, h: number) => ({ md: { x, y, w, h } });
    const home = () =>
      initialState(
        {
          customLayouts: ['md'],
          items: [
            item('clock', [0, 0, 2, 1], {
              layout: { lg: { x: 0, y: 0, w: 2, h: 1 }, ...md(5, 0, 3, 1) },
            }),
            item('weather', [0, 1, 2, 2], {
              layout: { lg: { x: 0, y: 1, w: 2, h: 2 }, ...md(5, 1, 3, 2) },
            }),
            item('bookmarks', [0, 4, 2, 2], {
              layout: { lg: { x: 0, y: 4, w: 2, h: 2 }, ...md(0, 0, 5, 2) },
            }),
            item('calendar', [0, 6, 3, 4], {
              layout: { lg: { x: 0, y: 6, w: 3, h: 4 }, ...md(0, 2, 5, 2) },
            }),
            item('tile1', [0, 10, 2, 1], {
              layout: { lg: { x: 0, y: 10, w: 2, h: 1 }, ...md(0, 4, 1, 1) },
            }),
            item('tile2', [0, 11, 2, 1], {
              layout: { lg: { x: 0, y: 11, w: 2, h: 1 }, ...md(1, 4, 1, 1) },
            }),
          ],
        },
        12,
      );
    const overlapping = (s: EditorState, bp: 'lg' | 'md') => {
      const ps = s.doc.items.map((it) => it.layout[bp]!);
      return ps.some((a, i) =>
        ps.some(
          (b, j) =>
            i < j && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h,
        ),
      );
    };

    it('makes the tablet arrangement the desktop layout, scaled to 12 columns', () => {
      const s0 = home();
      const s1 = run(s0, { type: 'copyLayout', from: 'md', to: 'lg' });
      expect(pos(s1, 'bookmarks').lg).toEqual({ x: 0, y: 0, w: 8, h: 2 });
      expect(pos(s1, 'clock').lg).toEqual({ x: 8, y: 0, w: 4, h: 1 });
      expect(pos(s1, 'weather').lg).toEqual({ x: 8, y: 1, w: 4, h: 2 });
      // The row of tiles stays a row of equal tiles.
      expect([pos(s1, 'tile1').lg, pos(s1, 'tile2').lg]).toEqual([
        { x: 0, y: 4, w: 2, h: 1 },
        { x: 2, y: 4, w: 2, h: 1 },
      ]);
      expect(overlapping(s1, 'lg')).toBe(false);
      // The tablet layout itself is untouched; one undo step brings the old desktop back.
      expect(s1.doc.items.map((it) => it.layout.md)).toEqual(
        s0.doc.items.map((it) => it.layout.md),
      );
      expect(s1.doc.customLayouts).toEqual(['md']);
      expect(run(s1, { type: 'undo' }).doc).toEqual(s0.doc);
    });

    it('moves items down rather than overlapping when rounding collides', () => {
      const s0 = start([item('a', [0, 0, 1, 1]), item('b', [1, 0, 1, 1]), item('c', [2, 0, 1, 1])]);
      // 12 → 8 columns: 0, 0.67, 1.33 round onto each other.
      const s1 = run(s0, { type: 'copyLayout', from: 'lg', to: 'md' });
      expect(overlapping(s1, 'md')).toBe(false);
      expect(s1.doc.customLayouts).toEqual(['md']);
    });

    it('scales a section and its contents together', () => {
      const s0 = start([section('s', [0, 0, 8, 4]), item('in', [4, 0, 4, 2], { parentId: 's' })]);
      const s1 = run(s0, { type: 'copyLayout', from: 'lg', to: 'md' });
      expect(pos(s1, 's').md).toEqual({ x: 0, y: 0, w: 5, h: 4 });
      expect(pos(s1, 'in').md!.x + pos(s1, 'in').md!.w).toBeLessThanOrEqual(5);
    });

    it('resets one breakpoint without touching the other', () => {
      const s0 = home();
      const s1 = run(s0, { type: 'copyLayout', from: 'lg', to: 'sm' });
      expect(s1.doc.customLayouts).toEqual(['md', 'sm']);
      const s2 = run(s1, { type: 'resetLayouts', bp: 'sm' });
      expect(s2.doc.customLayouts).toEqual(['md']);
      expect(s2.doc.items.every((it) => it.layout.sm === undefined && it.layout.md)).toBe(true);
    });
  });

  describe('sections', () => {
    const board = () =>
      start([
        item('top', [0, 0, 12, 1]),
        item('a', [0, 1, 4, 2]),
        item('b', [4, 1, 4, 2]),
        item('c', [8, 1, 4, 2]),
        item('low', [0, 3, 12, 2]),
      ]);
    const groupAB: Command = {
      type: 'group',
      ids: ['a', 'b'],
      section: { id: 's', title: 'Media' },
    };
    const lg = (s: EditorState, id: string) => {
      const p = pos(s, id).lg;
      return [p.x, p.y, p.w, p.h];
    };

    it('puts chosen items in a new section where they were', () => {
      const s = run(board(), groupAB);
      expect(lg(s, 's')).toEqual([0, 1, 8, 3]); // two rows and the title bar
      expect(lg(s, 'a')).toEqual([0, 0, 4, 2]);
      expect(lg(s, 'b')).toEqual([4, 0, 4, 2]);
      expect(s.doc.items.find((x) => x.id === 'b')!.parentId).toBe('s');
      expect(lg(s, 'c')).toEqual([8, 1, 4, 2]);
      expect(lg(s, 'low')).toEqual([0, 4, 12, 2]); // moved down for the title bar
      expect(checkLayout(s.doc.items)).toEqual([]);
    });

    it('closes gaps between items picked from different places', () => {
      const s = run(board(), { ...groupAB, ids: ['a', 'low'] } as Command);
      expect(lg(s, 's')).toEqual([0, 1, 12, 5]);
      // What was between them moves below the section.
      expect(pos(s, 'b').lg.y).toBe(6);
      expect(pos(s, 'c').lg.y).toBe(6);
    });

    it('groups in a tablet or phone layout of its own too', () => {
      const s0 = run(board(), {
        type: 'layout',
        container: null,
        bp: 'sm',
        positions: [{ i: 'top', x: 0, y: 0, w: 4, h: 2 }],
      });
      const s = run(s0, groupAB);
      expect(pos(s, 's').sm).toMatchObject({ x: 0, w: 4, h: 5 });
      expect(pos(s, 'b').sm).toEqual({ x: 0, y: 2, w: 4, h: 2 });
      expect(checkLayout(s.doc.items)).toEqual([]);
    });

    it('refuses items of different containers, or nesting too deep', () => {
      const s = run(board(), groupAB);
      const again = (ids: string[]): Command => ({
        type: 'group',
        ids,
        section: { id: 't', title: null },
      });
      expect(run(s, again(['a', 'c']))).toBe(s);
      expect(run(s, again([]))).toBe(s);
      const deep = start([
        section('s1', [0, 0, 12, 4]),
        section('s2', [0, 0, 12, 3], { parentId: 's1' }),
        section('s3', [0, 0, 12, 2], { parentId: 's2' }),
      ]);
      expect(run(deep, again(['s1']))).toBe(deep);
    });

    it('ungroups: the section goes, its items stay in its place', () => {
      const s = run(board(), groupAB, { type: 'ungroup', id: 's' });
      expect(s.doc.items.map((x) => x.id)).not.toContain('s');
      expect(lg(s, 'a')).toEqual([0, 1, 4, 2]);
      expect(lg(s, 'b')).toEqual([4, 1, 4, 2]);
      expect(s.doc.items.every((x) => x.parentId === null)).toBe(true);
    });

    it('keeps a section that fits as tall as its contents, and moves what is below', () => {
      const add: Command = {
        type: 'transfer',
        id: 'c',
        to: 's',
        bp: 'lg',
        source: [],
        target: [{ i: 'c', x: 0, y: 2, w: 4, h: 2 }],
      };
      const s = run(board(), groupAB, add);
      expect(lg(s, 's')[3]).toBe(5);
      expect(pos(s, 'low').lg.y).toBe(6);
      expect(lg(run(s, { type: 'remove', id: 'c' }), 's')[3]).toBe(3);
      // Emptied, it keeps its height: somewhere to drop things.
      const empty = ['a', 'b', 'c'].map((id): Command => ({ type: 'remove', id }));
      expect(lg(run(s, ...empty), 's')[3]).toBe(3);
    });

    it('keeps the growth when the grid then reports the drag with the old heights', () => {
      const s = run(
        start([
          section('s', [0, 0, 12, 3]),
          item('a', [0, 0, 12, 2], { parentId: 's' }),
          item('c', [0, 3, 6, 2]),
          item('low', [0, 5, 12, 2]),
        ]),
        {
          type: 'transfer',
          id: 'c',
          to: 's',
          bp: 'md',
          source: [],
          target: [{ i: 'c', x: 0, y: 2, w: 4, h: 2 }],
        },
        {
          type: 'layout',
          container: null,
          bp: 'md',
          moved: true,
          positions: [
            { i: 's', x: 0, y: 0, w: 8, h: 3 },
            { i: 'low', x: 0, y: 3, w: 8, h: 2 },
          ],
        },
      );
      expect(pos(s, 's').md!.h).toBe(5);
      expect(pos(s, 'low').md!.y).toBe(5);
    });

    it('leaves a section alone that has room to spare, or that scrolls on purpose', () => {
      const inS = { parentId: 's' };
      const roomy = start([section('s', [0, 0, 12, 6]), item('a', [0, 0, 4, 2], inS)]);
      expect(lg(run(roomy, { type: 'duplicate', id: 'a' }), 's')[3]).toBe(6);
      expect(lg(run(roomy, { type: 'remove', id: 'a' }), 's')[3]).toBe(6);
      const scrolls = start([section('s', [0, 0, 12, 2]), item('a', [0, 0, 4, 2], inS)]);
      expect(lg(run(scrolls, { type: 'duplicate', id: 'a' }), 's')[3]).toBe(2);
      const resized = run(roomy, {
        type: 'layout',
        container: null,
        bp: 'lg',
        positions: [{ i: 's', x: 0, y: 0, w: 12, h: 2 }],
      });
      expect(lg(resized, 's')[3]).toBe(2);
    });

    it('grows the section around one that grows', () => {
      const s = run(
        start([
          section('out', [0, 0, 12, 4]),
          section('in', [0, 0, 12, 3], { parentId: 'out' }),
          item('a', [0, 0, 4, 2], { parentId: 'in' }),
        ]),
        { type: 'duplicate', id: 'a' },
      );
      expect(lg(s, 'in')[3]).toBe(5);
      expect(lg(s, 'out')[3]).toBe(6);
    });
  });
});
