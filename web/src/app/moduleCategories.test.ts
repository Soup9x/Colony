import { expect, it } from 'vitest';
import en from '../i18n/en.json';
import { byCategory, CATEGORIES, moduleCategory } from './moduleCategories.js';

it('every official module has a category', () => {
  const manifests = import.meta.glob<{ id: string }>('../../../modules/*/manifest.json', {
    eager: true,
    import: 'default',
  });
  const official = Object.values(manifests).filter((m) => m.id !== 'hello');
  expect(official.length).toBeGreaterThan(5);
  expect(official.filter((m) => moduleCategory(m.id) === 'other').map((m) => m.id)).toEqual([]);
});

it('every category has a name', () => {
  expect(Object.keys(en.moduleCategory).sort()).toEqual([...CATEGORIES].sort());
});

it('keeps the order, leaves out empty ones, and puts unknown modules last', () => {
  const ids = (list: string[]) => byCategory(list.map((id) => ({ id })));
  expect(ids(['constructor', 'media', 'mine', 'hosts'])).toEqual([
    { key: 'servers', items: [{ id: 'hosts' }] },
    { key: 'media', items: [{ id: 'media' }] },
    { key: 'other', items: [{ id: 'constructor' }, { id: 'mine' }] },
  ]);
});
