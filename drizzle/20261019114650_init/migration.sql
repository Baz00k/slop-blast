CREATE TABLE `blocks` (
	`id` text PRIMARY KEY,
	`owner_id` text NOT NULL,
	`target_id` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_blocks_owner_id_users_id_fk` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_blocks_target_id_users_id_fk` FOREIGN KEY (`target_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `blocks_pair` UNIQUE(`owner_id`,`target_id`),
	CONSTRAINT "blocks_not_self" CHECK("owner_id" != "target_id")
);
--> statement-breakpoint
CREATE TABLE `challenges` (
	`session_hash` text PRIMARY KEY,
	`ceremony` text NOT NULL,
	`challenge` text NOT NULL UNIQUE,
	`candidate_id` text,
	`username` text,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_challenges_session_hash_sessions_token_hash_fk` FOREIGN KEY (`session_hash`) REFERENCES `sessions`(`token_hash`) ON DELETE CASCADE,
	CONSTRAINT "challenges_ceremony" CHECK("ceremony" IN ('register','login','passkey'))
);
--> statement-breakpoint
CREATE TABLE `credentials` (
	`id` text PRIMARY KEY,
	`credential_id` text NOT NULL UNIQUE,
	`user_id` text NOT NULL,
	`public_key` blob NOT NULL,
	`counter` integer NOT NULL,
	`transports` text NOT NULL,
	`label` text NOT NULL,
	`device_type` text NOT NULL,
	`backed_up` integer NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_credentials_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `friendships` (
	`id` text PRIMARY KEY,
	`user_a` text NOT NULL,
	`user_b` text NOT NULL,
	`requester_id` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_friendships_user_a_users_id_fk` FOREIGN KEY (`user_a`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_friendships_user_b_users_id_fk` FOREIGN KEY (`user_b`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_friendships_requester_id_users_id_fk` FOREIGN KEY (`requester_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `friendships_pair` UNIQUE(`user_a`,`user_b`),
	CONSTRAINT "friendships_status" CHECK("status" IN ('pending','accepted')),
	CONSTRAINT "friendships_order" CHECK("user_a" < "user_b"),
	CONSTRAINT "friendships_requester" CHECK("requester_id" IN ("user_a", "user_b"))
);
--> statement-breakpoint
CREATE TABLE `play_mutations` (
	`run_id` text NOT NULL,
	`id` text NOT NULL,
	`revision` integer NOT NULL,
	`request_hash` text NOT NULL,
	`result_json` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `play_mutations_pk` PRIMARY KEY(`run_id`, `id`),
	CONSTRAINT `fk_play_mutations_run_id_run_checkpoints_run_id_fk` FOREIGN KEY (`run_id`) REFERENCES `run_checkpoints`(`run_id`) ON DELETE CASCADE,
	CONSTRAINT `play_mutations_revision` UNIQUE(`run_id`,`revision`)
);
--> statement-breakpoint
CREATE TABLE `ranked_bests` (
	`user_id` text NOT NULL,
	`mode` text NOT NULL,
	`day` text NOT NULL,
	`run_id` text NOT NULL UNIQUE,
	`score` integer NOT NULL,
	`lines` integer NOT NULL,
	`moves` integer NOT NULL,
	`submitted_at` integer NOT NULL,
	CONSTRAINT `ranked_bests_pk` PRIMARY KEY(`user_id`, `mode`, `day`),
	CONSTRAINT `fk_ranked_bests_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_ranked_bests_run_id_runs_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ranked_bests_mode" CHECK("mode" IN ('classic','daily'))
);
--> statement-breakpoint
CREATE TABLE `rate_limits` (
	`key` text PRIMARY KEY,
	`count` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `run_checkpoints` (
	`run_id` text PRIMARY KEY,
	`revision` integer NOT NULL,
	`state_json` text NOT NULL,
	`updated_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_run_checkpoints_run_id_runs_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON DELETE CASCADE,
	CONSTRAINT "run_checkpoints_revision" CHECK("revision" >= 0)
);
--> statement-breakpoint
CREATE TABLE `runs` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`seed` integer NOT NULL,
	`mode` text NOT NULL,
	`day` text,
	`rules_version` integer NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`proof_hash` text,
	`score` integer,
	`lines` integer,
	`moves` integer,
	`submitted_at` integer,
	`client_run_id` text,
	`best_combo` integer,
	CONSTRAINT `fk_runs_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "runs_mode" CHECK("mode" IN ('classic','daily')),
	CONSTRAINT "runs_rules_version" CHECK("rules_version" IN (3,4))
);
--> statement-breakpoint
CREATE TABLE `save_mutations` (
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`request_hash` text NOT NULL,
	`result_json` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `save_mutations_pk` PRIMARY KEY(`user_id`, `id`),
	CONSTRAINT `fk_save_mutations_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `save_slots` (
	`user_id` text NOT NULL,
	`mode` text NOT NULL,
	`revision` integer NOT NULL,
	`snapshot_json` text NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `save_slots_pk` PRIMARY KEY(`user_id`, `mode`),
	CONSTRAINT `fk_save_slots_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "save_slots_mode" CHECK("mode" IN ('classic','daily','challenge'))
);
--> statement-breakpoint
CREATE TABLE `saves` (
	`user_id` text PRIMARY KEY,
	`revision` integer NOT NULL,
	`snapshot_json` text NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_saves_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`token_hash` text PRIMARY KEY,
	`csrf_token` text NOT NULL,
	`user_id` text,
	`auth_generation` integer,
	`authenticated_at` integer,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_sessions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `user_records` (
	`user_id` text PRIMARY KEY,
	`best` integer NOT NULL,
	`games` integer NOT NULL,
	`lines` integer NOT NULL,
	`combo` integer NOT NULL,
	CONSTRAINT `fk_user_records_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY,
	`username` text NOT NULL,
	`auth_generation` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `blocks_target` ON `blocks` (`target_id`,`owner_id`);--> statement-breakpoint
CREATE INDEX `challenges_expiry` ON `challenges` (`expires_at`);--> statement-breakpoint
CREATE INDEX `credentials_user` ON `credentials` (`user_id`);--> statement-breakpoint
CREATE INDEX `friendships_b` ON `friendships` (`user_b`,`status`);--> statement-breakpoint
CREATE INDEX `ranked_bests_ranking` ON `ranked_bests` (`mode`,`day`,"score" desc,`submitted_at`,`run_id`);--> statement-breakpoint
CREATE INDEX `rate_limits_expiry` ON `rate_limits` (`expires_at`);--> statement-breakpoint
CREATE INDEX `run_checkpoints_expiry` ON `run_checkpoints` (`expires_at`);--> statement-breakpoint
CREATE INDEX `runs_user` ON `runs` (`user_id`,`submitted_at`,`expires_at`);--> statement-breakpoint
CREATE INDEX `runs_ranking` ON `runs` (`mode`,`day`,`rules_version`,"score" desc,`submitted_at`,`id`);--> statement-breakpoint
CREATE INDEX `runs_expiry` ON `runs` (`expires_at`) WHERE "runs"."submitted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `runs_client_run` ON `runs` (`user_id`,`client_run_id`) WHERE "runs"."client_run_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `save_mutations_expiry` ON `save_mutations` (`created_at`);--> statement-breakpoint
CREATE INDEX `sessions_expiry` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE INDEX `sessions_user` ON `sessions` (`user_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `users_username` ON `users` (lower("username"));