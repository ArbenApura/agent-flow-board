CREATE TABLE "trace_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"settles_id" uuid,
	"phase_key" text,
	"key" text NOT NULL,
	"staged" boolean DEFAULT false NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL,
	"class" text NOT NULL,
	"text" text NOT NULL,
	"screen" text DEFAULT '' NOT NULL,
	"place" text DEFAULT '' NOT NULL,
	"shown_in" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fingerprint" text DEFAULT '' NOT NULL,
	"everywhere" boolean DEFAULT false NOT NULL,
	"settled_phases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"met_how" text,
	"results" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evidence" text,
	"reason" text,
	"tried" text,
	"instead" text,
	"effect" text,
	"allowed_kind" text,
	"winner" uuid,
	"approval_words" text,
	"approval_on" text,
	"note" text,
	"settled_at" timestamp with time zone,
	"settled_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "trace_line_key_uq" UNIQUE("source_id","key","staged"),
	CONSTRAINT "trace_line_class_chk" CHECK ("trace_line"."class" in ('text', 'control', 'picture', 'region', 'row', 'unchecked', 'extra', 'agreed', 'drawn', 'proposed', 'stage-later', 'background', 'reference', 'unlisted')),
	CONSTRAINT "trace_line_state_chk" CHECK ("trace_line"."state" in ('open', 'met', 'allowed', 'asked', 'differs', 'excluded', 'superseded', 'retired')),
	CONSTRAINT "trace_line_key_chk" CHECK (char_length("trace_line"."key") between 8 and 64),
	CONSTRAINT "trace_line_text_chk" CHECK (char_length("trace_line"."text") <= 2000 and char_length("trace_line"."screen") <= 300 and char_length("trace_line"."place") <= 1000 and char_length("trace_line"."fingerprint") <= 64),
	CONSTRAINT "trace_line_fields_chk" CHECK (coalesce(char_length("trace_line"."evidence"), 0) <= 2000 and coalesce(char_length("trace_line"."tried"), 0) <= 2000 and coalesce(char_length("trace_line"."instead"), 0) <= 2000 and coalesce(char_length("trace_line"."effect"), 0) <= 2000 and coalesce(char_length("trace_line"."note"), 0) <= 2000 and coalesce(char_length("trace_line"."approval_words"), 0) <= 1000),
	CONSTRAINT "trace_line_differs_chk" CHECK ("trace_line"."state" <> 'differs' or ("trace_line"."reason" is not null and "trace_line"."approval_words" is not null and "trace_line"."approval_on" is not null))
);
--> statement-breakpoint
CREATE TABLE "trace_source" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"list" text NOT NULL,
	"title" text NOT NULL,
	"board" text DEFAULT '' NOT NULL,
	"attachment_id" uuid,
	"mockup_id" uuid,
	"mockup_version" integer,
	"checksum" text NOT NULL,
	"converter_version" integer,
	"imported" boolean DEFAULT false NOT NULL,
	"widths" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"view_height" integer,
	"states" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'loading' NOT NULL,
	"staging" jsonb,
	"lines" integer DEFAULT 0 NOT NULL,
	"uncovered" integer DEFAULT 0 NOT NULL,
	"plans" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "trace_source_list_chk" CHECK ("trace_source"."list" in ('design', 'requirement')),
	CONSTRAINT "trace_source_status_chk" CHECK ("trace_source"."status" in ('loading', 'complete', 'abandoned')),
	CONSTRAINT "trace_source_text_chk" CHECK (char_length("trace_source"."title") <= 300 and char_length("trace_source"."board") <= 120)
);
--> statement-breakpoint
ALTER TABLE "trace_line" ADD CONSTRAINT "trace_line_org_id_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."org"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trace_line" ADD CONSTRAINT "trace_line_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trace_line" ADD CONSTRAINT "trace_line_source_id_trace_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."trace_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trace_line" ADD CONSTRAINT "trace_line_settles_id_item_id_fk" FOREIGN KEY ("settles_id") REFERENCES "public"."item"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trace_source" ADD CONSTRAINT "trace_source_org_id_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."org"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trace_source" ADD CONSTRAINT "trace_source_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trace_source" ADD CONSTRAINT "trace_source_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trace_source" ADD CONSTRAINT "trace_source_attachment_id_attachment_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."attachment"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trace_source" ADD CONSTRAINT "trace_source_mockup_id_mockup_id_fk" FOREIGN KEY ("mockup_id") REFERENCES "public"."mockup"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trace_line_settles_idx" ON "trace_line" USING btree ("settles_id","phase_key","state");--> statement-breakpoint
CREATE INDEX "trace_line_source_idx" ON "trace_line" USING btree ("source_id","state","seq");--> statement-breakpoint
CREATE INDEX "trace_source_item_idx" ON "trace_source" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "trace_source_mockup_idx" ON "trace_source" USING btree ("mockup_id");--> statement-breakpoint
CREATE INDEX "trace_source_attachment_idx" ON "trace_source" USING btree ("attachment_id");