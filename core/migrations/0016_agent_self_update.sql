ALTER TABLE "core"."agents" ADD COLUMN "self_update" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."agents" ADD COLUMN "domain_controller" boolean DEFAULT false NOT NULL;