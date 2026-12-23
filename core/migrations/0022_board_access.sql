-- Several admins (migration 0004 allowed one). "At least one" is kept by routes/users.ts, and
-- a second first-run setup is stopped by the lock in routes/setup.ts.
DROP INDEX "core"."users_single_admin";--> statement-breakpoint
-- Who may see and change a board. Existing boards stay as they were: open to everyone signed in.
CREATE TABLE "core"."board_access" (
	"board_id" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"level" text NOT NULL,
	CONSTRAINT "board_access_board_id_user_id_pk" PRIMARY KEY("board_id","user_id"),
	CONSTRAINT "board_access_level" CHECK ("core"."board_access"."level" in ('view', 'edit'))
);
--> statement-breakpoint
ALTER TABLE "core"."boards" ADD COLUMN "restricted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."board_access" ADD CONSTRAINT "board_access_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "core"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."board_access" ADD CONSTRAINT "board_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_access_user" ON "core"."board_access" USING btree ("user_id");