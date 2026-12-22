import { describe, expect, it } from 'vitest';
import { DEFAULT_SPEEDTEST, nextRun, SpeedtestInput } from './speedtest.js';

const at = (s: string) => Date.parse(s);
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const daily = (...times: string[]) => ({ ...DEFAULT_SPEEDTEST, mode: 'times' as const, times });
const now = at('2026-06-01T12:00:00Z');

describe('nextRun', () => {
  it('runs at once the first time, then an interval after the last run', () => {
    expect(nextRun(DEFAULT_SPEEDTEST, null, now, 'UTC')).toBe(now);
    const last = at('2026-06-01T10:30:00Z');
    expect(iso(nextRun(DEFAULT_SPEEDTEST, last, now, 'UTC'))).toBe('2026-06-01T13:30:00.000Z');
    expect(iso(nextRun({ ...DEFAULT_SPEEDTEST, everyHours: 24 }, last, now, 'UTC'))).toBe(
      '2026-06-02T10:30:00.000Z',
    );
  });

  it('never runs while paused', () => {
    expect(nextRun({ ...DEFAULT_SPEEDTEST, enabled: false }, null, now, 'UTC')).toBeNull();
    expect(nextRun({ ...daily('12:00'), enabled: false }, null, now, 'UTC')).toBeNull();
  });

  it('runs at set times in the time zone, across daylight saving', () => {
    const s = daily('03:00', '20:00');
    // New York is UTC-4 in June and UTC-5 in December.
    expect(iso(nextRun(s, null, now, 'America/New_York'))).toBe('2026-06-02T00:00:00.000Z');
    const winter = at('2026-12-01T06:00:00Z');
    expect(iso(nextRun(s, null, winter, 'America/New_York'))).toBe('2026-12-01T08:00:00.000Z');
  });

  it('catches up a time missed less than an hour ago, once', () => {
    const s = daily('11:30');
    expect(iso(nextRun(s, null, now, 'UTC'))).toBe('2026-06-01T11:30:00.000Z');
    expect(iso(nextRun(s, at('2026-06-01T11:30:20Z'), now, 'UTC'))).toBe(
      '2026-06-02T11:30:00.000Z',
    );
    expect(iso(nextRun(daily('10:30'), null, now, 'UTC'))).toBe('2026-06-02T10:30:00.000Z');
  });

  it("doesn't catch up a time from before the schedule was saved", () => {
    const s = { ...daily('11:30'), since: '2026-06-01T11:59:00Z' };
    expect(iso(nextRun(s, null, now, 'UTC'))).toBe('2026-06-02T11:30:00.000Z');
  });
});

describe('SpeedtestInput', () => {
  const ok = (v: object) =>
    SpeedtestInput.safeParse({ ...DEFAULT_SPEEDTEST, mode: 'times', ...v }).success;

  it('sorts the times and wants them an hour apart, around midnight too', () => {
    expect(SpeedtestInput.parse(daily('20:00', '03:00')).times).toEqual(['03:00', '20:00']);
    expect(ok({ times: ['03:00', '04:00'] })).toBe(true);
    expect(ok({ times: ['03:00', '03:30'] })).toBe(false);
    expect(ok({ times: ['03:00', '03:00'] })).toBe(false);
    expect(ok({ times: ['23:30', '00:15'] })).toBe(false);
  });

  it('refuses no times, bad times and intervals under an hour', () => {
    expect(ok({ times: [] })).toBe(false);
    expect(ok({ times: ['24:00'] })).toBe(false);
    expect(ok({ mode: 'interval', everyHours: 0 })).toBe(false);
  });
});
