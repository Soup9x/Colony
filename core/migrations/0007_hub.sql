CREATE TABLE "core"."jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"queue" text NOT NULL,
	"owner" text NOT NULL,
	"title" text NOT NULL,
	"state" text NOT NULL,
	"progress" real,
	"message" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"result" jsonb,
	"actor_type" text,
	"actor_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."status_current" (
	"subject" text NOT NULL,
	"source" text NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"parent" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "status_current_subject_source_pk" PRIMARY KEY("subject","source")
);
--> statement-breakpoint
CREATE INDEX "jobs_created" ON "core"."jobs" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "jobs_owner_state" ON "core"."jobs" USING btree ("owner","state");--> statement-breakpoint
CREATE INDEX "status_parent" ON "core"."status_current" USING btree ("parent");