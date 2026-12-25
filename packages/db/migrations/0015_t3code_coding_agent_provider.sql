ALTER TABLE `devin_sessions` ADD COLUMN `provider` text DEFAULT 'devin' NOT NULL;
--> statement-breakpoint
ALTER TABLE `devin_sessions` ADD COLUMN `metadata_json` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `devin_sessions_user_provider_idx` ON `devin_sessions` (`user_id`, `provider`, `created_at`);
