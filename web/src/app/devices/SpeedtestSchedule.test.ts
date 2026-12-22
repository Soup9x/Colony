import { describe, expect, it } from 'vitest';
import { anHourApart, suggestTime } from './SpeedtestSchedule.js';

describe('speed test times', () => {
  it('are at least an hour apart, around midnight too', () => {
    expect(anHourApart(['03:00'])).toBe(true);
    expect(anHourApart(['20:00', '03:00', '04:00'])).toBe(true);
    expect(anHourApart(['03:00', '03:45'])).toBe(false);
    expect(anHourApart(['23:30', '00:15'])).toBe(false);
  });

  it('suggests a time that fits', () => {
    expect(suggestTime([])).toBe('03:00');
    expect(suggestTime(['03:00'])).toBe('04:00');
    expect(suggestTime(['03:30'])).toBe('05:00');
    expect(suggestTime(['23:00'])).toBe('00:00');
  });
});
