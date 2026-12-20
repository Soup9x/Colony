import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api.js';
import { makeQueryClient, retryDelay, retryQuery, STARTING_PATIENCE_MS } from './queryClient.js';

const starting = new ApiError(503, 'starting', 'Colony is starting.', 2);

describe('query retries', () => {
  afterEach(() => vi.useRealTimers());

  it('gives up at once on answers that will not change', () => {
    expect(retryQuery(0, new ApiError(401, 'unauthorized', 'x'))).toBe(false);
    expect(retryQuery(0, new ApiError(404, 'not_found', 'x'))).toBe(false);
  });

  it('tries server errors and network blips twice more, backing off', () => {
    for (const err of [new ApiError(500, 'internal', 'x'), new TypeError('Failed to fetch')]) {
      expect(retryQuery(0, err)).toBe(true);
      expect(retryQuery(1, err)).toBe(true);
      expect(retryQuery(2, err)).toBe(false);
    }
    expect(retryDelay(0, new TypeError('x'))).toBe(1000);
    expect(retryDelay(1, new TypeError('x'))).toBe(2000);
  });

  it('keeps asking while Colony is starting, as often as the server says', () => {
    expect(retryDelay(7, starting)).toBe(2000);
    expect(retryDelay(0, new ApiError(503, 'starting', 'x', 10))).toBe(10_000);
    // No (or a silly) retryAfter still waits a sensible time.
    expect(retryDelay(0, new ApiError(503, 'starting', 'x'))).toBe(2000);
    expect(retryDelay(0, new ApiError(503, 'starting', 'x', 9999))).toBe(30_000);
    expect(retryQuery(50, starting)).toBe(true);
    expect(retryQuery(STARTING_PATIENCE_MS / 2000, starting)).toBe(false);
  });

  it('a query started during a restart ends with the data, not an error', async () => {
    vi.useFakeTimers();
    const qc = makeQueryClient();
    let calls = 0;
    const result = qc.fetchQuery({
      queryKey: ['x'],
      queryFn: () => (++calls <= 5 ? Promise.reject(starting) : Promise.resolve('ready')),
    });
    await vi.advanceTimersByTimeAsync(5 * 2000);
    await expect(result).resolves.toBe('ready');
    expect(calls).toBe(6);
    qc.clear();
  });
});
