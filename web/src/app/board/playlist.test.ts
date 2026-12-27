import { expect, it } from 'vitest';
import i18n from '../../i18n/index.js';
import { moved, timeLabel } from './playlist.js';

it('names times in the largest unit that fits', async () => {
  await i18n.changeLanguage('en');
  const label = (s: number) => timeLabel(i18n.t, s);
  expect([30, 60, 90, 120, 3600].map(label)).toEqual([
    '30 seconds',
    '1 minute',
    '90 seconds',
    '2 minutes',
    '1 hour',
  ]);
});

it('moves an entry up and down', () => {
  expect(moved(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
  expect(moved(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
});
