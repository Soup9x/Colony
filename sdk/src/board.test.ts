import { describe, expect, it } from 'vitest';
import {
  boardColumns,
  checkLayout,
  effectiveLayouts,
  nextPosition,
  rowsOf,
  type LayoutItem,
} from './board.ts';

const w = (
  id: string,
  x: number,
  y: number,
  ww: number,
  h: number,
  parentId: string | null = null,
): LayoutItem => ({
  id,
  parentId,
  kind: 'widget',
  layout: { lg: { x, y, w: ww, h } },
});
const section = (id: string, x: number, y: number, ww: number, h: number): LayoutItem => ({
  ...w(id, x, y, ww, h),
  kind: 'section',
});

describe('board layouts', () => {
  it('derives columns per breakpoint from the board option', () => {
    expect(boardColumns()).toEqual({ lg: 12, md: 8, sm: 4 });
    expect(boardColumns(6)).toEqual({ lg: 6, md: 6, sm: 4 });
    expect(boardColumns(99)).toEqual({ lg: 24, md: 8, sm: 4 });
  });

  it('scales md from lg and stacks sm in reading order', () => {
    const items = [w('b', 6, 0, 6, 2), w('a', 0, 0, 6, 3), w('c', 0, 3, 12, 1)];
    const eff = effectiveLayouts(items);
    expect(eff.get('b')!.md).toEqual({ x: 4, y: 0, w: 4, h: 2 });
    expect(eff.get('c')!.md).toEqual({ x: 0, y: 3, w: 8, h: 1 });
    // Phone: a (top-left), b (top-right), c, one column each.
    expect(['a', 'b', 'c'].map((id) => eff.get(id)!.sm)).toEqual([
      { x: 0, y: 0, w: 4, h: 3 },
      { x: 0, y: 3, w: 4, h: 2 },
      { x: 0, y: 5, w: 4, h: 1 },
    ]);
  });

  it('uses stored layouts for customized breakpoints, placing new items at the bottom', () => {
    const a = {
      ...w('a', 0, 0, 6, 2),
      layout: { lg: { x: 0, y: 0, w: 6, h: 2 }, sm: { x: 0, y: 4, w: 2, h: 2 } },
    };
    const b = w('b', 6, 0, 6, 3); // added after the phone layout was customized
    const eff = effectiveLayouts([a, b], { customLayouts: ['sm'] });
    expect(eff.get('a')!.sm).toEqual({ x: 0, y: 4, w: 2, h: 2 });
    expect(eff.get('b')!.sm).toEqual({ x: 0, y: 6, w: 2, h: 3 });
  });

  it('gives a section its own grid as wide as the section', () => {
    const items = [section('s', 0, 0, 6, 4), w('in', 2, 0, 4, 2, 's'), w('wide', 0, 2, 6, 1, 's')];
    const eff = effectiveLayouts(items);
    expect(eff.get('in')!.lg).toEqual({ x: 2, y: 0, w: 4, h: 2 });
    // The section is 4 wide on tablets (6 × 8/12), so its children scale to that.
    expect(eff.get('s')!.md.w).toBe(4);
    expect(eff.get('wide')!.md).toEqual({ x: 0, y: 2, w: 4, h: 1 });
    expect(eff.get('in')!.sm.w).toBe(4);
  });

  it('grows a section on tablets and phones, where its contents need more rows', () => {
    const items = [
      section('s', 0, 0, 12, 3),
      w('a', 0, 0, 6, 2, 's'),
      w('b', 6, 0, 6, 2, 's'),
      w('below', 0, 3, 12, 1),
    ];
    const eff = effectiveLayouts(items);
    expect(eff.get('s')!.md.h).toBe(3); // still side by side
    // Phone: one above the other, plus the title bar; what's below follows.
    expect(eff.get('s')!.sm).toEqual({ x: 0, y: 0, w: 4, h: 5 });
    expect(eff.get('below')!.sm.y).toBe(5);
    // Nested: the outer section makes room for the inner one's growth.
    const inner = { ...section('t', 0, 0, 12, 3), parentId: 's' };
    const nested = effectiveLayouts([
      section('s', 0, 0, 12, 4),
      inner,
      w('a', 0, 0, 6, 2, 't'),
      w('b', 6, 0, 6, 2, 't'),
    ]);
    expect(nested.get('t')!.sm.h).toBe(5);
    expect(nested.get('s')!.sm.h).toBe(6);
  });

  it('leaves the height of a section that scrolls on desktop, and stored heights, alone', () => {
    const items = [section('s', 0, 0, 12, 2), w('a', 0, 0, 6, 2, 's'), w('b', 6, 0, 6, 2, 's')];
    expect(effectiveLayouts(items).get('s')!.sm.h).toBe(2);
    const own = { ...section('s', 0, 0, 12, 3) };
    own.layout = { ...own.layout, sm: { x: 0, y: 0, w: 4, h: 3 } };
    const eff = effectiveLayouts([own, items[1]!, items[2]!], { customLayouts: ['sm'] });
    expect(eff.get('s')!.sm.h).toBe(3);
  });

  it('counts the rows items take once gaps are closed', () => {
    const at = (x: number, y: number, ww: number, h: number) => ({ x, y, w: ww, h });
    expect(rowsOf([])).toBe(0);
    expect(rowsOf([at(0, 5, 6, 2), at(6, 0, 6, 1), at(0, 9, 12, 1)])).toBe(3);
  });

  it('finds the next free row in a container', () => {
    expect(nextPosition([w('a', 0, 0, 6, 2), w('b', 0, 5, 3, 1, 's')], null, 4, 2)).toEqual({
      x: 0,
      y: 2,
      w: 4,
      h: 2,
    });
  });

  it('reports structural problems', () => {
    const problems = (items: LayoutItem[]) => checkLayout(items).map((p) => p.message);
    expect(problems([w('a', 0, 0, 6, 2), w('a', 0, 2, 6, 2)])).toContain('Duplicate item id.');
    expect(problems([w('a', 10, 0, 6, 2)])[0]).toMatch(/past the 12 columns/);
    expect(problems([w('a', 0, 0, 2, 2, 'nope')])[0]).toMatch(/isn't on this board/);
    expect(problems([w('p', 0, 0, 6, 2), w('c', 0, 0, 2, 2, 'p')])[0]).toMatch(/Only sections/);
    expect(problems([section('s', 0, 0, 4, 4), w('c', 2, 0, 3, 1, 's')])[0]).toMatch(
      /past the 4 columns/,
    );
    const loop = [
      { ...section('x', 0, 0, 6, 2), parentId: 'y' },
      { ...section('y', 0, 0, 6, 2), parentId: 'x' },
    ];
    expect(problems(loop)[0]).toMatch(/loop/);
    const deep = [
      section('s1', 0, 0, 12, 9),
      { ...section('s2', 0, 0, 12, 6), parentId: 's1' },
      { ...section('s3', 0, 0, 12, 4), parentId: 's2' },
      { ...section('s4', 0, 0, 12, 2), parentId: 's3' },
    ];
    expect(problems(deep)).toEqual(['Sections nest at most 3 deep.']);
  });
});
