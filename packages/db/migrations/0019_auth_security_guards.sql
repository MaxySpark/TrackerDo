CREATE TABLE IF NOT EXISTS `auth_rate_limits` (
	`bucket_key` text PRIMARY KEY NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`reset_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `auth_rate_limits_reset_idx` ON `auth_rate_limits` (`reset_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `used_signup_challenges` (
	`challenge_id` text PRIMARY KEY NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `used_signup_challenges_expires_idx` ON `used_signup_challenges` (`expires_at`);
