import { describe, expect, it } from 'vitest';
import { isHidden, nudge, place, widen, withPositions, type WindowInfo } from './layout.js';

const win = (key: string, over: Partial<WindowInfo> = {}): WindowInfo => ({
  key,
  wide: false,
  empty: false,
  ...over,
});
const brief = (p: ReturnType<typeof place>) => p.map((i) => [i.key, i.x, i.w]);

describe('device page layout', () => {
  it('fills rows in order, and widens a window that is alone in its row', () => {
    const p = place(
      [win('agent'), win('reads'), win('ups'), win('system', { wide: true }), win('disks')],
      {},
    );
    expect(brief(p)).toEqual([
      ['agent', 0, 6],
      ['reads', 6, 6],
      ['ups', 0, 12],
      ['system', 0, 12],
      ['disks', 0, 12],
    ]);
    const y = Object.fromEntries(p.map((i) => [i.key, i.y]));
    expect(y.agent).toBe(y.reads);
    expect(y.reads! < y.ups! && y.ups! < y.system! && y.system! < y.disks!).toBe(true);
  });

  it('leaves out windows with nothing to show, unless someone asked for them', () => {
    const empty = win('disks', { empty: true });
    expect(isHidden(empty, {})).toBe(true);
    expect(isHidden(empty, { disks: { x: 0, y: 0, w: 6, hidden: false } })).toBe(false);
    expect(isHidden(win('ups'), { ups: { x: 0, y: 0, w: 6, hidden: true } })).toBe(true);
    expect(brief(place([win('agent'), empty], {}))).toEqual([['agent', 0, 12]]);
  });

  it('keeps saved places and puts new windows below them', () => {
    const p = place([win('agent'), win('new')], { agent: { x: 4, y: 10, w: 5, h: 30 } });
    expect(p[0]).toEqual({ key: 'agent', x: 4, y: 10, w: 5, h: 30 });
    expect(p[1]!.y).toBeGreaterThan(10);
  });

  it("takes positions from the grid, not the height it gave to a window's content", () => {
    const l = withPositions({ a: { x: 0, y: 0, w: 6, h: 20 } }, [
      { i: 'a', x: 6, y: 0, w: 6, h: 20 },
      { i: 'b', x: 0, y: 0, w: 6, h: 44 },
    ]);
    expect(l).toEqual({ a: { x: 6, y: 0, w: 6, h: 20 }, b: { x: 0, y: 0, w: 6 } });
  });

  it('moves and resizes a step at a time from the keyboard', () => {
    const items = [
      { i: 'a', x: 0, y: 0, w: 6, h: 10 },
      { i: 'b', x: 6, y: 0, w: 6, h: 30 },
      { i: 'c', x: 0, y: 10, w: 6, h: 5 },
    ];
    const at = (l: typeof items, k: string) => l.find((i) => i.i === k)!;
    const up = nudge(items, 'c', 'up');
    expect([at(up, 'c').y, at(up, 'a').y]).toEqual([0, 5]);
    expect(at(nudge(items, 'a', 'down'), 'a').y).toBe(5);
    expect(nudge(items, 'a', 'up')).toEqual(items); // already on top
    expect(at(nudge(items, 'b', 'right'), 'b').x).toBe(6); // at the edge
    expect(at(widen(items, 'a', 1), 'a').w).toBe(7);
    expect(at(widen(items, 'b', 1), 'b').w).toBe(6);
    expect(at(widen([{ ...items[0]!, w: 3 }], 'a', -1), 'a').w).toBe(3);
  });
});
