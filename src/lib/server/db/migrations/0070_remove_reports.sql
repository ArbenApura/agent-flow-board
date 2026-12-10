-- The PDF report feature is removed (AFB-20261210-1213) with its data: plan reports, report themes, their logo and font
-- files, and the report byline and footer of a project. The PDFs, page pictures and theme files under the reports and
-- project-assets folders of the file storage are not rows: delete them once after the upgrade with
-- yarn server attachments purge-report-files. The owner of the tables drops them, so forced row level security needs no lifting.
DROP TABLE "project_asset" CASCADE;--> statement-breakpoint
DROP TABLE "report" CASCADE;--> statement-breakpoint
DROP TABLE "report_theme" CASCADE;--> statement-breakpoint
ALTER TABLE "project" DROP COLUMN "report_byline";--> statement-breakpoint
ALTER TABLE "project" DROP COLUMN "report_footer";