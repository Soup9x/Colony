import { describe, expect, it } from 'vitest';
import type { BoardItem } from '../api.js';
import { placeItems } from './placement.js';

let n = 0;
const id = () => `n${++n}`;
const existing = [
  {
    id: 'old',
    parentId: null,
    kind: 'widget',
    widget: 'x.y',
    title: null,
    options: {},
    appearance: {},
    layout: { lg: { x: 0, y: 0, w: 12, h: 3 } },
    collapsed: false,
    integrationId: null,
  },
] as unknown as BoardItem[];

describe('placeItems', () => {
  it('flows new items in rows below what is there', () => {
    n = 0;
    const out = placeItems(
      existing,
      12,
      [5, 5, 5].map(() => ({ kind: 'widget' as const, widget: 'apps.tile', w: 5, h: 2 })),
      id,
    );
    expect(out.slice(1).map((i) => i.layout.lg)).toEqual([
      { x: 0, y: 3, w: 5, h: 2 },
      { x: 5, y: 3, w: 5, h: 2 },
      { x: 0, y: 5, w: 5, h: 2 },
    ]);
  });

  it('puts items into a section added in the same request, which grows to hold them', () => {
    n = 0;
    const out = placeItems(
      [],
      12,
      [
        { ref: 'media', kind: 'section', title: 'Media', w: 12, h: 1 },
        { parent: 'media', kind: 'widget', widget: 'apps.tile', w: 6, h: 2 },
        { parent: 'media', kind: 'widget', widget: 'apps.tile', w: 6, h: 2 },
        { parent: 'media', kind: 'widget', widget: 'apps.tile', w: 20, h: 1 },
      ],
      id,
    );
    expect(out[0]).toMatchObject({ kind: 'section', title: 'Media', layout: { lg: { h: 4 } } });
    expect(out.slice(1).map((i) => [i.parentId, i.layout.lg])).toEqual([
      ['n1', { x: 0, y: 0, w: 6, h: 2 }],
      ['n1', { x: 6, y: 0, w: 6, h: 2 }],
      ['n1', { x: 0, y: 2, w: 12, h: 1 }], // clamped to the section's width
    ]);
  });

  it('refuses unknown parents', () => {
    expect(() => placeItems([], 12, [{ parent: 'nope', kind: 'widget', w: 1, h: 1 }])).toThrow(
      'No section',
    );
  });
});
