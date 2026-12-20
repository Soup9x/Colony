import http from 'node:http';
import https from 'node:https';
import { connect } from 'node:net';
import { and, asc, eq, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { checks } from '../db/schema/index.js';
import type { EventBus } from './events.js';

/**
 * HTTP checks run by the core (SPEC: Apps "status dot (simple HTTP check run by the core)
 * and optional ping time"). A module with the `checks` permission names a URL; the core
 * requests it on an interval and keeps state, HTTP status and timings. The module only
 * ever gets those results, never the response, so the permission can't be used to read
 * from hosts it wasn't allowed to fetch from.
 *
 * - up: any HTTP answer below 500 (a login page or 401 still means the app is alive);
 *   down: 5xx, timeout, refused, DNS failure.
 * - TLS certificates aren't verified: homelab apps often have self-signed ones, and nothing
 *   is read from the response.
 * - "ping" is the TCP connect time to the URL's host and port.
 */

export const CHECK_LIMITS = {
  perModule: 500,
  minIntervalSec: 30,
  maxIntervalSec: 3600,
  defaultIntervalSec: 60,
  timeoutMs: 8000,
  /** Probes running at once, whoever asked for them (the tick or a new check). */
  concurrency: 16,
  tickMs: 5000,
  /** Due checks a tick picks up; with the queue this bounds memory, not the rate. */
  batch: 500,
  /** Checks the module hasn't asked about for this long are dropped. */
  unusedMs: 86_400_000,
  /** `used_at` is refreshed at most this often. */
  touchMs: 3_600_000,
};

export type CheckState = 'up' | 'down' | 'unknown';

export interface CheckResult {
  key: string;
  url: string;
  intervalSec: number;
  state: CheckState;
  httpStatus: number | null;
  responseMs: number | null;
  connectMs: number | null;
  reason: string | null;
  checkedAt: string | null;
}

export class CheckError extends Error {
  constructor(
    readonly code: 'invalid' | 'limit',
    message: string,
  ) {
    super(message);
  }
}

type Row = typeof checks.$inferSelect;

const toResult = (r: Row): CheckResult => ({
  key: r.key,
  url: r.url,
  intervalSec: r.intervalSec,
  state: r.state,
  httpStatus: r.httpStatus,
  responseMs: r.responseMs,
  connectMs: r.connectMs,
  reason: r.reason,
  checkedAt: r.checkedAt?.toISOString() ?? null,
});

export function checkUrl(url: string): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new CheckError('invalid', `"${url.slice(0, 100)}" is not a URL.`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:')
    throw new CheckError('invalid', 'Only http(s) URLs can be checked.');
  if (u.username || u.password)
    throw new CheckError('invalid', "Checked URLs can't carry a user name or password.");
  return u;
}

export interface Probe {
  state: 'up' | 'down';
  httpStatus: number | null;
  responseMs: number | null;
  connectMs: number | null;
  reason: string | null;
}

/** One check: TCP connect time, then a GET whose headers decide up or down. */
export async function probe(url: string, timeoutMs = CHECK_LIMITS.timeoutMs): Promise<Probe> {
  const u = new URL(url);
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const connectMs = await tcpConnect(host, port, timeoutMs).catch(() => null);
  const started = performance.now();
  try {
    const status = await headersOf(u, timeoutMs);
    const responseMs = Math.round(performance.now() - started);
    return {
      state: status < 500 ? 'up' : 'down',
      httpStatus: status,
      responseMs,
      connectMs,
      reason: status < 500 ? null : `HTTP ${status}`,
    };
  } catch (err) {
    return {
      state: 'down',
      httpStatus: null,
      responseMs: null,
      connectMs,
      reason: describe(err),
    };
  }
}

function tcpConnect(host: string, port: number, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const s = connect({ host, port, timeout: timeoutMs });
    s.once('connect', () => {
      resolve(Math.max(0, Math.round(performance.now() - started)));
      s.destroy();
    });
    s.once('timeout', () => {
      s.destroy();
      reject(new Error('timeout'));
    });
    s.once('error', reject);
  });
}

function headersOf(u: URL, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      u,
      {
        method: 'GET',
        headers: { 'user-agent': 'Colony-check/1', accept: '*/*' },
        rejectUnauthorized: false,
        timeout: timeoutMs,
      },
      (res) => {
        resolve(res.statusCode ?? 0);
        res.destroy(); // the body is never read
      },
    );
    req.once('timeout', () => req.destroy(new Error('Timed out')));
    req.once('error', reject);
    req.end();
  });
}

function describe(err: unknown): string {
  const e = err as NodeJS.ErrnoException;
  switch (e.code) {
    case 'ECONNREFUSED':
      return 'Connection refused';
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'Host not found';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'Host unreachable';
    case 'ECONNRESET':
      return 'Connection reset';
    default:
      return (e.message || 'Check failed').slice(0, 200);
  }
}

/**
 * Runs tasks by id, at most `concurrency` at a time; the rest wait their turn. A finished task
 * starts the next one at once, so throughput follows how fast the probes answer and not the
 * tick. An id that is waiting or running isn't added twice.
 */
export class ProbeQueue {
  private readonly waiting = new Map<string, { task: () => Promise<void>; done: () => void }>();
  private readonly promises = new Map<string, Promise<void>>();
  private active = 0;

  constructor(private readonly concurrency: number) {}

  get size() {
    return this.promises.size;
  }

  has(id: string): boolean {
    return this.promises.has(id);
  }

  /** Resolves when the task has run (also when it failed, or was dropped by `clear`). */
  add(id: string, task: () => Promise<void>): Promise<void> {
    const known = this.promises.get(id);
    if (known) {
      // Still waiting: the newer task replaces it (a check whose URL just changed).
      const w = this.waiting.get(id);
      if (w) w.task = task;
      return known;
    }
    const p = new Promise<void>((done) => this.waiting.set(id, { task, done }));
    this.promises.set(id, p);
    this.pump();
    return p;
  }

  /** Forget what hasn't started. */
  clear(): void {
    for (const [id, w] of this.waiting) {
      this.promises.delete(id);
      w.done();
    }
    this.waiting.clear();
  }

  private pump(): void {
    for (const [id, w] of this.waiting) {
      if (this.active >= this.concurrency) return;
      this.waiting.delete(id);
      this.active++;
      void Promise.resolve()
        .then(() => w.task())
        .catch(() => {})
        .finally(() => {
          this.active--;
          this.promises.delete(id);
          w.done();
          this.pump();
        });
    }
  }
}

export class CheckService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly queue = new ProbeQueue(CHECK_LIMITS.concurrency);
  private readonly touched = new Map<string, number>();

  constructor(
    private readonly db: Db,
    private readonly bus: Pick<EventBus, 'publish'>,
    private readonly run: (url: string) => Promise<Probe> = (url) => probe(url),
  ) {}

  /** Create or update a check; returns its current result. */
  async ensure(
    moduleId: string,
    key: string,
    input: { url: string; intervalSec?: number },
  ): Promise<CheckResult> {
    const owner = `module:${moduleId}`;
    const url = checkUrl(input.url).toString();
    const intervalSec = Math.min(
      CHECK_LIMITS.maxIntervalSec,
      Math.max(CHECK_LIMITS.minIntervalSec, input.intervalSec ?? CHECK_LIMITS.defaultIntervalSec),
    );
    const [existing] = await this.db
      .select()
      .from(checks)
      .where(and(eq(checks.owner, owner), eq(checks.key, key)));
    if (existing && existing.url === url && existing.intervalSec === intervalSec) {
      await this.touch(existing);
      return toResult(existing);
    }
    if (!existing) {
      const n = await this.db.$count(checks, eq(checks.owner, owner));
      if (n >= CHECK_LIMITS.perModule)
        throw new CheckError(
          'limit',
          `A module can have at most ${CHECK_LIMITS.perModule} checks.`,
        );
    }
    const [row] = await this.db
      .insert(checks)
      .values({ owner, key, url, intervalSec })
      .onConflictDoUpdate({
        target: [checks.owner, checks.key],
        set: {
          url,
          intervalSec,
          usedAt: new Date(),
          // A new URL starts over.
          ...(existing && existing.url !== url
            ? {
                state: 'unknown' as const,
                httpStatus: null,
                responseMs: null,
                connectMs: null,
                reason: null,
                checkedAt: null,
              }
            : {}),
        },
      })
      .returning();
    // Run it soon, in the same queue as everything else: a module that creates hundreds of
    // checks at once doesn't open hundreds of connections.
    if (!existing || existing.url !== url) void this.enqueue(row!);
    return toResult(row!);
  }

  async get(moduleId: string, key: string): Promise<CheckResult | null> {
    const [row] = await this.db
      .select()
      .from(checks)
      .where(and(eq(checks.owner, `module:${moduleId}`), eq(checks.key, key)));
    if (!row) return null;
    await this.touch(row);
    return toResult(row);
  }

  async list(moduleId: string): Promise<CheckResult[]> {
    const rows = await this.db
      .select()
      .from(checks)
      .where(eq(checks.owner, `module:${moduleId}`))
      .orderBy(asc(checks.key));
    return rows.map(toResult);
  }

  async remove(moduleId: string, key: string): Promise<void> {
    await this.db
      .delete(checks)
      .where(and(eq(checks.owner, `module:${moduleId}`), eq(checks.key, key)));
  }

  /** Uninstall: everything the module had. */
  async removeAll(moduleId: string): Promise<void> {
    await this.db.delete(checks).where(eq(checks.owner, `module:${moduleId}`));
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick().catch(() => {}), CHECK_LIMITS.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.queue.clear();
  }

  /**
   * Queue what's due and drop checks nobody asks about. Resolves when the checks this tick
   * queued have run; the timer doesn't wait for that.
   */
  async tick(now = new Date()): Promise<void> {
    await this.db
      .delete(checks)
      .where(lt(checks.usedAt, new Date(now.getTime() - CHECK_LIMITS.unusedMs)));
    // Still busy with an earlier batch (slow or dead hosts): don't pile more on top.
    if (this.queue.size >= CHECK_LIMITS.batch) return;
    const due = await this.db
      .select()
      .from(checks)
      .where(
        sql`${checks.checkedAt} is null or ${checks.checkedAt} + make_interval(secs => ${checks.intervalSec}) <= ${now}`,
      )
      .orderBy(sql`${checks.checkedAt} asc nulls first`)
      .limit(CHECK_LIMITS.batch);
    await Promise.all(
      due.filter((r) => !this.queue.has(`${r.owner}/${r.key}`)).map((r) => this.enqueue(r)),
    );
  }

  private enqueue(row: Row): Promise<void> {
    return this.queue.add(`${row.owner}/${row.key}`, () => this.runOne(row));
  }

  private async runOne(row: Row): Promise<void> {
    const r = await this.run(row.url);
    const [updated] = await this.db
      .update(checks)
      .set({ ...r, checkedAt: new Date() })
      .where(and(eq(checks.owner, row.owner), eq(checks.key, row.key), eq(checks.url, row.url)))
      .returning();
    // Widgets of the module refresh when a state changes (the live hub listens).
    if (updated && updated.state !== row.state) {
      this.bus.publish({
        type: 'check.updated',
        source: 'core',
        subject: row.owner,
        payload: { module: row.owner.slice('module:'.length), key: row.key, state: r.state },
      });
    }
  }

  private async touch(row: Row): Promise<void> {
    const id = `${row.owner}/${row.key}`;
    const last = this.touched.get(id) ?? row.usedAt.getTime();
    if (Date.now() - last < CHECK_LIMITS.touchMs) return;
    this.touched.set(id, Date.now());
    await this.db
      .update(checks)
      .set({ usedAt: new Date() })
      .where(and(eq(checks.owner, row.owner), eq(checks.key, row.key)));
  }
}
