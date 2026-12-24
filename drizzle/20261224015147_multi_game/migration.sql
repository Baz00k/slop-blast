ALTER TABLE `ranked_bests` ADD `game_id` text DEFAULT 'blast' NOT NULL;--> statement-breakpoint
ALTER TABLE `ranked_bests` ADD `stats_json` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `game_id` text DEFAULT 'blast' NOT NULL;--> statement-breakpoint
ALTER TABLE `runs` ADD `stats_json` text;--> statement-breakpoint
ALTER TABLE `save_slots` ADD `game_id` text DEFAULT 'blast' NOT NULL;--> statement-breakpoint
ALTER TABLE `user_records` ADD `game_id` text DEFAULT 'blast' NOT NULL;--> statement-breakpoint
ALTER TABLE `user_records` ADD `stats_json` text;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_ranked_bests` (
	`user_id` text NOT NULL,
	`game_id` text DEFAULT 'blast' NOT NULL,
	`mode` text NOT NULL,
	`day` text NOT NULL,
	`run_id` text NOT NULL UNIQUE,
	`score` integer NOT NULL,
	`lines` integer,
	`moves` integer NOT NULL,
	`submitted_at` integer NOT NULL,
	`stats_json` text,
	CONSTRAINT `ranked_bests_pk` PRIMARY KEY(`user_id`, `game_id`, `mode`, `day`),
	CONSTRAINT `fk_ranked_bests_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_ranked_bests_run_id_runs_id_fk` FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ranked_bests_game" CHECK("game_id" GLOB '[a-z]*' AND "game_id" NOT GLOB '*[^a-z0-9-]*' AND length("game_id") <= 32),
	CONSTRAINT "ranked_bests_mode" CHECK("game_id" <> 'blast' OR ("mode" IN ('classic','daily') AND "lines" IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO `__new_ranked_bests`(`user_id`, `mode`, `day`, `run_id`, `score`, `lines`, `moves`, `submitted_at`) SELECT `user_id`, `mode`, `day`, `run_id`, `score`, `lines`, `moves`, `submitted_at` FROM `ranked_bests`;--> statement-breakpoint
DROP TABLE `ranked_bests`;--> statement-breakpoint
ALTER TABLE `__new_ranked_bests` RENAME TO `ranked_bests`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_runs` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`game_id` text DEFAULT 'blast' NOT NULL,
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
	`stats_json` text,
	CONSTRAINT `fk_runs_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "runs_game" CHECK("game_id" GLOB '[a-z]*' AND "game_id" NOT GLOB '*[^a-z0-9-]*' AND length("game_id") <= 32),
	CONSTRAINT "runs_mode" CHECK("game_id" <> 'blast' OR ("mode" IN ('classic','daily'))),
	CONSTRAINT "runs_rules_version" CHECK("game_id" <> 'blast' OR ("rules_version" IN (3,4)))
);
--> statement-breakpoint
INSERT INTO `__new_runs`(`id`, `user_id`, `seed`, `mode`, `day`, `rules_version`, `created_at`, `expires_at`, `proof_hash`, `score`, `lines`, `moves`, `submitted_at`, `client_run_id`, `best_combo`) SELECT `id`, `user_id`, `seed`, `mode`, `day`, `rules_version`, `created_at`, `expires_at`, `proof_hash`, `score`, `lines`, `moves`, `submitted_at`, `client_run_id`, `best_combo` FROM `runs`;--> statement-breakpoint
DROP TABLE `runs`;--> statement-breakpoint
ALTER TABLE `__new_runs` RENAME TO `runs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_save_slots` (
	`user_id` text NOT NULL,
	`game_id` text DEFAULT 'blast' NOT NULL,
	`mode` text NOT NULL,
	`revision` integer NOT NULL,
	`snapshot_json` text NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `save_slots_pk` PRIMARY KEY(`user_id`, `game_id`, `mode`),
	CONSTRAINT `fk_save_slots_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "save_slots_game" CHECK("game_id" GLOB '[a-z]*' AND "game_id" NOT GLOB '*[^a-z0-9-]*' AND length("game_id") <= 32),
	CONSTRAINT "save_slots_mode" CHECK("game_id" <> 'blast' OR ("mode" IN ('classic','daily','challenge')))
);
--> statement-breakpoint
INSERT INTO `__new_save_slots`(`user_id`, `mode`, `revision`, `snapshot_json`, `updated_at`) SELECT `user_id`, `mode`, `revision`, `snapshot_json`, `updated_at` FROM `save_slots`;--> statement-breakpoint
DROP TABLE `save_slots`;--> statement-breakpoint
ALTER TABLE `__new_save_slots` RENAME TO `save_slots`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_user_records` (
	`user_id` text NOT NULL,
	`game_id` text DEFAULT 'blast' NOT NULL,
	`best` integer NOT NULL,
	`games` integer NOT NULL,
	`lines` integer,
	`combo` integer,
	`stats_json` text,
	CONSTRAINT `user_records_pk` PRIMARY KEY(`user_id`, `game_id`),
	CONSTRAINT `fk_user_records_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "user_records_game" CHECK("game_id" GLOB '[a-z]*' AND "game_id" NOT GLOB '*[^a-z0-9-]*' AND length("game_id") <= 32),
	CONSTRAINT "user_records_stats" CHECK("game_id" <> 'blast' OR ("lines" IS NOT NULL AND "combo" IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO `__new_user_records`(`user_id`, `best`, `games`, `lines`, `combo`) SELECT `user_id`, `best`, `games`, `lines`, `combo` FROM `user_records`;--> statement-breakpoint
DROP TABLE `user_records`;--> statement-breakpoint
ALTER TABLE `__new_user_records` RENAME TO `user_records`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `ranked_bests_ranking` ON `ranked_bests` (`game_id`,`mode`,`day`,"score" desc,`submitted_at`,`run_id`);--> statement-breakpoint
CREATE INDEX `runs_user` ON `runs` (`user_id`,`submitted_at`,`expires_at`);--> statement-breakpoint
CREATE INDEX `runs_ranking` ON `runs` (`game_id`,`mode`,`day`,`rules_version`,"score" desc,`submitted_at`,`id`);--> statement-breakpoint
CREATE INDEX `runs_expiry` ON `runs` (`expires_at`) WHERE "runs"."submitted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `runs_client_run` ON `runs` (`user_id`,`client_run_id`) WHERE "runs"."client_run_id" IS NOT NULL;