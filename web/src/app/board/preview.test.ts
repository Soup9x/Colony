import { describe, expect, it } from 'vitest';
import type { BoardDoc, BoardItem, WidgetType } from '../api.js';
import { MAX_ROWS, MIN_ROWS, previewOf, tileIcon } from './preview.js';

const item = (
  id: string,
  [x, y, w, h]: [number, number, number, number],
  over: Partial<BoardItem> = {},
): BoardItem => ({
  id,
  parentId: null,
  kind: 'widget',
  widget: 'essentials.clock',
  options: {},
  appearance: {},
  layout: { lg: { x, y, w, h } },
  collapsed: false,
  ...over,
});
const section = (
  id: string,
  pos: [number, number, number, number],
  over: Partial<BoardItem> = {},
) => item(id, pos, { kind: 'section', widget: null, ...over });
const preview = (items: BoardItem[], collapsed?: Record<string, boolean>) => {
  const p = previewOf(
    { items: items as BoardDoc['items'], options: {}, columns: { lg: 12, md: 8, sm: 4 } },
    collapsed,
  );
  return { ...p, at: (id: string) => p.tiles.find((x) => x.item.id === id) };
};

describe('previewOf', () => {
  it('puts every item where the desktop layout has it', () => {
    const p = preview([item('a', [0, 0, 8, 2]), item('b', [8, 0, 4, 3])]);
    expect(p.columns).toBe(12);
    expect(p.at('b')).toMatchObject({ x: 8, y: 0, w: 4, h: 3 });
    expect(p).toMatchObject({ rows: MIN_ROWS, cut: false });
  });

  it('draws what is in a section inside its frame', () => {
    const p = preview([
      section('s', [6, 0, 6, 3]),
      item('in', [0, 0, 6, 9], { parentId: 's' }),
      item('below', [0, 9, 6, 1], { parentId: 's' }),
      section('empty', [0, 0, 6, 2]),
    ]);
    const s = p.at('s')!;
    const inner = p.at('in')!;
    expect(s.filled).toBe(true);
    expect(p.at('empty')!.filled).toBe(false);
    expect(inner.x).toBeGreaterThan(s.x);
    expect(inner.x + inner.w).toBeLessThan(s.x + s.w);
    expect(inner.y).toBeGreaterThan(s.y);
    expect(inner.y + inner.h).toBeLessThan(s.y + s.h);
    // Scrolled out of view in the section.
    expect(p.at('below')).toBeUndefined();
  });

  it('folds sections as this browser last had them, and moves the rest up', () => {
    const items = [
      section('s', [0, 0, 12, 5]),
      item('in', [0, 0, 2, 2], { parentId: 's' }),
      item('after', [0, 5, 4, 2]),
    ];
    expect(preview(items).at('after')!.y).toBe(5);
    const folded = preview(items, { s: true });
    expect(folded.at('s')).toMatchObject({ h: 1, filled: false });
    expect(folded.at('in')).toBeUndefined();
    expect(folded.at('after')!.y).toBe(1);
  });

  it('squeezes a long board, then cuts it off', () => {
    expect(preview([item('a', [0, 0, 4, 10])])).toMatchObject({ rows: 10, cut: false });
    const long = preview([item('a', [0, 0, 4, 20]), item('b', [0, 20, 4, 2])]);
    expect(long).toMatchObject({ rows: MAX_ROWS, cut: true });
    expect(long.at('b')).toBeUndefined();
  });
});

describe('tileIcon', () => {
  const tile = {
    optionsSchema: {
      type: 'object',
      properties: { logo: { type: 'string', format: 'colony-icon' } },
    },
  } as unknown as WidgetType;

  it("prefers the app's logo, then the item's icon, then the widget's glyph", () => {
    const it0 = item('a', [0, 0, 1, 1], {
      widget: 'apps.tile',
      options: { logo: 'di:plex.svg' },
      appearance: { icon: 'di:other.svg' },
    });
    expect(tileIcon(it0, tile).icon).toBe('di:plex.svg');
    expect(tileIcon({ ...it0, options: {} }, tile).icon).toBe('di:other.svg');
    // Also when the module is off.
    expect(tileIcon(item('b', [0, 0, 1, 1]), undefined)).toEqual({ icon: null, glyph: 'clock' });
    expect(tileIcon(section('s', [0, 0, 1, 1]), undefined).glyph).toBe('section');
  });
});
