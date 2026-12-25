CREATE TABLE IF NOT EXISTS `slack_user_links` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`integration_id` text,
	`slack_team_id` text NOT NULL,
	`slack_user_id` text NOT NULL,
	`slack_email` text,
	`slack_display_name` text,
	`dm_channel_id` text,
	`prefs_json` text DEFAULT '{}' NOT NULL,
	`linked_at` integer NOT NULL,
	`last_active_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`integration_id`) REFERENCES `integrations`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `slack_user_links_team_user_unique_idx` ON `slack_user_links` (`slack_team_id`, `slack_user_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `slack_user_links_user_idx` ON `slack_user_links` (`user_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `approval_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`requester_user_id` text NOT NULL,
	`approver_user_id` text,
	`approver_slack_user_id` text,
	`organization_id` text,
	`kind` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`title` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`decision_note` text,
	`decided_by_user_id` text,
	`decided_by_slack_user_id` text,
	`decided_at` integer,
	`expires_at` integer,
	`slack_team_id` text,
	`slack_channel_id` text,
	`slack_message_ts` text,
	`related_task_id` text,
	`execution_result_json` text,
	`reminder_sent_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`requester_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`approver_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`related_task_id`) REFERENCES `external_tasks`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `approval_requests_requester_status_idx` ON `approval_requests` (`requester_user_id`, `status`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `approval_requests_approver_status_idx` ON `approval_requests` (`approver_user_id`, `status`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `approval_requests_status_expires_idx` ON `approval_requests` (`status`, `expires_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `slack_auto_updates` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`target_channel` text NOT NULL,
	`format` text DEFAULT 'standup' NOT NULL,
	`cadence` text DEFAULT 'weekdays' NOT NULL,
	`run_time` text DEFAULT '09:30' NOT NULL,
	`day_of_week` integer,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`require_approval` integer DEFAULT 0 NOT NULL,
	`skip_if_empty` integer DEFAULT 1 NOT NULL,
	`on_leave_behavior` text DEFAULT 'skip' NOT NULL,
	`also_post_team_feed` integer DEFAULT 0 NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`last_run_at` integer,
	`next_run_at` integer,
	`last_status` text,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `slack_auto_updates_user_enabled_idx` ON `slack_auto_updates` (`user_id`, `enabled`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `slack_auto_updates_due_idx` ON `slack_auto_updates` (`enabled`, `next_run_at`);
--> statement-breakpoint
ALTER TABLE `agent_schedules` ADD COLUMN `require_slack_approval` integer DEFAULT 0 NOT NULL;
