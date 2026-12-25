CREATE TABLE IF NOT EXISTS `billing_accounts` (
	`user_id` text PRIMARY KEY NOT NULL REFERENCES `user`(`id`) ON DELETE cascade,
	`polar_customer_id` text,
	`polar_subscription_id` text,
	`polar_product_id` text,
	`plan` text DEFAULT 'trial' NOT NULL,
	`billing_interval` text,
	`status` text DEFAULT 'trialing' NOT NULL,
	`cancel_at_period_end` integer DEFAULT false NOT NULL,
	`current_period_start` integer,
	`current_period_end` integer,
	`last_order_id` text,
	`last_order_amount_cents` integer,
	`last_order_currency` text,
	`last_synced_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `billing_accounts_polar_customer_idx` ON `billing_accounts` (`polar_customer_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `billing_accounts_polar_subscription_idx` ON `billing_accounts` (`polar_subscription_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `polar_webhook_events` (
	`webhook_id` text PRIMARY KEY NOT NULL,
	`event_type` text NOT NULL,
	`payload_summary` text,
	`processed_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `polar_webhook_events_processed_idx` ON `polar_webhook_events` (`processed_at`);
