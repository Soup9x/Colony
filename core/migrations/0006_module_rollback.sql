DROP TABLE "core"."module_migrations" CASCADE;--> statement-breakpoint
ALTER TABLE "core"."modules" ADD COLUMN "rollback_snapshot" text;