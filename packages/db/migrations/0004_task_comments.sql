CREATE TABLE IF NOT EXISTS `task_comments` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `task_id` text NOT NULL,
  `content_json` text DEFAULT '{}' NOT NULL,
  `content_markdown` text DEFAULT '' NOT NULL,
  `content_text` text DEFAULT '' NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`task_id`) REFERENCES `external_tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE INDEX IF NOT EXISTS `task_comments_user_task_idx` ON `task_comments` (`user_id`, `task_id`, `created_at`);
