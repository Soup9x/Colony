-- Metrics (ARCHITECTURE §5.1). Managed here in SQL rather than in the Drizzle schema, because
-- drizzle-kit doesn't model hypertables or continuous aggregates.
CREATE SCHEMA IF NOT EXISTS metrics;
--> statement-breakpoint
CREATE TABLE metrics.samples (
  time       timestamptz      NOT NULL,
  device_id  integer,
  module_id  text             NOT NULL,
  key        text             NOT NULL,
  value      double precision NOT NULL,
  tags       jsonb            NOT NULL DEFAULT '{}'
);
--> statement-breakpoint
SELECT create_hypertable('metrics.samples', by_range('time', INTERVAL '1 day'));
--> statement-breakpoint
CREATE INDEX samples_series ON metrics.samples (key, device_id, time DESC);
--> statement-breakpoint
ALTER TABLE metrics.samples SET (
  timescaledb.compress,
  timescaledb.compress_segmentby = 'module_id, key, device_id',
  timescaledb.compress_orderby = 'time DESC'
);
--> statement-breakpoint
SELECT add_compression_policy('metrics.samples', INTERVAL '2 days');
--> statement-breakpoint
SELECT add_retention_policy('metrics.samples', INTERVAL '14 days');
--> statement-breakpoint
-- Real-time aggregates (materialized_only = false): queries include data not yet materialized.
CREATE MATERIALIZED VIEW metrics.samples_5m
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT time_bucket(INTERVAL '5 minutes', time) AS bucket,
       device_id, module_id, key, tags,
       avg(value) AS avg, min(value) AS min, max(value) AS max, last(value, time) AS last,
       count(*) AS samples
FROM metrics.samples
GROUP BY bucket, device_id, module_id, key, tags
WITH NO DATA;
--> statement-breakpoint
SELECT add_continuous_aggregate_policy('metrics.samples_5m',
  start_offset => INTERVAL '1 day', end_offset => INTERVAL '5 minutes', schedule_interval => INTERVAL '5 minutes');
--> statement-breakpoint
SELECT add_retention_policy('metrics.samples_5m', INTERVAL '90 days');
--> statement-breakpoint
-- Hierarchical: the hourly aggregate is built from the 5-minute one.
CREATE MATERIALIZED VIEW metrics.samples_1h
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT time_bucket(INTERVAL '1 hour', bucket) AS bucket,
       device_id, module_id, key, tags,
       sum(avg * samples) / sum(samples) AS avg, min(min) AS min, max(max) AS max,
       last(last, bucket) AS last, sum(samples)::bigint AS samples
FROM metrics.samples_5m
GROUP BY 1, device_id, module_id, key, tags
WITH NO DATA;
--> statement-breakpoint
SELECT add_continuous_aggregate_policy('metrics.samples_1h',
  start_offset => INTERVAL '3 days', end_offset => INTERVAL '1 hour', schedule_interval => INTERVAL '1 hour');
--> statement-breakpoint
SELECT add_retention_policy('metrics.samples_1h', INTERVAL '730 days');
