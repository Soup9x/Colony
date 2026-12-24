CREATE TABLE "core"."module_inbox" (
	"id" text PRIMARY KEY NOT NULL,
	"module_id" text NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_received_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "core"."module_inbox" ADD CONSTRAINT "module_inbox_module_id_modules_id_fk" FOREIGN KEY ("module_id") REFERENCES "core"."modules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "module_inbox_module" ON "core"."module_inbox" USING btree ("module_id");