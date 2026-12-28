import { parseCheckUrl, parseDnsServers } from '@colony/sdk';
import { and, asc, eq, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { checks } from '../db/schema/index.js';
import type { EventBus } from './events.js';
import { probe, type Probe } from './probe.js';

export { probe, type Probe };

/**
 * Checks run by the core (SPEC: Apps "status dot (simple HTTP check run by the core) and
 * optional ping time"; Pulse). A module with the `checks` permission names an address; the
 * core checks it on an interval and keeps state, HTTP status and timings. The module only
 * ever gets those results, never the response, so the permission can't be used to read from
 * hosts it wasn't allowed to fetch from. What is checked, and how: probe.ts.
 */

export const CHECK_LIMITS = {
  perModule: 500,
  minIntervalSec: 30,
  maxIntervalSec: 3600,
  defaultIntervalSec: 60,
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
  /** null: names are looked up at Colony's own DNS server. */
  dnsServer: string | null;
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
  dnsServer: r.dnsServer,
  state: r.state,
  httpStatus: r.httpStatus,
  responseMs: r.responseMs,
  connectMs: r.connectMs,
  reason: r.reason,
  checkedAt: r.checkedAt?.toISOString() ?? null,
});

/** The normalized address of a check; throws when it can't be checked. */
export function checkUrl(url: string, webOnly = false): string {
  const target = parseCheckUrl(url);
  if ('error' in target) throw new CheckError('invalid', target.error);
  if (webOnly && target.kind !== 'http')
    throw new CheckError('invalid', 'Only http(s) URLs can be checked.');
  return target.url;
}

/** The normalized DNS servers of a check; throws when they aren't. */
function dnsServerOf(typed: string): string {
  const server = parseDnsServers(typed);
  if (!server)
    throw new CheckError('invalid', 'dnsServer must be IP addresses, optionally with a port.');
  return server.text;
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
    private readonly run: (url: string, dnsServer: string | null) => Promise<Probe> = (
      url,
      dnsServer,
    ) => probe(url, { dnsServer }),
  ) {}

  /** Create or update a check; returns its current result. */
  async ensure(
    moduleId: string,
    key: string,
    input: { url: string; intervalSec?: number; dnsServer?: string },
  ): Promise<CheckResult> {
    const owner = `module:${moduleId}`;
    const url = checkUrl(input.url);
    const dnsServer = input.dnsServer === undefined ? null : dnsServerOf(input.dnsServer);
    const intervalSec = Math.min(
      CHECK_LIMITS.maxIntervalSec,
      Math.max(CHECK_LIMITS.minIntervalSec, input.intervalSec ?? CHECK_LIMITS.defaultIntervalSec),
    );
    const [existing] = await this.db
      .select()
      .from(checks)
      .where(and(eq(checks.owner, owner), eq(checks.key, key)));
    // Another address, or another server to look it up at: what was found before says nothing.
    const changed = !!existing && (existing.url !== url || existing.dnsServer !== dnsServer);
    if (existing && !changed && existing.intervalSec === intervalSec) {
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
      .values({ owner, key, url, intervalSec, dnsServer })
      .onConflictDoUpdate({
        target: [checks.owner, checks.key],
        set: {
          url,
          intervalSec,
          dnsServer,
          usedAt: new Date(),
          // Starts over.
          ...(changed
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
    if (!existing || changed) void this.enqueue(row!);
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

  /**
   * Do a check now and wait for its result. It goes through the same queue as the rest; when
   * this check is already waiting or running, that run is the answer.
   */
  async runNow(moduleId: string, key: string): Promise<CheckResult | null> {
    const [row] = await this.db
      .select()
      .from(checks)
      .where(and(eq(checks.owner, `module:${moduleId}`), eq(checks.key, key)));
    if (!row) return null;
    await this.enqueue(row);
    return this.get(moduleId, key);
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
    const r = await this.run(row.url, row.dnsServer);
    const [updated] = await this.db
      .update(checks)
      .set({ ...r, checkedAt: new Date() })
      // Changed while this ran: the result is about something else.
      .where(
        and(
          eq(checks.owner, row.owner),
          eq(checks.key, row.key),
          eq(checks.url, row.url),
          sql`${checks.dnsServer} is not distinct from ${row.dnsServer}`,
        ),
      )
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
