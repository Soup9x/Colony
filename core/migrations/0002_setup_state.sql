CREATE TABLE "core"."setup_state" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"code_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "setup_state_singleton" CHECK ("core"."setup_state"."id" = 1)
);
