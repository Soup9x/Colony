CREATE TABLE "core"."integrations" (
	"id" serial PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"module_id" text NOT NULL,
	"name" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"device_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "core"."board_items" ADD COLUMN "integration_id" integer;--> statement-breakpoint
ALTER TABLE "core"."integrations" ADD CONSTRAINT "integrations_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "core"."devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "integrations_module" ON "core"."integrations" USING btree ("module_id");--> statement-breakpoint
CREATE INDEX "integrations_device" ON "core"."integrations" USING btree ("device_id");--> statement-breakpoint
ALTER TABLE "core"."board_items" ADD CONSTRAINT "board_items_integration_id_integrations_id_fk" FOREIGN KEY ("integration_id") REFERENCES "core"."integrations"("id") ON DELETE set null ON UPDATE no action;