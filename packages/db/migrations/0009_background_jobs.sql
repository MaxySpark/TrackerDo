CREATE TABLE IF NOT EXISTS `background_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`source_provider` text,
	`integration_id` text,
	`external_run_id` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`stage` text,
	`progress_current` integer,
	`progress_total` integer,
	`result_summary` text,
	`error` text,
	`action_url` text,
	`metadata_json` text,
	`started_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`integration_id`) REFERENCES `integrations`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `background_jobs_user_started_idx` ON `background_jobs` (`user_id`, `started_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `background_jobs_user_status_idx` ON `background_jobs` (`user_id`, `status`, `updated_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `background_jobs_external_run_idx` ON `background_jobs` (`external_run_id`);
