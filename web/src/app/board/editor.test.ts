import { describe, expect, it } from 'vitest';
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
});
