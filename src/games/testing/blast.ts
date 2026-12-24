import { backups } from "../../backup";
import type * as wire from "../../social-types";
import * as journal from "../../social/journal";
import { gameStore, type LocalArchive } from "../../social/proof";
import { core } from "../blast/core";
import type { GameState } from "../blast/engine";
import { meta } from "../blast/meta";
import type { ReplayMove } from "../blast/replay";
import { defineGame } from "../game";

/** Blast with its own state type, for tests that look inside boards, and its
 * parts of the platform under the names those tests use. The extra mode covers
 * what Blast itself has none of: ranked games with a save per seed. */
export const blast = defineGame<GameState, ReplayMove, GameState>(
  {
    ...meta,
    modes: { ...meta.modes, seeded: "Seeded" },
    rankedModes: [...meta.rankedModes, "seeded"],
    seededModes: [...meta.seededModes!, "seeded"],
  },
  core,
);
export const store = gameStore(blast);
export const {
  loadGame,
  loadStats,
  loadProof,
  validProof,
  validateSnapshot,
  archiveLocal,
  recentArchives,
} = store;
export const { parseBackup, exportBackup, restoreBackup, ...exporter } =
  backups([store as never]);
export const archiveBackup = (archive: LocalArchive<GameState>) =>
  exporter.archiveBackup(store, archive);
export const MoveJournal = journal.journals(store);
export type MoveJournal = journal.MoveJournal<GameState>;
export const applyMoves = (state: GameState, moves: unknown[]) =>
  journal.applyMoves(blast, state, moves);

// The exports below replace the untyped ones of the same name.
export type * from "../../social-types";
export type { ReplayMove };
export type SaveSnapshot = wire.SaveSnapshot<GameState>;
export type PlayCheckpoint = wire.PlayCheckpoint<GameState>;
export type CloudSave = wire.CloudSave<GameState>;
