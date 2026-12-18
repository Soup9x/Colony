CREATE TABLE "core"."devices" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"address" text,
	"icon" text,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"parent_id" integer,
	"agent_id" text,
	"type_id" text,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."devices" ADD CONSTRAINT "devices_parent_id_devices_id_fk" FOREIGN KEY ("parent_id") REFERENCES "core"."devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "devices_parent" ON "core"."devices" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "devices_tags" ON "core"."devices" USING gin ("tags");--> statement-breakpoint
CREATE INDEX "devices_type" ON "core"."devices" USING btree ("type_id");