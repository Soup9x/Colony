import { describe, expect, it } from 'vitest';
import { FailureLimiter } from './rateLimit.js';

describe('FailureLimiter', () => {
  it('locks after max failures and doubles the lockout each time', () => {
    let now = 0;
    const l = new FailureLimiter(
      { max: 3, windowMs: 1000, lockMs: 100, maxLockMs: 250 },
      () => now,
    );
    l.fail('k');
    l.fail('k');
    expect(l.retryAfter('k')).toBe(0);
    l.fail('k');
    expect(l.retryAfter('k')).toBe(1); // 100 ms → rounds up to 1 s
    now = 101;
    expect(l.retryAfter('k')).toBe(0);
    l.fail('k');
    l.fail('k');
    l.fail('k');
    now += 150; // second lockout is 200 ms
    expect(l.retryAfter('k')).toBeGreaterThan(0);
    now += 60;
    expect(l.retryAfter('k')).toBe(0);
  });

  it('forgets failures outside the window and on reset', () => {
    let now = 0;
    const l = new FailureLimiter(
      { max: 2, windowMs: 100, lockMs: 1000, maxLockMs: 1000 },
      () => now,
    );
    l.fail('a');
    now = 200;
    l.fail('a');
    expect(l.retryAfter('a')).toBe(0);
    l.fail('b');
    l.reset('b');
    l.fail('b');
    expect(l.retryAfter('b')).toBe(0);
  });
});
