ALTER TABLE `user` ADD COLUMN `timezone` text;
--> statement-breakpoint
ALTER TABLE `user` ADD COLUMN `timezone_auto_detect` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `user` ADD COLUMN `workday_rollover_hour` integer DEFAULT 0 NOT NULL;
