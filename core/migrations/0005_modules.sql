CREATE TABLE "core"."module_kv" (
	"module_id" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"expires_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "module_kv_module_id_key_pk" PRIMARY KEY("module_id","key")
);
--> statement-breakpoint
CREATE TABLE "core"."module_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"module_id" text NOT NULL,
	"time" timestamp with time zone DEFAULT now() NOT NULL,
	"level" smallint NOT NULL,
	"message" text NOT NULL,
	"data" jsonb
);
--> statement-breakpoint
CREATE TABLE "core"."module_migrations" (
	"module_id" text NOT NULL,
	"name" text NOT NULL,
	"sha256" text NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "module_migrations_module_id_name_pk" PRIMARY KEY("module_id","name")
);
--> statement-breakpoint
CREATE TABLE "core"."modules" (
	"id" text PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"previous_version" text,
	"state" text NOT NULL,
	"source" text NOT NULL,
	"sha256" text NOT NULL,
	"manifest" jsonb NOT NULL,
	"approved_permissions" jsonb,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pending_version" text,
	"installed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "modules_id_format" CHECK ("core"."modules"."id" ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$')
);
--> statement-breakpoint
CREATE TABLE "core"."secrets" (
	"owner" text NOT NULL,
	"name" text NOT NULL,
	"value" text NOT NULL,
	"key_version" smallint DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "secrets_owner_name_pk" PRIMARY KEY("owner","name")
);
--> statement-breakpoint
CREATE INDEX "module_logs_module_time" ON "core"."module_logs" USING btree ("module_id","time" DESC NULLS LAST);