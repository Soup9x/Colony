CREATE TABLE "core"."actions_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"action_id" text NOT NULL,
	"module_id" text NOT NULL,
	"target" text,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" text NOT NULL,
	"message" text,
	"result" jsonb,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"via" text DEFAULT 'api' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "actions_log_started" ON "core"."actions_log" USING btree ("started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "actions_log_action" ON "core"."actions_log" USING btree ("action_id");