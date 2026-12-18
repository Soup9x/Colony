CREATE TABLE "core"."board_items" (
	"id" text NOT NULL,
	"board_id" integer NOT NULL,
	"parent_id" text,
	"kind" text NOT NULL,
	"widget" text,
	"title" text,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"appearance" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"layout" jsonb NOT NULL,
	"collapsed" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "board_items_board_id_id_pk" PRIMARY KEY("board_id","id")
);
--> statement-breakpoint
CREATE TABLE "core"."board_revisions" (
	"id" serial PRIMARY KEY NOT NULL,
	"board_id" integer NOT NULL,
	"revision" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"actor_id" text,
	"summary" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."boards" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"icon" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"public" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"options" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"theme" jsonb,
	"background" jsonb,
	"custom_css" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "boards_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "core"."board_items" ADD CONSTRAINT "board_items_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "core"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."board_revisions" ADD CONSTRAINT "board_revisions_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "core"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_items_widget" ON "core"."board_items" USING btree ("widget");--> statement-breakpoint
CREATE INDEX "board_revisions_board" ON "core"."board_revisions" USING btree ("board_id","revision" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "boards_one_default" ON "core"."boards" USING btree ("is_default") WHERE "core"."boards"."is_default";--> statement-breakpoint
-- Every instance starts with one default board.
INSERT INTO "core"."boards" ("slug", "name", "icon", "is_default") VALUES ('home', 'Home', 'home', true);
