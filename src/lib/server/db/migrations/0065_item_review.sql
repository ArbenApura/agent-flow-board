CREATE TABLE "item_review" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"critics" integer NOT NULL,
	"pass" integer NOT NULL,
	"found" integer DEFAULT 0 NOT NULL,
	"fixed" integer DEFAULT 0 NOT NULL,
	"open" integer DEFAULT 0 NOT NULL,
	"advisory" integer DEFAULT 0 NOT NULL,
	"verdict" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"mockup_id" uuid,
	"mockup_version" integer,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_review_kind_chk" CHECK ("item_review"."kind" in ('plan', 'code', 'mockup', 'screens')),
	CONSTRAINT "item_review_verdict_chk" CHECK ("item_review"."verdict" in ('approved', 'revised')),
	CONSTRAINT "item_review_pass_chk" CHECK ("item_review"."pass" in (1, 2)),
	CONSTRAINT "item_review_critics_chk" CHECK ("item_review"."critics" between 1 and 20),
	CONSTRAINT "item_review_counts_chk" CHECK ("item_review"."found" between 0 and 999 and "item_review"."fixed" between 0 and 999 and "item_review"."open" between 0 and 999 and "item_review"."advisory" between 0 and 999),
	CONSTRAINT "item_review_resolved_chk" CHECK ("item_review"."fixed" + "item_review"."open" <= "item_review"."found"),
	CONSTRAINT "item_review_summary_chk" CHECK (char_length("item_review"."summary") <= 240),
	CONSTRAINT "item_review_other_mockup_chk" CHECK ("item_review"."kind" = 'mockup' or ("item_review"."mockup_id" is null and "item_review"."mockup_version" is null)),
	CONSTRAINT "item_review_mockup_version_chk" CHECK ("item_review"."kind" <> 'mockup' or "item_review"."mockup_version" is not null)
);
--> statement-breakpoint
ALTER TABLE "item_review" ADD CONSTRAINT "item_review_org_id_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."org"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_review" ADD CONSTRAINT "item_review_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_review" ADD CONSTRAINT "item_review_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_review" ADD CONSTRAINT "item_review_mockup_id_mockup_id_fk" FOREIGN KEY ("mockup_id") REFERENCES "public"."mockup"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_review_item_idx" ON "item_review" USING btree ("item_id","kind","created_at" DESC NULLS LAST);