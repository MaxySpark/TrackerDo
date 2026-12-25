CREATE TABLE IF NOT EXISTS `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`kind` text DEFAULT 'personal' NOT NULL,
	`icon` text DEFAULT 'layers' NOT NULL,
	`color` text DEFAULT '#6346e8' NOT NULL,
	`communication_profile` text DEFAULT 'office_standup' NOT NULL,
	`ai_brief` text DEFAULT '' NOT NULL,
	`column_labels_json` text,
	`voice_aliases_json` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`is_default` integer DEFAULT 0 NOT NULL,
	`archived_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `projects_user_slug_unique_idx` ON `projects` (`user_id`, `slug`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `projects_user_sort_idx` ON `projects` (`user_id`, `archived_at`, `sort_order`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `project_integrations` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`project_id` text NOT NULL,
	`integration_id` text NOT NULL,
	`role` text DEFAULT 'source' NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`filter_config_json` text,
	`devin_config_json` text,
	`comms_config_json` text,
	`enabled` integer DEFAULT 1 NOT NULL,
	`last_synced_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`integration_id`) REFERENCES `integrations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_integrations_project_idx` ON `project_integrations` (`project_id`, `role`, `enabled`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_integrations_integration_idx` ON `project_integrations` (`integration_id`);
--> statement-breakpoint
ALTER TABLE `integrations` ADD COLUMN `scope` text DEFAULT 'global' NOT NULL;
--> statement-breakpoint
ALTER TABLE `integrations` ADD COLUMN `owner_project_id` text REFERENCES `projects`(`id`) ON DELETE set null;
--> statement-breakpoint
ALTER TABLE `external_tasks` ADD COLUMN `project_id` text REFERENCES `projects`(`id`) ON DELETE set null;
--> statement-breakpoint
ALTER TABLE `external_tasks` ADD COLUMN `project_integration_id` text REFERENCES `project_integrations`(`id`) ON DELETE set null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `external_tasks_user_project_idx` ON `external_tasks` (`user_id`, `project_id`, `archived_at`);
--> statement-breakpoint
ALTER TABLE `devin_sessions` ADD COLUMN `project_id` text REFERENCES `projects`(`id`) ON DELETE set null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `devin_sessions_user_project_idx` ON `devin_sessions` (`user_id`, `project_id`, `created_at`);
--> statement-breakpoint
ALTER TABLE `agent_schedules` ADD COLUMN `project_id` text REFERENCES `projects`(`id`) ON DELETE set null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `agent_schedules_user_project_idx` ON `agent_schedules` (`user_id`, `project_id`, `enabled`);
--> statement-breakpoint
ALTER TABLE `background_jobs` ADD COLUMN `project_id` text REFERENCES `projects`(`id`) ON DELETE set null;
--> statement-breakpoint
ALTER TABLE `approval_requests` ADD COLUMN `project_id` text REFERENCES `projects`(`id`) ON DELETE set null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `approval_requests_project_status_idx` ON `approval_requests` (`project_id`, `status`, `created_at`);
--> statement-breakpoint
ALTER TABLE `slack_auto_updates` ADD COLUMN `project_id` text REFERENCES `projects`(`id`) ON DELETE set null;
--> statement-breakpoint
ALTER TABLE `slack_auto_updates` ADD COLUMN `integration_id` text REFERENCES `integrations`(`id`) ON DELETE set null;
--> statement-breakpoint
ALTER TABLE `slack_auto_updates` ADD COLUMN `communication_profile` text DEFAULT 'office_standup' NOT NULL;
--> statement-breakpoint
-- Zero-data-loss production backfill: create a renameable Default Board for every existing user
INSERT OR IGNORE INTO `projects` (
	`id`,
	`user_id`,
	`slug`,
	`name`,
	`description`,
	`kind`,
	`icon`,
	`color`,
	`communication_profile`,
	`ai_brief`,
	`sort_order`,
	`is_default`,
	`created_at`,
	`updated_at`
)
SELECT
	'proj-default-' || `id`,
	`id`,
	'default',
	'Default Board',
	'Your default workspace board. Rename or customize anytime.',
	'personal',
	'layers',
	'#6346e8',
	'office_standup',
	'',
	0,
	1,
	CAST(strftime('%s', 'now') AS INTEGER),
	CAST(strftime('%s', 'now') AS INTEGER)
FROM `user`;
--> statement-breakpoint
-- Adopt all existing tasks into each user's Default Board
UPDATE `external_tasks`
SET `project_id` = 'proj-default-' || `user_id`
WHERE `project_id` IS NULL
  AND EXISTS (SELECT 1 FROM `projects` p WHERE p.`id` = 'proj-default-' || `external_tasks`.`user_id`);
--> statement-breakpoint
-- Adopt all existing Devin sessions into each user's Default Board
UPDATE `devin_sessions`
SET `project_id` = 'proj-default-' || `user_id`
WHERE `project_id` IS NULL
  AND EXISTS (SELECT 1 FROM `projects` p WHERE p.`id` = 'proj-default-' || `devin_sessions`.`user_id`);
--> statement-breakpoint
-- Adopt all existing scheduled agents into each user's Default Board
UPDATE `agent_schedules`
SET `project_id` = 'proj-default-' || `user_id`
WHERE `project_id` IS NULL
  AND EXISTS (SELECT 1 FROM `projects` p WHERE p.`id` = 'proj-default-' || `agent_schedules`.`user_id`);
--> statement-breakpoint
-- Adopt all existing background jobs into each user's Default Board
UPDATE `background_jobs`
SET `project_id` = 'proj-default-' || `user_id`
WHERE `project_id` IS NULL
  AND EXISTS (SELECT 1 FROM `projects` p WHERE p.`id` = 'proj-default-' || `background_jobs`.`user_id`);
--> statement-breakpoint
-- Adopt all existing approval requests into each requester's Default Board
UPDATE `approval_requests`
SET `project_id` = 'proj-default-' || `requester_user_id`
WHERE `project_id` IS NULL
  AND EXISTS (SELECT 1 FROM `projects` p WHERE p.`id` = 'proj-default-' || `approval_requests`.`requester_user_id`);
--> statement-breakpoint
-- Adopt all existing Slack auto-updates into each user's Default Board
UPDATE `slack_auto_updates`
SET `project_id` = 'proj-default-' || `user_id`
WHERE `project_id` IS NULL
  AND EXISTS (SELECT 1 FROM `projects` p WHERE p.`id` = 'proj-default-' || `slack_auto_updates`.`user_id`);
--> statement-breakpoint
-- Bind existing non-Spotify integrations to each user's Default Board while preserving global reusability & sync watermarks
INSERT OR IGNORE INTO `project_integrations` (
	`id`,
	`user_id`,
	`project_id`,
	`integration_id`,
	`role`,
	`label`,
	`enabled`,
	`last_synced_at`,
	`created_at`,
	`updated_at`
)
SELECT
	'pbind-default-' || i.`id`,
	i.`user_id`,
	'proj-default-' || i.`user_id`,
	i.`id`,
	CASE
		WHEN i.`provider` = 'devin' THEN 'devin'
		WHEN i.`provider` = 'slack' THEN 'comms'
		ELSE 'source'
	END,
	i.`display_name`,
	1,
	i.`last_synced_at`,
	i.`created_at`,
	i.`updated_at`
FROM `integrations` i
WHERE i.`provider` != 'spotify'
  AND EXISTS (SELECT 1 FROM `projects` p WHERE p.`id` = 'proj-default-' || i.`user_id`);
