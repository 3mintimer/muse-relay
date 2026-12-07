CREATE TABLE `widget_notifications` (
	`binding` text PRIMARY KEY NOT NULL,
	`writer` text NOT NULL,
	`recipient` text,
	`language` text NOT NULL,
	`expires_at` integer NOT NULL,
	`last_revision` integer DEFAULT 0 NOT NULL,
	`pending_id` text,
	`pending_until` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `widget_notifications_writer_unique` ON `widget_notifications` (`writer`);--> statement-breakpoint
CREATE UNIQUE INDEX `widget_notifications_recipient_unique` ON `widget_notifications` (`recipient`);--> statement-breakpoint
CREATE INDEX `widget_notifications_expiry` ON `widget_notifications` (`expires_at`);