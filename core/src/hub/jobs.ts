import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { PgBoss } from 'pg-boss';
import type { Json } from '@colony/sdk';
import type { Db } from '../db/client.js';
import { jobs } from '../db/schema/index.js';
import type { EventBus } from './events.js';

/**
 * Background jobs (ARCHITECTURE §5.8). pg-boss (schema `pgboss`) does the queueing,
 * retries and crash recovery; `core.jobs` is Colony's own view for Admin → Jobs (title,
 * owner, progress, outcome). Queue names: `core.<name>` and `module.<id>.<job>`.
 */

export type JobRow = typeof jobs.$inferSelect;

export interface JobRunContext {
  jobId: string;
  attempt: number;
  signal: AbortSignal;
  progress(fraction: number, message?: string): Promise<void>;
}

export interface QueueOptions {
  owner: string;
  title: string;
  /** Retries after the first failure. Default 2. */
  retries?: number;
  timeoutSec?: number;
  /** Jobs of this queue run one at a time per Colony instance. Default 2. */
  concurrency?: number;
}

type Handler = (data: Json, ctx: JobRunContext) => Promise<unknown>;

export const JOB_LIMITS = {
  maxTimeoutSec: 6 * 3600,
  maxRetries: 10,
  /** Keep finished jobs in core.jobs this long. */
  keepDays: 14,
  progressEveryMs: 500,
};

export class JobService {
  private boss: PgBoss | null = null;
  private readonly queues = new Map<string, QueueOptions & { handler: Handler }>();
  private readonly lastProgress = new Map<string, number>();

  constructor(
    private readonly databaseUrl: string,
    private readonly db: Db,
    private readonly bus: EventBus,
    private readonly log: { error(o: object, m?: string): void; warn(o: object, m?: string): void },
    private readonly opts: { pollingIntervalSeconds?: number } = {},
  ) {}

  async start(): Promise<void> {
    const boss = new PgBoss({ connectionString: this.databaseUrl, schema: 'pgboss', max: 4 });
    boss.on('error', (err) => this.log.error({ err }, 'job queue error'));
    await boss.start();
    this.boss = boss;
    // Jobs that were active when Colony stopped are retried by pg-boss; reflect that.
    await this.db
      .update(jobs)
      .set({
        state: 'retry',
        message: 'Colony restarted while this job was running.',
        updatedAt: new Date(),
      })
      .where(eq(jobs.state, 'active'));
    for (const [name, q] of this.queues) await this.attach(name, q);
  }

  async stop(): Promise<void> {
    const boss = this.boss;
    this.boss = null;
    await boss?.stop({ graceful: true, timeout: 10_000 });
  }

  /** Define a queue and its handler (may be called before or after start). */
  async define(name: string, q: QueueOptions, handler: Handler): Promise<void> {
    const entry = { ...q, handler };
    const known = this.queues.has(name);
    this.queues.set(name, entry);
    if (this.boss && !known) await this.attach(name, entry);
  }

  /** Stop taking jobs from a queue (module disabled/uninstalled). Queued jobs stay queued. */
  async undefine(name: string): Promise<void> {
    if (!this.queues.delete(name)) return;
    await this.boss?.offWork(name).catch(() => {});
  }

  private async attach(name: string, q: QueueOptions & { handler: Handler }) {
    const boss = this.boss!;
    const timeout = Math.min(q.timeoutSec ?? 600, JOB_LIMITS.maxTimeoutSec);
    const queue = {
      retryLimit: Math.min(q.retries ?? 2, JOB_LIMITS.maxRetries),
      retryDelay: 5,
      retryBackoff: true,
      expireInSeconds: timeout,
    };
    if (await boss.getQueue(name)) await boss.updateQueue(name, queue);
    else await boss.createQueue(name, queue);
    await boss.work<Json>(
      name,
      {
        localConcurrency: q.concurrency ?? 2,
        includeMetadata: true,
        ...(this.opts.pollingIntervalSeconds
          ? { pollingIntervalSeconds: this.opts.pollingIntervalSeconds }
          : {}),
      },
      async ([job]) => {
        if (!job) return;
        const meta = job as typeof job & { retryLimit?: number };
        return this.run(name, job.id, job.data, job.retryCount, meta.retryLimit ?? 0, job.signal);
      },
    );
  }

  private async run(
    queue: string,
    id: string,
    data: Json,
    retryCount: number,
    retryLimit: number,
    signal: AbortSignal,
  ) {
    const q = this.queues.get(queue);
    if (!q) throw new Error(`No handler for ${queue}.`);
    // A cancelled job can still be handed out once if it was fetched just before.
    const [row] = await this.db.select({ state: jobs.state }).from(jobs).where(eq(jobs.id, id));
    if (row?.state === 'cancelled') return null;
    await this.patch(id, {
      state: 'active',
      attempts: retryCount + 1,
      startedAt: new Date(),
      error: null,
    });
    try {
      const result = await q.handler(data, {
        jobId: id,
        attempt: retryCount + 1,
        signal,
        progress: (fraction, message) => this.progress(id, fraction, message),
      });
      // Only while still active: a job cancelled while it ran stays cancelled.
      const [done] = await this.patch(
        id,
        {
          state: 'completed',
          progress: 1,
          finishedAt: new Date(),
          result: (result ?? null) as Json,
        },
        'active',
      );
      if (!done) return result ?? null;
      this.bus.publish({
        type: 'job.completed',
        source: 'core',
        subject: `job:${id}`,
        payload: { id, queue, owner: done?.owner ?? q.owner, title: done?.title ?? q.title },
      });
      return result ?? null;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const final = retryCount >= retryLimit;
      const [failed] = await this.patch(
        id,
        {
          state: final ? 'failed' : 'retry',
          error: message.slice(0, 2000),
          ...(final ? { finishedAt: new Date() } : {}),
        },
        'active',
      );
      if (final && failed) {
        this.bus.publish({
          type: 'job.failed',
          source: 'core',
          subject: `job:${id}`,
          payload: {
            id,
            queue,
            owner: failed?.owner ?? q.owner,
            title: failed?.title ?? q.title,
            error: message,
          },
        });
      }
      throw err;
    } finally {
      this.lastProgress.delete(id);
    }
  }

  async enqueue(
    queue: string,
    data: Json,
    opts: { title?: string; delaySec?: number; actor?: { type: string; id?: string | null } } = {},
  ): Promise<string> {
    const q = this.queues.get(queue);
    if (!q || !this.boss) throw new Error(`Unknown job queue "${queue}".`);
    const id = await this.boss.send(queue, data as object, {
      ...(opts.delaySec ? { startAfter: Math.min(opts.delaySec, 7 * 86400) } : {}),
    });
    if (!id) throw new Error('The job was not queued.');
    await this.db.insert(jobs).values({
      id,
      queue,
      owner: q.owner,
      title: (opts.title ?? q.title).slice(0, 200),
      state: 'queued',
      actorType: opts.actor?.type ?? null,
      actorId: opts.actor?.id ?? null,
    });
    return id;
  }

  /** Throttled progress updates (0..1). */
  async progress(id: string, fraction: number, message?: string): Promise<void> {
    const now = Date.now();
    if (fraction < 1 && now - (this.lastProgress.get(id) ?? 0) < JOB_LIMITS.progressEveryMs) return;
    this.lastProgress.set(id, now);
    const p = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
    await this.patch(
      id,
      { progress: p, ...(message !== undefined ? { message: message.slice(0, 500) } : {}) },
      'active',
    );
  }

  async cancel(id: string): Promise<boolean> {
    const [row] = await this.db.select().from(jobs).where(eq(jobs.id, id));
    if (!row || !['queued', 'retry', 'active'].includes(row.state)) return false;
    await this.boss?.cancel(row.queue, id);
    await this.patch(id, { state: 'cancelled', finishedAt: new Date() });
    return true;
  }

  get(id: string): Promise<JobRow | undefined> {
    return this.db
      .select()
      .from(jobs)
      .where(eq(jobs.id, id))
      .then((r) => r[0]);
  }

  list(
    filter: { owner?: string; states?: JobRow['state'][]; limit?: number } = {},
  ): Promise<JobRow[]> {
    const conds = [];
    if (filter.owner) conds.push(eq(jobs.owner, filter.owner));
    if (filter.states?.length) conds.push(inArray(jobs.state, filter.states));
    return this.db
      .select()
      .from(jobs)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(jobs.createdAt))
      .limit(Math.min(filter.limit ?? 100, 500));
  }

  /** Drop finished jobs older than the retention window. */
  async prune(): Promise<number> {
    const r = await this.db
      .delete(jobs)
      .where(
        and(
          inArray(jobs.state, ['completed', 'failed', 'cancelled']),
          lt(jobs.finishedAt, sql`now() - make_interval(days => ${JOB_LIMITS.keepDays})`),
        ),
      )
      .returning({ id: jobs.id });
    return r.length;
  }

  private patch(id: string, set: Partial<JobRow>, onlyIn?: JobRow['state']) {
    return this.db
      .update(jobs)
      .set({ ...set, updatedAt: new Date() })
      .where(onlyIn ? and(eq(jobs.id, id), eq(jobs.state, onlyIn)) : eq(jobs.id, id))
      .returning();
  }
}
