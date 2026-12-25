CREATE TABLE IF NOT EXISTS `mcp_oauth_used_codes` (
	`jti` text PRIMARY KEY NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `mcp_oauth_used_codes_expires_idx` ON `mcp_oauth_used_codes` (`expires_at`);
