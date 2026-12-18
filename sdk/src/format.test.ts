import { describe, expect, it } from 'vitest';
import { createFormat, DEFAULT_FORMAT_PREFS } from './format.ts';

const t = Date.UTC(2026, 11, 17, 21, 5); // 2026-12-17 21:05 UTC

describe('format', () => {
  it('formats dates and times in the configured zone and style', () => {
    const f = createFormat({
      ...DEFAULT_FORMAT_PREFS,
      timezone: 'Europe/Berlin',
      dateFormat: 'DD.MM.YYYY',
    });
    expect(f.dateTime(t)).toBe('17.12.2026 22:05');
    const us = createFormat({
      ...DEFAULT_FORMAT_PREFS,
      timezone: 'America/New_York',
      timeFormat: '12h',
      dateFormat: 'MM/DD/YYYY',
    });
    expect(us.dateTime(t)).toBe('12/17/2026 4:05 PM');
    expect(
      createFormat({ ...DEFAULT_FORMAT_PREFS, timeFormat: '12h' }).time(Date.UTC(2026, 0, 1, 0, 7)),
    ).toBe('12:07 AM');
  });

  it('formats bytes in IEC or SI units', () => {
    expect(createFormat(DEFAULT_FORMAT_PREFS).bytes(1536)).toBe('1.5 KiB');
    expect(createFormat({ ...DEFAULT_FORMAT_PREFS, dataUnit: 'si' }).bytes(1_500_000)).toBe(
      '1.5 MB',
    );
    expect(createFormat(DEFAULT_FORMAT_PREFS).bytes(512)).toBe('512 B');
  });

  it('converts temperatures', () => {
    expect(createFormat(DEFAULT_FORMAT_PREFS).temperature(21.5)).toBe('21.5 °C');
    expect(createFormat({ ...DEFAULT_FORMAT_PREFS, temperatureUnit: 'F' }).temperature(20)).toBe(
      '68 °F',
    );
  });

  it('formats relative times and durations', () => {
    const f = createFormat(DEFAULT_FORMAT_PREFS, () => t);
    expect(f.relative(t - 3 * 60_000)).toBe('3 min. ago');
    expect(f.relative(t + 2 * 3_600_000)).toBe('in 2 hr.');
    expect(f.relative(t - 10_000)).toBe('now');
    expect(f.duration(90_061_000)).toBe('1d 1h 1m');
    expect(f.duration(42_000)).toBe('42s');
    expect(f.percent(0.427)).toBe('43%');
  });
});
