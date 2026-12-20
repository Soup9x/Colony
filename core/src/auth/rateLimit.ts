/**
 * In-memory failure limiter for sign-in, setup code and 2FA attempts.
 * After `max` failures inside `windowMs`, the key is locked; each further lockout doubles
 * (up to `maxLockMs`). In memory is fine: Colony runs as a single replica, and a restart
 * resetting counters is acceptable.
 */
const MAX_WAITING = 10;

export class FailureLimiter {
  readonly #entries = new Map<
    string,
    { failures: number[]; lockedUntil: number; lockouts: number }
  >();

  readonly #queues = new Map<string, { tail: Promise<void>; size: number }>();

  constructor(
    private readonly opts: { max: number; windowMs: number; lockMs: number; maxLockMs: number },
    private readonly now: () => number = Date.now,
  ) {}

  /** Seconds until the key may try again, or 0 if allowed now. */
  retryAfter(key: string): number {
    const e = this.#entries.get(key);
    if (!e) return 0;
    const wait = e.lockedUntil - this.now();
    return wait > 0 ? Math.ceil(wait / 1000) : 0;
  }

  fail(key: string): void {
    const t = this.now();
    const e = this.#entries.get(key) ?? { failures: [], lockedUntil: 0, lockouts: 0 };
    e.failures = e.failures.filter((f) => t - f < this.opts.windowMs);
    e.failures.push(t);
    if (e.failures.length >= this.opts.max) {
      e.lockedUntil = t + Math.min(this.opts.lockMs * 2 ** e.lockouts, this.opts.maxLockMs);
      e.lockouts++;
      e.failures = [];
    }
    this.#entries.set(key, e);
    if (this.#entries.size > 10_000) this.#prune(t);
  }

  reset(key: string): void {
    this.#entries.delete(key);
  }

  /**
   * One attempt at a time per key: resolves with a `release` to call when the attempt has
   * been counted. Without it, requests sent together all pass `retryAfter` before any of
   * them fails, so a burst gets far more guesses than `max`. Null when too many are waiting.
   */
  async lock(key: string): Promise<(() => void) | null> {
    const q = this.#queues.get(key) ?? { tail: Promise.resolve(), size: 0 };
    if (q.size >= MAX_WAITING) return null;
    this.#queues.set(key, q);
    q.size++;
    const before = q.tail;
    let done!: () => void;
    q.tail = new Promise<void>((r) => (done = r));
    await before;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--q.size === 0) this.#queues.delete(key);
      done();
    };
  }

  #prune(t: number) {
    for (const [k, e] of this.#entries) {
      if (e.lockedUntil < t && e.failures.every((f) => t - f >= this.opts.windowMs))
        this.#entries.delete(k);
    }
  }
}

const MIN = 60_000;
/** The limiters the auth routes use. Created per app so tests stay isolated. */
export function createLimiters() {
  return {
    /** Per (ip, username): 5 bad passwords per 15 min, then 1, 2, 4 … 15 min lockouts. */
    login: new FailureLimiter({ max: 5, windowMs: 15 * MIN, lockMs: MIN, maxLockMs: 15 * MIN }),
    /** Per ip across usernames, to slow down spraying. */
    loginIp: new FailureLimiter({
      max: 20,
      windowMs: 15 * MIN,
      lockMs: 5 * MIN,
      maxLockMs: 60 * MIN,
    }),
    /** Per ip: setup code guesses. */
    setup: new FailureLimiter({
      max: 10,
      windowMs: 15 * MIN,
      lockMs: 5 * MIN,
      maxLockMs: 60 * MIN,
    }),
    /** Per ip: bad agent enrollment tokens. */
    agentEnroll: new FailureLimiter({
      max: 10,
      windowMs: 15 * MIN,
      lockMs: 5 * MIN,
      maxLockMs: 60 * MIN,
    }),
    /** Per ip: bad agent credentials (a revoked agent retries every few minutes). */
    agentAuth: new FailureLimiter({
      max: 30,
      windowMs: 15 * MIN,
      lockMs: 5 * MIN,
      maxLockMs: 60 * MIN,
    }),
    /** Per ip: bad API keys. */
    apiKey: new FailureLimiter({
      max: 20,
      windowMs: 15 * MIN,
      lockMs: 5 * MIN,
      maxLockMs: 60 * MIN,
    }),
    /** Per ip: bad webhook tokens. */
    webhook: new FailureLimiter({
      max: 20,
      windowMs: 15 * MIN,
      lockMs: 5 * MIN,
      maxLockMs: 60 * MIN,
    }),
    /** Per user: second-factor codes. */
    mfa: new FailureLimiter({ max: 5, windowMs: 15 * MIN, lockMs: MIN, maxLockMs: 15 * MIN }),
  };
}
export type Limiters = ReturnType<typeof createLimiters>;
