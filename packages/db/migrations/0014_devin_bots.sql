CREATE TABLE IF NOT EXISTS `devin_bots` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`project_id` text NOT NULL,
	`integration_id` text,
	`name` text NOT NULL,
	`kind` text DEFAULT 'outcome_bot' NOT NULL,
	`connection_mode` text DEFAULT 'devin_v3_session' NOT NULL,
	`external_bot_id` text,
	`bot_session_id` text,
	`bot_url` text,
	`outcome_goal` text DEFAULT '' NOT NULL,
	`slack_handle` text,
	`slack_channel_id` text,
	`webhook_url` text,
	`default_repos_json` text,
	`route_tags_json` text,
	`auto_ingest_children` integer DEFAULT 1 NOT NULL,
	`auto_link_tasks` integer DEFAULT 1 NOT NULL,
	`auto_create_unmatched_tasks` integer DEFAULT 0 NOT NULL,
	`auto_include_in_standup` integer DEFAULT 1 NOT NULL,
	`require_slack_approval` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`needs_you_count` integer DEFAULT 0 NOT NULL,
	`active_children_count` integer DEFAULT 0 NOT NULL,
	`last_message` text,
	`last_error` text,
	`last_synced_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`integration_id`) REFERENCES `integrations`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `devin_bots_user_project_idx` ON `devin_bots` (`user_id`, `project_id`, `status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `devin_bots_user_integration_idx` ON `devin_bots` (`user_id`, `integration_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `devin_bots_external_idx` ON `devin_bots` (`user_id`, `external_bot_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `devin_bots_session_idx` ON `devin_bots` (`user_id`, `bot_session_id`);
--> statement-breakpoint
ALTER TABLE `devin_sessions` ADD COLUMN `bot_id` text REFERENCES `devin_bots`(`id`) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE `devin_sessions` ADD COLUMN `parent_devin_session_id` text;
--> statement-breakpoint
ALTER TABLE `devin_sessions` ADD COLUMN `is_bot_root` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `devin_sessions` ADD COLUMN `needs_attention` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `devin_sessions` ADD COLUMN `attention_reason` text;
--> statement-breakpoint
ALTER TABLE `devin_sessions` ADD COLUMN `acu_used` real;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `devin_sessions_user_bot_idx` ON `devin_sessions` (`user_id`, `bot_id`, `updated_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `devin_sessions_parent_idx` ON `devin_sessions` (`user_id`, `parent_devin_session_id`);
--> statement-breakpoint
ALTER TABLE `agent_schedules` ADD COLUMN `target_devin_bot_id` text REFERENCES `devin_bots`(`id`) ON DELETE SET NULL;
