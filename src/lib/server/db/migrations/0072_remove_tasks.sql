-- HAND ADDED: THE ROWS THAT POINT AT TASKS GO FIRST, SO THE CHECK CONSTRAINT BELOW IS RE-ADDED ON CLEAN DATA
-- The owner is bound by forced row level security (the policies name only the runtime role), so the forcing is lifted for these deletes and put back at once, as in 0053; secure() applies it again after the migration.
ALTER TABLE "note_link" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DELETE FROM "note_link" WHERE "target_kind" = 'task';--> statement-breakpoint
ALTER TABLE "note_link" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "comment" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DELETE FROM "comment" WHERE "task_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "comment" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "task" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "task" CASCADE;--> statement-breakpoint
ALTER TABLE "note_link" DROP CONSTRAINT "note_link_kind_chk";--> statement-breakpoint
-- HAND EDITED: DROPPING THE TASK TABLE WITH CASCADE ALREADY REMOVED THIS FOREIGN KEY
ALTER TABLE "comment" DROP CONSTRAINT IF EXISTS "comment_task_id_task_id_fk";
--> statement-breakpoint
ALTER TABLE "project_counter" DROP COLUMN "next_task";--> statement-breakpoint
ALTER TABLE "comment" DROP COLUMN "task_id";--> statement-breakpoint
ALTER TABLE "note_link" ADD CONSTRAINT "note_link_kind_chk" CHECK ("note_link"."target_kind" in ('item', 'mockup', 'note'));