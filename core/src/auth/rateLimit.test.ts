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

  it('lets one attempt per key through at a time', async () => {
    const l = new FailureLimiter({ max: 3, windowMs: 1000, lockMs: 1000, maxLockMs: 1000 });
    let passed = 0;
    const guess = async () => {
      const release = await l.lock('u');
      if (!release) return;
      try {
        if (l.retryAfter('u') > 0) return;
        passed++;
        await new Promise((r) => setTimeout(r, 1));
        l.fail('u');
      } finally {
        release();
      }
    };
    await Promise.all(Array.from({ length: 8 }, guess));
    expect(passed).toBe(3);
    // A flood is turned away instead of queued without end; another key isn't held up.
    const held = await l.lock('u');
    const waiting = Array.from({ length: 9 }, () => l.lock('u'));
    expect(await l.lock('u')).toBeNull();
    expect(await l.lock('other')).toBeTypeOf('function');
    held!();
    for (const w of waiting) (await w)!();
    expect(await l.lock('u')).toBeTypeOf('function');
  });
});
