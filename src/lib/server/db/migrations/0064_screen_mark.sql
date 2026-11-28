CREATE TABLE "screen_mark" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"screen_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"kind" text NOT NULL,
	"x" integer NOT NULL,
	"y" integer NOT NULL,
	"w" integer NOT NULL,
	"h" integer NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "screen_mark_kind_chk" CHECK ("screen_mark"."kind" in ('change', 'look', 'problem')),
	CONSTRAINT "screen_mark_n_chk" CHECK ("screen_mark"."n" between 1 and 40),
	CONSTRAINT "screen_mark_box_chk" CHECK ("screen_mark"."x" >= 0 and "screen_mark"."y" >= 0 and "screen_mark"."w" > 0 and "screen_mark"."h" > 0),
	CONSTRAINT "screen_mark_text_chk" CHECK (char_length("screen_mark"."text") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "screen" ADD COLUMN "pixel_width" integer;--> statement-breakpoint
ALTER TABLE "screen" ADD COLUMN "pixel_height" integer;--> statement-breakpoint
ALTER TABLE "screen_mark" ADD CONSTRAINT "screen_mark_org_id_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."org"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screen_mark" ADD CONSTRAINT "screen_mark_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screen_mark" ADD CONSTRAINT "screen_mark_screen_id_screen_id_fk" FOREIGN KEY ("screen_id") REFERENCES "public"."screen"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "screen_mark_n_uq" ON "screen_mark" USING btree ("screen_id","n");