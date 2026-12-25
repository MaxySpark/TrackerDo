ALTER TABLE `worklogs` ADD COLUMN `project_id` text REFERENCES `projects`(`id`) ON DELETE set null;
--> statement-breakpoint
-- Zero-data-loss backfill: assign every existing worklog to each user's Default Board
UPDATE `worklogs`
SET `project_id` = COALESCE(
	(SELECT p.`id` FROM `projects` p WHERE p.`user_id` = `worklogs`.`user_id` AND p.`is_default` = 1 LIMIT 1),
	'proj-default-' || `user_id`
)
WHERE `project_id` IS NULL
  AND EXISTS (SELECT 1 FROM `projects` p WHERE p.`user_id` = `worklogs`.`user_id`);
--> statement-breakpoint
DROP INDEX IF EXISTS `worklogs_user_date_unique_idx`;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `worklogs_user_project_date_unique_idx` ON `worklogs` (`user_id`, `project_id`, `date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `worklogs_user_date_idx` ON `worklogs` (`user_id`, `date`);
