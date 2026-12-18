import { Cron } from 'croner';

/**
 * In-memory recurring callbacks for core services and modules (ARCHITECTURE §5.7).
 * Every run has a timeout, overlapping runs are skipped, errors are reported, not thrown.
 * Durable work with retries belongs in the job queue instead.
 */

export interface ScheduleOptions {
  /** Owner key, e.g. `module:hello` or `core`; cancelAll(owner) clears them. */
  owner: string;
  name?: string;
  timeoutMs?: number;
  onError?: (err: unknown) => void;
}

interface Entry {
  owner: string;
  name: string;
  stop(): void;
}

/** "30s", "5m", "1h", "1d" or milliseconds → ms. */
export function parseInterval(v: string | number): number {
  if (typeof v === 'number') return v;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/.exec(v.trim());
  if (!m) throw new Error(`Invalid interval "${v}". Use e.g. "30s", "5m", "1h" or milliseconds.`);
  const n = Number(m[1]);
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as 'ms'];
  return Math.round(n * unit);
}

export class Scheduler {
  private readonly entries = new Map<string, Entry>();
  private seq = 0;

  constructor(private readonly timezone: () => string = () => 'UTC') {}

  /** Wraps fn with overlap protection and a timeout. */
  private runner(fn: () => unknown, opts: ScheduleOptions) {
    let running = false;
    const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
    return async () => {
      if (running) return; // skip overlapping runs
      running = true;
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          Promise.resolve().then(fn),
          new Promise((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new Error(`${opts.name ?? 'scheduled task'} timed out after ${timeoutMs} ms`),
                ),
              timeoutMs,
            );
          }),
        ]);
      } catch (err) {
        opts.onError?.(err);
      } finally {
        clearTimeout(timer);
        running = false;
      }
    };
  }

  every(interval: string | number, fn: () => unknown, opts: ScheduleOptions): string {
    const ms = parseInterval(interval);
    if (!(ms >= 1000)) throw new Error('Intervals must be at least 1 second.');
    if (ms > 2 ** 31 - 1) throw new Error('Intervals must be under 24 days; use cron for longer.');
    const run = this.runner(fn, { timeoutMs: Math.min(ms, 5 * 60_000), ...opts });
    const timer = setInterval(() => void run(), ms);
    timer.unref();
    return this.add(opts, () => clearInterval(timer));
  }

  cron(expr: string, fn: () => unknown, opts: ScheduleOptions): string {
    const run = this.runner(fn, opts);
    let job: Cron;
    try {
      job = new Cron(expr, { timezone: this.timezone(), unref: true, protect: true }, () => run());
    } catch (err) {
      throw new Error(`Invalid cron expression "${expr}": ${(err as Error).message}`, {
        cause: err,
      });
    }
    return this.add(opts, () => job.stop());
  }

  private add(opts: ScheduleOptions, stop: () => void): string {
    const id = `t${++this.seq}`;
    this.entries.set(id, { owner: opts.owner, name: opts.name ?? id, stop });
    return id;
  }

  cancel(id: string): void {
    this.entries.get(id)?.stop();
    this.entries.delete(id);
  }

  cancelAll(owner: string): void {
    for (const [id, e] of this.entries) if (e.owner === owner) this.cancel(id);
  }

  count(owner: string): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.owner === owner) n++;
    return n;
  }

  list(): { id: string; owner: string; name: string }[] {
    return [...this.entries].map(([id, e]) => ({ id, owner: e.owner, name: e.name }));
  }
}
