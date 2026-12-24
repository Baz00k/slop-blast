import { and, desc, eq, notInArray, sql } from "drizzle-orm";
import type { GameId } from "../../../games/contract";
import { DEFAULT_GAME } from "../../../games/game";
import type { SaveSnapshot } from "../../../social-types";
import type { Db } from "../client";
import { saveMutations, saveSlots, saves, type SaveReceipt } from "../schema";

/** Per-game, per-mode cloud save slots, the legacy active game and save receipts. */
export class SavesRepo {
  constructor(private readonly db: Db) {}
  slot(userId: string, gameId: GameId, mode: string) {
    return this.db
      .select({
        revision: saveSlots.revision,
        snapshot: saveSlots.snapshotJson,
        updatedAt: saveSlots.updatedAt,
      })
      .from(saveSlots)
      .where(
        and(
          eq(saveSlots.userId, userId),
          eq(saveSlots.gameId, gameId),
          eq(saveSlots.mode, mode),
        ),
      )
      .get();
  }
  /** The last-written slot, served to mode-less legacy reads. */
  active(userId: string) {
    return this.db
      .select({
        revision: saves.revision,
        snapshot: saves.snapshotJson,
        updatedAt: saves.updatedAt,
      })
      .from(saves)
      .where(eq(saves.userId, userId))
      .get();
  }
  /** Writes a slot. Blast's also becomes the active game that its clients from
   * before save slots read. */
  write(
    userId: string,
    gameId: GameId,
    snapshot: SaveSnapshot,
    revision: number,
    updatedAt: number,
  ) {
    const set = {
      revision: sql.raw("excluded.revision"),
      snapshotJson: sql.raw("excluded.snapshot_json"),
      updatedAt: sql.raw("excluded.updated_at"),
    };
    this.db
      .insert(saveSlots)
      .values({
        userId,
        gameId,
        mode: snapshot.mode,
        revision,
        snapshotJson: snapshot,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: [saveSlots.userId, saveSlots.gameId, saveSlots.mode],
        set,
      })
      .run();
    if (gameId !== DEFAULT_GAME) return;
    this.db
      .insert(saves)
      .values({ userId, revision, snapshotJson: snapshot, updatedAt })
      .onConflictDoUpdate({ target: saves.userId, set })
      .run();
  }

  receipt(userId: string, mutationId: string) {
    return this.db
      .select({
        requestHash: saveMutations.requestHash,
        result: saveMutations.resultJson,
      })
      .from(saveMutations)
      .where(
        and(eq(saveMutations.userId, userId), eq(saveMutations.id, mutationId)),
      )
      .get();
  }
  /** Stores an acknowledgement, retaining only the user's latest `keep`. */
  addReceipt(
    userId: string,
    id: string,
    requestHash: string,
    result: SaveReceipt,
    createdAt: number,
    keep: number,
  ) {
    this.db
      .insert(saveMutations)
      .values({ userId, id, requestHash, resultJson: result, createdAt })
      .run();
    this.db
      .delete(saveMutations)
      .where(
        and(
          eq(saveMutations.userId, userId),
          notInArray(
            saveMutations.id,
            this.db
              .select({ id: saveMutations.id })
              .from(saveMutations)
              .where(eq(saveMutations.userId, userId))
              .orderBy(desc(saveMutations.createdAt), sql`rowid desc`)
              .limit(keep),
          ),
        ),
      )
      .run();
  }
}
