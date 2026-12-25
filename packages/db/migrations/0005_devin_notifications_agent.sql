CREATE TABLE IF NOT EXISTS `devin_sessions` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `integration_id` text,
  `task_id` text,
  `devin_session_id` text NOT NULL,
  `title` text NOT NULL,
  `prompt` text NOT NULL,
  `status` text DEFAULT 'working' NOT NULL,
  `status_detail` text,
  `url` text,
  `repos_json` text,
  `pull_requests_json` text,
  `last_message` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`integration_id`) REFERENCES `integrations`(`id`) ON UPDATE no action ON DELETE set null,
  FOREIGN KEY (`task_id`) REFERENCES `external_tasks`(`id`) ON UPDATE no action ON DELETE set null
);
CREATE INDEX IF NOT EXISTS `devin_sessions_user_task_idx` ON `devin_sessions` (`user_id`, `task_id`, `created_at`);
CREATE INDEX IF NOT EXISTS `devin_sessions_user_created_idx` ON `devin_sessions` (`user_id`, `created_at`);

CREATE TABLE IF NOT EXISTS `notifications` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `kind` text DEFAULT 'reminder' NOT NULL,
  `title` text NOT NULL,
  `body` text NOT NULL,
  `action_url` text,
  `related_task_id` text,
  `metadata_json` text,
  `is_read` integer DEFAULT 0 NOT NULL,
  `read_at` integer,
  `created_at` integer NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`related_task_id`) REFERENCES `external_tasks`(`id`) ON UPDATE no action ON DELETE set null
);
CREATE INDEX IF NOT EXISTS `notifications_user_read_idx` ON `notifications` (`user_id`, `is_read`, `created_at`);
CREATE INDEX IF NOT EXISTS `notifications_user_created_idx` ON `notifications` (`user_id`, `created_at`);

CREATE TABLE IF NOT EXISTS `agent_schedules` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `name` text NOT NULL,
  `description` text DEFAULT '' NOT NULL,
  `prompt` text NOT NULL,
  `cadence` text DEFAULT 'daily' NOT NULL,
  `run_time` text DEFAULT '09:00' NOT NULL,
  `day_of_week` integer,
  `timezone` text DEFAULT 'UTC' NOT NULL,
  `enabled` integer DEFAULT 1 NOT NULL,
  `allow_in_app_notify` integer DEFAULT 1 NOT NULL,
  `allow_slack_reminder` integer DEFAULT 0 NOT NULL,
  `allow_devin_fix` integer DEFAULT 0 NOT NULL,
  `allow_create_task` integer DEFAULT 0 NOT NULL,
  `slack_target` text,
  `last_run_at` integer,
  `next_run_at` integer,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE INDEX IF NOT EXISTS `agent_schedules_user_enabled_idx` ON `agent_schedules` (`user_id`, `enabled`);
CREATE INDEX IF NOT EXISTS `agent_schedules_due_idx` ON `agent_schedules` (`enabled`, `next_run_at`);

CREATE TABLE IF NOT EXISTS `agent_runs` (
  `id` text PRIMARY KEY NOT NULL,
  `schedule_id` text,
  `user_id` text NOT NULL,
  `trigger` text DEFAULT 'manual' NOT NULL,
  `status` text DEFAULT 'completed' NOT NULL,
  `summary` text DEFAULT '' NOT NULL,
  `actions_json` text DEFAULT '[]' NOT NULL,
  `provider` text DEFAULT 'local-fts5' NOT NULL,
  `model` text DEFAULT 'deterministic-agent' NOT NULL,
  `error` text,
  `started_at` integer NOT NULL,
  `finished_at` integer,
  FOREIGN KEY (`schedule_id`) REFERENCES `agent_schedules`(`id`) ON UPDATE no action ON DELETE set null,
  FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE INDEX IF NOT EXISTS `agent_runs_user_started_idx` ON `agent_runs` (`user_id`, `started_at`);
CREATE INDEX IF NOT EXISTS `agent_runs_schedule_started_idx` ON `agent_runs` (`schedule_id`, `started_at`);
