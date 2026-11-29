CREATE TABLE "project_deletion_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"project_key" text NOT NULL,
	"project_name" text NOT NULL,
	"event" text NOT NULL,
	"actor_user_id" text,
	"actor_label" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_deletion_log_event_chk" CHECK ("project_deletion_log"."event" in ('deleted', 'restored', 'purged'))
);
--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "purge_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_deletion_log" ADD CONSTRAINT "project_deletion_log_org_id_org_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."org"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_deletion_log_project_idx" ON "project_deletion_log" USING btree ("project_id");