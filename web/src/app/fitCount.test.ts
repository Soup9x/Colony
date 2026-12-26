import { expect, it } from 'vitest';
import { fitCount } from './fitCount.js';

it('shows every tab when they fit, without room for the More button', () => {
  expect(fitCount([100, 100, 100], 4, 308, 70)).toBe(3);
  expect(fitCount([], 4, 0, 70)).toBe(0);
});

it('keeps room for the More button when one tab too many', () => {
  expect(fitCount([100, 100, 100], 4, 300, 70)).toBe(2);
  expect(fitCount([100, 100, 100], 4, 277, 70)).toBe(1);
});

it('never skips a wide tab to show a later one', () => {
  expect(fitCount([50, 200, 20], 4, 200, 70)).toBe(1);
});

it('puts every tab under More when there is no room at all', () => {
  expect(fitCount([100, 100], 4, 80, 70)).toBe(0);
});
