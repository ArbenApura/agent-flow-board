CREATE TABLE "attachment_mark" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"kind" text NOT NULL,
	"x" integer NOT NULL,
	"y" integer NOT NULL,
	"w" integer NOT NULL,
	"h" integer NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attachment_mark_kind_chk" CHECK ("attachment_mark"."kind" in ('bug', 'note', 'ok')),
	CONSTRAINT "attachment_mark_n_chk" CHECK ("attachment_mark"."n" between 1 and 40),
	CONSTRAINT "attachment_mark_box_chk" CHECK ("attachment_mark"."x" >= 0 and "attachment_mark"."y" >= 0 and "attachment_mark"."w" > 0 and "attachment_mark"."h" > 0),
	CONSTRAINT "attachment_mark_text_chk" CHECK (char_length("attachment_mark"."text") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "attachment" ADD COLUMN "pixel_width" integer;--> statement-breakpoint
ALTER TABLE "attachment" ADD COLUMN "pixel_height" integer;--> statement-breakpoint
ALTER TABLE "attachment_mark" ADD CONSTRAINT "attachment_mark_org_id_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."org"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachment_mark" ADD CONSTRAINT "attachment_mark_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachment_mark" ADD CONSTRAINT "attachment_mark_attachment_id_attachment_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."attachment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attachment_mark_n_uq" ON "attachment_mark" USING btree ("attachment_id","n");