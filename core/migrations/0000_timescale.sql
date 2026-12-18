-- TimescaleDB powers metrics (hypertables, retention, continuous aggregates).
-- The timescale/timescaledb image ships the extension; we just enable it.
CREATE EXTENSION IF NOT EXISTS timescaledb;
