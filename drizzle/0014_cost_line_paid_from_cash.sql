DROP INDEX `uq_cost_lines_sheet_category_note`;--> statement-breakpoint
DROP INDEX `uq_cost_lines_sheet_category_null_note`;--> statement-breakpoint
ALTER TABLE `cost_lines` ADD `paid_from_cash` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_cost_lines_sheet_category_note` ON `cost_lines` (`daily_sheet_id`,`category`,`note`,`paid_from_cash`) WHERE "cost_lines"."note" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_cost_lines_sheet_category_null_note` ON `cost_lines` (`daily_sheet_id`,`category`,`paid_from_cash`) WHERE "cost_lines"."note" IS NULL;