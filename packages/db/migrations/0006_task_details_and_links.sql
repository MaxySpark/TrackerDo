ALTER TABLE `external_tasks` ADD COLUMN `description` text;
ALTER TABLE `external_tasks` ADD COLUMN `priority` text;
ALTER TABLE `external_tasks` ADD COLUMN `due_date` text;
ALTER TABLE `external_tasks` ADD COLUMN `merged_sources_json` text;

CREATE TABLE IF NOT EXISTS `task_links` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `source_task_id` text NOT NULL,
  `target_task_id` text NOT NULL,
  `relation` text DEFAULT 'relates_to' NOT NULL,
  `created_at` integer NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`source_task_id`) REFERENCES `external_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`target_task_id`) REFERENCES `external_tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX IF NOT EXISTS `task_links_pair_unique_idx` ON `task_links` (`source_task_id`, `target_task_id`);
CREATE INDEX IF NOT EXISTS `task_links_user_source_idx` ON `task_links` (`user_id`, `source_task_id`);
CREATE INDEX IF NOT EXISTS `task_links_user_target_idx` ON `task_links` (`user_id`, `target_task_id`);
