CREATE TABLE IF NOT EXISTS `mcp_oauth_refresh_tokens` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`client_name` text NOT NULL,
	`scope` text NOT NULL,
	`resource` text,
	`issued_at` text NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `mcp_oauth_refresh_tokens_user_idx` ON `mcp_oauth_refresh_tokens` (`user_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `mcp_oauth_refresh_tokens_expires_idx` ON `mcp_oauth_refresh_tokens` (`expires_at`);
