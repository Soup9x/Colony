import { describe, expect, it } from 'vitest';
import { browserName } from './browserName.js';
import { endsAt } from './session.js';

describe('when a session ends', () => {
  const now = 1_000_000_000;
  const timeout = { idleSec: 1800, endsInSec: 600, maxEndsInSec: null };

  it('goes by the server, or by a later use in another tab', () => {
    expect(endsAt(timeout, now, 0)).toEqual({ at: now + 600_000, final: false });
    expect(endsAt(timeout, now, now + 5000)).toEqual({ at: now + 1_805_000, final: false });
  });

  it('never goes past the longest time a sign-in lasts', () => {
    const capped = { ...timeout, maxEndsInSec: 900 };
    expect(endsAt(capped, now, now + 5000)).toEqual({ at: now + 900_000, final: true });
  });
});

describe('browser names', () => {
  it('names common browsers and leaves the rest open', () => {
    const chrome =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
    expect(browserName(chrome)).toEqual({ browser: 'Chrome', system: 'Windows' });
    expect(browserName(`${chrome} Edg/140.0.0.0`).browser).toBe('Edge');
    expect(
      browserName(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1',
      ),
    ).toEqual({ browser: 'Safari', system: 'iPhone' });
    expect(browserName('something else')).toEqual({});
    expect(browserName(null)).toEqual({});
  });
});
