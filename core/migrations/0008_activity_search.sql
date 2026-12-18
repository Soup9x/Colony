-- Full-text search over the activity log (ARCHITECTURE §5.9). 'simple' config: no stemming,
-- so identifiers like module ids and usernames match exactly.
ALTER TABLE "core"."activity_log" ADD COLUMN "search" tsvector
  GENERATED ALWAYS AS (
    to_tsvector('simple', "action" || ' ' || coalesce("subject", '') || ' ' || coalesce("actor_id", '') || ' ' || "details"::text)
  ) STORED;
--> statement-breakpoint
CREATE INDEX "activity_search" ON "core"."activity_log" USING gin ("search");
