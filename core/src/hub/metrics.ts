import { sql } from 'drizzle-orm';
import type { MetricQuery, MetricSample } from '@colony/sdk';
import type { Db } from '../db/client.js';

/**
 * Time series (SPEC "Time-series storage"). Raw samples go into the `metrics.samples`
 * hypertable; Timescale maintains 5-minute and hourly aggregates (real-time, so fresh data
 * shows up at once). Retention: raw 14 d, 5 m 90 d, 1 h 2 y.
 */

export const METRIC_LIMITS = {
  samplesPerWrite: 1000,
  keyPattern: /^[a-z0-9][a-z0-9_.-]{0,99}$/i,
  maxTags: 10,
  /** Samples further in the future than this are rejected. */
  maxFutureMs: 5 * 60_000,
  rawRetentionDays: 14,
  maxPoints: 5000,
};

export class MetricError extends Error {}

export type Resolution = 'raw' | '5m' | '1h';

export interface MetricsQuery extends MetricQuery {
  /** Writer module; omitted = any module. */
  module?: string;
  /** Only samples whose tags contain all of these. */
  tags?: Record<string, string>;
}

export interface Point {
  time: string;
  value: number;
}

const DAY = 86_400_000;

/** Raw up to 6 hours, 5-minute buckets up to 7 days, hourly beyond. */
export function pickResolution(from: Date, to: Date): Resolution {
  const span = to.getTime() - from.getTime();
  if (span <= 6 * 3600_000 && Date.now() - from.getTime() <= METRIC_LIMITS.rawRetentionDays * DAY)
    return 'raw';
  if (span <= 7 * DAY) return '5m';
  return '1h';
}

function toDate(v: Date | string | undefined, fallback: Date): Date {
  if (v === undefined) return fallback;
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) throw new MetricError(`Invalid time "${String(v)}".`);
  return d;
}

export class MetricsService {
  constructor(
    private readonly db: Db,
    /** Ids of devices that exist (samples for unknown devices are refused). */
    private readonly deviceExists: (ids: number[]) => Promise<Set<number>>,
  ) {}

  async write(moduleId: string, samples: MetricSample[]): Promise<number> {
    if (!Array.isArray(samples) || samples.length === 0) return 0;
    if (samples.length > METRIC_LIMITS.samplesPerWrite) {
      throw new MetricError(`At most ${METRIC_LIMITS.samplesPerWrite} samples per write.`);
    }
    const now = Date.now();
    const rows = samples.map((s, i) => {
      if (typeof s.key !== 'string' || !METRIC_LIMITS.keyPattern.test(s.key)) {
        throw new MetricError(
          `Sample ${i}: invalid key "${String(s.key)}" (letters, digits, . _ -).`,
        );
      }
      if (typeof s.value !== 'number' || !Number.isFinite(s.value)) {
        throw new MetricError(`Sample ${i}: value must be a finite number.`);
      }
      const time = toDate(s.time, new Date(now));
      if (time.getTime() > now + METRIC_LIMITS.maxFutureMs)
        throw new MetricError(`Sample ${i}: time is in the future.`);
      const tags = s.tags ?? {};
      const entries = Object.entries(tags);
      if (
        entries.length > METRIC_LIMITS.maxTags ||
        entries.some(([k, v]) => typeof v !== 'string' || k.length > 50 || v.length > 200)
      ) {
        throw new MetricError(
          `Sample ${i}: tags must be at most ${METRIC_LIMITS.maxTags} short string values.`,
        );
      }
      if (s.deviceId !== undefined && !Number.isInteger(s.deviceId))
        throw new MetricError(`Sample ${i}: invalid deviceId.`);
      return { time, deviceId: s.deviceId ?? null, key: s.key, value: s.value, tags };
    });
    const ids = [...new Set(rows.map((r) => r.deviceId).filter((d): d is number => d !== null))];
    if (ids.length) {
      const known = await this.deviceExists(ids);
      const missing = ids.filter((d) => !known.has(d));
      if (missing.length) throw new MetricError(`Unknown device id(s): ${missing.join(', ')}.`);
    }
    await this.db.execute(sql`
      INSERT INTO metrics.samples (time, device_id, module_id, key, value, tags)
      SELECT t, d, ${moduleId}, k, v, g
      FROM unnest(
        ${sql.param(rows.map((r) => r.time.toISOString()))}::timestamptz[],
        ${sql.param(rows.map((r) => r.deviceId))}::int[],
        ${sql.param(rows.map((r) => r.key))}::text[],
        ${sql.param(rows.map((r) => r.value))}::float8[],
        ${sql.param(rows.map((r) => JSON.stringify(r.tags)))}::jsonb[]
      ) AS x(t, d, k, v, g)`);
    return rows.length;
  }

  /** One series: points sorted by time. Series that differ only in tags are combined. */
  async query(q: MetricsQuery): Promise<Point[]> {
    if (!METRIC_LIMITS.keyPattern.test(q.key)) throw new MetricError(`Invalid key "${q.key}".`);
    const to = toDate(q.to, new Date());
    const from = toDate(q.from, new Date(to.getTime() - 3600_000));
    if (from >= to) throw new MetricError('"from" must be before "to".');
    const resolution = q.resolution ?? pickResolution(from, to);
    const agg = q.agg ?? 'avg';
    const filters = [sql`key = ${q.key}`];
    if (q.deviceId !== undefined) filters.push(sql`device_id = ${q.deviceId}`);
    if (q.module) filters.push(sql`module_id = ${q.module}`);
    if (q.tags && Object.keys(q.tags).length)
      filters.push(sql`tags @> ${JSON.stringify(q.tags)}::jsonb`);
    const where = sql.join(filters, sql` AND `);
    const limit = METRIC_LIMITS.maxPoints;

    let rows: { time: Date | string; value: number | string }[];
    if (resolution === 'raw') {
      const value = {
        avg: sql`avg(value)`,
        min: sql`min(value)`,
        max: sql`max(value)`,
        last: sql`last(value, time)`,
      }[agg];
      // Several tagged series → combine per timestamp.
      rows = (
        await this.db.execute<{ time: Date; value: number }>(sql`
          SELECT time, ${value} AS value FROM metrics.samples
          WHERE ${where} AND time >= ${from.toISOString()}::timestamptz AND time < ${to.toISOString()}::timestamptz
          GROUP BY time ORDER BY time DESC LIMIT ${limit}`)
      ).rows.reverse();
    } else {
      const view = resolution === '5m' ? sql`metrics.samples_5m` : sql`metrics.samples_1h`;
      const value = {
        avg: sql`sum(avg * samples) / sum(samples)`,
        min: sql`min(min)`,
        max: sql`max(max)`,
        last: sql`last(last, bucket)`,
      }[agg];
      rows = (
        await this.db.execute<{ time: Date; value: number }>(sql`
          SELECT bucket AS time, ${value} AS value FROM ${view}
          WHERE ${where} AND bucket >= time_bucket(${resolution === '5m' ? sql`INTERVAL '5 minutes'` : sql`INTERVAL '1 hour'`}, ${from.toISOString()}::timestamptz)
            AND bucket < ${to.toISOString()}::timestamptz
          GROUP BY bucket ORDER BY bucket DESC LIMIT ${limit}`)
      ).rows.reverse();
    }
    return rows.map((r) => ({ time: new Date(r.time).toISOString(), value: Number(r.value) }));
  }

  /** Latest value per key for a device (device cards). Looks back up to a day. */
  async latest(
    deviceId: number,
    keys: string[],
  ): Promise<Record<string, { time: string; value: number }>> {
    if (!keys.length) return {};
    const r = await this.db.execute<{ key: string; time: Date; value: number }>(sql`
      SELECT DISTINCT ON (key) key, time, value FROM metrics.samples
      WHERE device_id = ${deviceId} AND key = ANY(${sql.param(keys)}::text[]) AND time > now() - INTERVAL '1 day'
      ORDER BY key, time DESC`);
    return Object.fromEntries(
      r.rows.map((x) => [x.key, { time: new Date(x.time).toISOString(), value: Number(x.value) }]),
    );
  }

  /** Metric keys written in the last day (for alert rule forms). */
  async recentKeys(): Promise<string[]> {
    const r = await this.db.execute<{ key: string }>(sql`
      SELECT DISTINCT key FROM metrics.samples WHERE time > now() - INTERVAL '1 day'
      ORDER BY key LIMIT 500`);
    return r.rows.map((x) => x.key);
  }

  /** Drop a removed device's samples (raw and aggregates follow on refresh). */
  async deleteDevice(deviceId: number): Promise<void> {
    await this.db.execute(sql`DELETE FROM metrics.samples WHERE device_id = ${deviceId}`);
  }
}
