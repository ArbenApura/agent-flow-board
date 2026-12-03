-- The Testing feature is removed (AFB-20261203-0242) and its data is dropped (the owner's call). Defect tasks filed by test runs
-- are ordinary tasks and stay. The proof pictures under the testproofs folder of the file storage are not rows: delete that
-- folder once after the upgrade. The owner of the tables drops them, so forced row level security needs no lifting here.
DROP TABLE "test_case" CASCADE;--> statement-breakpoint
DROP TABLE "test_case_version" CASCADE;--> statement-breakpoint
DROP TABLE "test_counter" CASCADE;--> statement-breakpoint
DROP TABLE "test_plan_case" CASCADE;--> statement-breakpoint
DROP TABLE "test_proof" CASCADE;--> statement-breakpoint
DROP TABLE "test_result" CASCADE;--> statement-breakpoint
DROP TABLE "test_run" CASCADE;--> statement-breakpoint
DROP TABLE "test_surface" CASCADE;--> statement-breakpoint
ALTER TABLE "project" DROP COLUMN "testing_since";