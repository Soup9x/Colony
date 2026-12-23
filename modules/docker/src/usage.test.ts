import { describe, expect, it } from 'vitest';
import { usageText } from './usage.ts';

const f = { bytes: (n: number) => `${n / 1e6} MB` };

describe('usageText', () => {
  it('shows CPU and memory on one line', () => {
    expect(usageText({ cpuPercent: 2.54, memBytes: 340e6 }, f)).toBe('2.5% · 340 MB');
    expect(usageText({ cpuPercent: 0, memBytes: 340e6 }, f)).toBe('0.0% · 340 MB');
  });

  it('leaves out what was not measured, and is empty for a stopped container', () => {
    expect(usageText({ memBytes: 340e6 }, f)).toBe('340 MB');
    expect(usageText({ cpuPercent: 2.5, memBytes: 340e6 }, undefined)).toBe('2.5%');
    expect(usageText({}, f)).toBe('');
  });
});
