CREATE TABLE "project_asset" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"mime" text NOT NULL,
	"storage_key" text NOT NULL,
	"size" bigint NOT NULL,
	"sha256" text NOT NULL,
	"name" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_asset_kind_chk" CHECK ("project_asset"."kind" in ('logo', 'font')),
	CONSTRAINT "project_asset_name_chk" CHECK (char_length("project_asset"."name") between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "report_theme" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"theme" jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_theme_version_chk" CHECK ("report_theme"."version" between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "report" DROP CONSTRAINT "report_pages_chk";--> statement-breakpoint
ALTER TABLE "report" ALTER COLUMN "spec" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "report" ADD COLUMN "source" text DEFAULT 'built' NOT NULL;--> statement-breakpoint
ALTER TABLE "report" ADD COLUMN "theme_name" text;--> statement-breakpoint
ALTER TABLE "report" ADD COLUMN "theme_version" integer;--> statement-breakpoint
ALTER TABLE "project_asset" ADD CONSTRAINT "project_asset_org_id_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."org"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_asset" ADD CONSTRAINT "project_asset_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_theme" ADD CONSTRAINT "report_theme_org_id_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."org"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_theme" ADD CONSTRAINT "report_theme_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_asset_key_uq" ON "project_asset" USING btree ("storage_key");--> statement-breakpoint
CREATE INDEX "project_asset_project_idx" ON "project_asset" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "report_theme_version_uq" ON "report_theme" USING btree ("project_id","version");--> statement-breakpoint
ALTER TABLE "report" ADD CONSTRAINT "report_source_chk" CHECK ("report"."source" in ('built', 'external'));--> statement-breakpoint
ALTER TABLE "report" ADD CONSTRAINT "report_pages_chk" CHECK (("report"."source" = 'built' and "report"."pages" between 1 and 20 and "report"."spec" is not null) or ("report"."source" = 'external' and "report"."pages" between 1 and 200));