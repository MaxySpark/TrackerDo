CREATE TABLE IF NOT EXISTS `task_pr_links` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `task_id` text NOT NULL,
  `pr_task_id` text NOT NULL,
  `link_source` text DEFAULT 'manual' NOT NULL,
  `created_at` integer NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`task_id`) REFERENCES `external_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`pr_task_id`) REFERENCES `external_tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX IF NOT EXISTS `task_pr_links_unique_idx` ON `task_pr_links` (`task_id`, `pr_task_id`);
CREATE INDEX IF NOT EXISTS `task_pr_links_user_task_idx` ON `task_pr_links` (`user_id`, `task_id`);
CREATE INDEX IF NOT EXISTS `task_pr_links_pr_idx` ON `task_pr_links` (`pr_task_id`);
