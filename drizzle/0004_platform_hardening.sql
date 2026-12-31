ALTER TABLE `community_contributions` ADD `image_hash` text;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_contributions_image_hash` ON `community_contributions` (`image_hash`);--> statement-breakpoint
ALTER TABLE `contributors` ADD `user_id` text REFERENCES platform_users(id);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_contributors_user` ON `contributors` (`user_id`);--> statement-breakpoint
ALTER TABLE `retailer_subscriptions` ADD `provider_payment_id` text;