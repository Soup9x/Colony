import { monitorEventLoopDelay } from 'node:perf_hooks';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { MetricSample } from '@colony/sdk';
import type { Db } from '../db/client.js';
import { alertStates, jobs, notificationChannels, secrets } from '../db/schema/index.js';
import type { SecretBox } from '../secrets/secretBox.js';
import type { SettingsStore } from '../settings/settings.js';

/**
 * Colony watching itself (ARCHITECTURE §5.12): core metrics written every minute as module
 * `core` (no device), charted like any other metric; the optional outbound heartbeat, pinged
 * only while the core and its database answer, so a dead or stuck Colony goes quiet and the
 * monitoring service (e.g. Healthchecks.io) raises the alarm; and the numbers for
 * Admin → System.
 */

export const CORE_METRICS = [
  'core.memory_rss_bytes',
  'core.event_loop_p99_ms',
  'core.db_size_bytes',
  'core.ws_clients',
  'core.events_per_min',
  'core.jobs_waiting',
  'core.module_crashes',
  'core.notify_queue',
] as const;

const OWNER = 'core';
const SECRET = 'heartbeat-url';

export class HeartbeatError extends Error {}

export interface HeartbeatState {
  configured: boolean;
  intervalSec: number;
  lastAt: string | null;
  ok: boolean | null;
  error: string | null;
}

/** An http(s) URL with no credentials in it. */
export function checkHeartbeatUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new HeartbeatError("That isn't a valid URL.");
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:')
    throw new HeartbeatError('Use an http(s) URL.');
  if (u.username || u.password)
    throw new HeartbeatError("Don't put a user name or password in the URL.");
  return u.toString();
}

export class SelfMonitor {
  private readonly loop = monitorEventLoopDelay({ resolution: 20 });
  private lastEvents = 0;
  private lastCrashes = 0;
  private lastCollect = 0;
  private timer: NodeJS.Timeout | null = null;
  private beatTimer: NodeJS.Timeout | null = null;
  private beatInterval = 0;
  readonly startedAt = new Date();
  private beat: Omit<HeartbeatState, 'configured' | 'intervalSec'> = {
    lastAt: null,
    ok: null,
    error: null,
  };
  /** Latest values, for the overview. */
  latest: Partial<Record<(typeof CORE_METRICS)[number], number>> = {};

  constructor(
    private readonly d: {
      db: Db;
      pool: { query(q: string): Promise<unknown> };
      secretBox: SecretBox;
      settings: SettingsStore;
      writeMetrics: (samples: MetricSample[]) => Promise<unknown>;
      counters: () => { events: number; crashes: number; wsClients: number; notifyQueue: number };
      log: { warn(o: object, m?: string): void };
      fetch?: typeof fetch;
    },
  ) {}

  start(): void {
    this.loop.enable();
    const c = this.d.counters();
    this.lastEvents = c.events;
    this.lastCrashes = c.crashes;
    this.lastCollect = Date.now();
    this.timer = setInterval(() => void this.collect().catch(() => {}), 60_000);
    this.timer.unref();
    // A first reading soon after start, so Admin → System isn't empty for a minute.
    setTimeout(() => void this.collect().catch(() => {}), 10_000).unref();
    this.d.settings.onChange((s) => this.scheduleBeat(s.heartbeatIntervalSec));
    void this.d.settings.get().then((s) => this.scheduleBeat(s.heartbeatIntervalSec));
  }

  stop(): void {
    this.loop.disable();
    if (this.timer) clearInterval(this.timer);
    if (this.beatTimer) clearInterval(this.beatTimer);
    this.timer = this.beatTimer = null;
  }

  /** Measure and write the core metrics (every minute). */
  async collect(): Promise<Partial<Record<(typeof CORE_METRICS)[number], number>>> {
    const now = Date.now();
    const minutes = Math.max((now - this.lastCollect) / 60_000, 1 / 60);
    this.lastCollect = now;
    const c = this.d.counters();
    const db = await this.d.db.execute<{ size: string }>(
      sql`SELECT pg_database_size(current_database()) AS size`,
    );
    const [waiting] = await this.d.db
      .select({ n: sql<number>`count(*)::int` })
      .from(jobs)
      .where(inArray(jobs.state, ['queued', 'active', 'retry']));
    const values = {
      'core.memory_rss_bytes': process.memoryUsage().rss,
      'core.event_loop_p99_ms': Math.round((this.loop.percentile(99) / 1e6) * 10) / 10,
      'core.db_size_bytes': Number(db.rows[0]?.size ?? 0),
      'core.ws_clients': c.wsClients,
      'core.events_per_min': Math.round(((c.events - this.lastEvents) / minutes) * 10) / 10,
      'core.jobs_waiting': waiting?.n ?? 0,
      'core.module_crashes': c.crashes - this.lastCrashes,
      'core.notify_queue': c.notifyQueue,
    };
    this.loop.reset();
    this.lastEvents = c.events;
    this.lastCrashes = c.crashes;
    this.latest = values;
    await this.d
      .writeMetrics(Object.entries(values).map(([key, value]) => ({ key, value })))
      .catch((err: unknown) => this.d.log.warn({ err }, 'writing core metrics failed'));
    return values;
  }

  // ---- heartbeat ---------------------------------------------------------------------------

  private scheduleBeat(intervalSec: number) {
    if (intervalSec === this.beatInterval && this.beatTimer) return;
    this.beatInterval = intervalSec;
    if (this.beatTimer) clearInterval(this.beatTimer);
    this.beatTimer = setInterval(() => void this.ping().catch(() => {}), intervalSec * 1000);
    this.beatTimer.unref();
  }

  private async url(): Promise<string | null> {
    const [r] = await this.d.db
      .select()
      .from(secrets)
      .where(and(eq(secrets.owner, OWNER), eq(secrets.name, SECRET)));
    return r ? this.d.secretBox.open(r.value, `${OWNER}:${SECRET}`) : null;
  }

  async setUrl(raw: string | null): Promise<void> {
    if (raw === null) {
      await this.d.db
        .delete(secrets)
        .where(and(eq(secrets.owner, OWNER), eq(secrets.name, SECRET)));
      this.beat = { lastAt: null, ok: null, error: null };
      return;
    }
    const url = checkHeartbeatUrl(raw);
    const sealed = this.d.secretBox.seal(url, `${OWNER}:${SECRET}`);
    await this.d.db
      .insert(secrets)
      .values({ owner: OWNER, name: SECRET, value: sealed })
      .onConflictDoUpdate({
        target: [secrets.owner, secrets.name],
        set: { value: sealed, updatedAt: new Date() },
      });
    this.beat = { lastAt: null, ok: null, error: null };
  }

  /** Ping the heartbeat URL if one is set and the database answers. */
  async ping(): Promise<void> {
    const url = await this.url();
    if (!url) return;
    await this.d.pool.query('select 1'); // unhealthy: stay silent
    const f = this.d.fetch ?? fetch;
    try {
      const res = await f(url, {
        method: 'GET',
        headers: { 'user-agent': 'Colony' },
        signal: AbortSignal.timeout(10_000),
      });
      await res.body?.cancel().catch(() => {});
      this.beat = {
        lastAt: new Date().toISOString(),
        ok: res.ok,
        error: res.ok ? null : `The service answered ${res.status}.`,
      };
    } catch (err) {
      this.beat = {
        lastAt: new Date().toISOString(),
        ok: false,
        error: `Couldn't reach it: ${(err as Error).message}`.slice(0, 300),
      };
    }
  }

  async heartbeat(): Promise<HeartbeatState> {
    const s = await this.d.settings.get();
    return {
      configured: (await this.url()) !== null,
      intervalSec: s.heartbeatIntervalSec,
      ...this.beat,
    };
  }

  // ---- overview ----------------------------------------------------------------------------

  async problems(): Promise<{ firingAlerts: number; failingChannels: number }> {
    const [a] = await this.d.db
      .select({ n: sql<number>`count(*)::int` })
      .from(alertStates)
      .where(eq(alertStates.state, 'firing'));
    const ch = await this.d.db
      .select({
        lastSentAt: notificationChannels.lastSentAt,
        lastErrorAt: notificationChannels.lastErrorAt,
      })
      .from(notificationChannels)
      .where(eq(notificationChannels.enabled, true));
    return {
      firingAlerts: a?.n ?? 0,
      failingChannels: ch.filter(
        (c) => c.lastErrorAt && (!c.lastSentAt || c.lastErrorAt > c.lastSentAt),
      ).length,
    };
  }
}
