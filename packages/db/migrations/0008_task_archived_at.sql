ALTER TABLE `external_tasks` ADD COLUMN `archived_at` integer;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `external_tasks_user_archived_idx` ON `external_tasks` (`user_id`, `archived_at`);
