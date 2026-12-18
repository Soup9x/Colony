CREATE TABLE "core"."checks" (
	"owner" text NOT NULL,
	"key" text NOT NULL,
	"url" text NOT NULL,
	"interval_sec" integer NOT NULL,
	"state" text DEFAULT 'unknown' NOT NULL,
	"http_status" integer,
	"response_ms" integer,
	"connect_ms" integer,
	"reason" text,
	"checked_at" timestamp with time zone,
	"used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checks_owner_key_pk" PRIMARY KEY("owner","key")
);
