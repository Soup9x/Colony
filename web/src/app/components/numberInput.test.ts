import { describe, expect, it } from 'vitest';
import { parseNumberInput } from './numberInput.js';

describe('parseNumberInput', () => {
  it.each([
    ['-86.2484', -86.2484],
    ['\u221286.2484', -86.2484], // typographic minus, as maps and Wikipedia write it
    ['\u201386.2484', -86.2484], // en dash
    [' -86.2484 ', -86.2484],
    ['43.2342', 43.2342],
    ['+12', 12],
    ['.5', 0.5],
    ['1e3', 1000],
    ['86,2484', 86.2484],
    ['0', 0],
  ])('reads %j as %d', (text, want) => {
    expect(parseNumberInput(text)).toBe(want);
  });

  it.each(['abc', '-', '1.2.3', '1,234.5', '12-3', '86.2484° W', '--1'])(
    'refuses %j instead of guessing',
    (text) => {
      expect(parseNumberInput(text)).toBeNaN();
    },
  );

  it('is undefined when empty', () => {
    expect(parseNumberInput('  ')).toBeUndefined();
  });

  it.each([
    ['86.2484° W', 'longitude', -86.2484],
    ['86.2484W', 'longitude', -86.2484],
    ['W 86.2484', 'longitude', -86.2484],
    ['\u221286.2484', 'longitude', -86.2484],
    ['151.2° E', 'longitude', 151.2],
    ['43.2342° N', 'latitude', 43.2342],
    ['33.87 S', 'latitude', -33.87],
  ] as const)('reads coordinate %j (%s) as %d', (text, kind, want) => {
    expect(parseNumberInput(text, kind)).toBe(want);
  });

  it.each([
    ['43.2 E', 'latitude'],
    ['86.2 N', 'longitude'],
    ['-86.2 W', 'longitude'],
  ] as const)('refuses coordinate %j (%s)', (text, kind) => {
    expect(parseNumberInput(text, kind)).toBeNaN();
  });
});
