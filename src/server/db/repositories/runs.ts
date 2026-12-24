import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { union } from "drizzle-orm/sqlite-core";
import type { GameId } from "../../../games/contract";
import { DEFAULT_GAME } from "../../../games/game";
import type { ServerGames } from "../../../games/server";
import { addRecords } from "../../../games/records";
import type { AccountRecords } from "../../../social-types";
import type { Db } from "../client";
import {
  blocks,
  friendships,
  playMutations,
  rankedBests,
  runCheckpoints,
  runs,
  userRecords,
  users,
  type Run,
} from "../schema";

const excluded = (column: string) => sql.raw(`excluded.${column}`);
type Stats = Record<string, number>;
type Result = {
  proofHash: string;
  score: number;
  moves: number;
  stats: Stats;
  submittedAt: number;
};

// Blast's stats keep the columns they had before other games existed. Only
// these helpers know: every other game's stats are one JSON value.
const runStats = (gameId: GameId, stats: Stats) =>
  gameId === DEFAULT_GAME
    ? { lines: stats.lines, bestCombo: stats.combo }
    : { statsJson: stats };
const recordStats = (gameId: GameId, stats: Stats) =>
  gameId === DEFAULT_GAME
    ? { lines: stats.lines, combo: stats.combo }
    : { statsJson: stats };
const readStats = (
  json: Stats | null,
  lines: number | null,
  combo: number | null,
) => json ?? { lines: lines ?? 0, combo: combo ?? 0 };

/** Ranked runs, their verified results, checkpoints and play receipts. */
export class RunsRepo {
  /** Runs whose rules their game still verifies. */
  private readonly ranked;
  constructor(
    private readonly db: Db,
    private readonly games: ServerGames,
  ) {
    this.ranked = or(
      ...[...games.values()].map((game) =>
        and(
          eq(runs.gameId, game.id),
          inArray(runs.rulesVersion, [...game.rules.supported]),
        ),
      ),
    );
  }
  findOwned(id: string, userId: string): Run | undefined {
    return this.db
      .select()
      .from(runs)
      .where(and(eq(runs.id, id), eq(runs.userId, userId)))
      .get();
  }
  findByClientRunId(userId: string, clientRunId: string) {
    return this.db
      .select({
        id: runs.id,
        gameId: runs.gameId,
        seed: runs.seed,
        mode: runs.mode,
        rulesVersion: runs.rulesVersion,
      })
      .from(runs)
      .where(and(eq(runs.userId, userId), eq(runs.clientRunId, clientRunId)))
      .get();
  }
  /** A ranked run's owner and identity, for checking a save's proof. */
  findRanked(id: string) {
    return this.db
      .select({
        userId: runs.userId,
        gameId: runs.gameId,
        seed: runs.seed,
        mode: runs.mode,
        rulesVersion: runs.rulesVersion,
        expiresAt: runs.expiresAt,
      })
      .from(runs)
      .where(and(eq(runs.id, id), this.ranked))
      .get();
  }
  /** Whether the user's run still accepts ranked eligibility. */
  isLive(id: string, userId: string, now: number): boolean {
    return !!this.db
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(eq(runs.id, id), eq(runs.userId, userId), gt(runs.expiresAt, now)),
      )
      .get();
  }
  outstandingCount(userId: string, now: number): number {
    return this.db
      .select({ n: count() })
      .from(runs)
      .where(
        and(
          eq(runs.userId, userId),
          isNull(runs.submittedAt),
          gt(runs.expiresAt, now),
        ),
      )
      .get()!.n;
  }
  create(run: typeof runs.$inferInsert) {
    this.db.insert(runs).values(run).run();
  }
  /** Records a verified replay unless the run already has a proof. */
  submitProof(gameId: GameId, id: string, userId: string, result: Result) {
    const { stats, ...columns } = result;
    this.db
      .update(runs)
      .set({ ...columns, ...runStats(gameId, stats) })
      .where(
        and(eq(runs.id, id), eq(runs.userId, userId), isNull(runs.proofHash)),
      )
      .run();
  }
  /** Records a finished checkpointed game unless it was already finished. */
  complete(gameId: GameId, id: string, userId: string, result: Result) {
    const { stats, ...columns } = result;
    this.db
      .update(runs)
      .set({ ...columns, ...runStats(gameId, stats) })
      .where(
        and(eq(runs.id, id), eq(runs.userId, userId), isNull(runs.submittedAt)),
      )
      .run();
  }
  /** Caller owns the scoring transaction. Equal scores keep the earliest
   * submission, with run id as the final deterministic tie breaker. */
  recordRankedBest(runId: string) {
    this.db
      .insert(rankedBests)
      .select(
        this.db
          .select({
            userId: runs.userId,
            gameId: runs.gameId,
            mode: runs.mode,
            day: sql<string>`coalesce(${runs.day},'')`.as("day"),
            runId: runs.id,
            score: runs.score,
            lines: runs.lines,
            moves: runs.moves,
            submittedAt: runs.submittedAt,
            statsJson: runs.statsJson,
          })
          .from(runs)
          .where(
            and(eq(runs.id, runId), this.ranked, isNotNull(runs.submittedAt)),
          ),
      )
      .onConflictDoUpdate({
        target: [
          rankedBests.userId,
          rankedBests.gameId,
          rankedBests.mode,
          rankedBests.day,
        ],
        set: {
          runId: excluded("run_id"),
          score: excluded("score"),
          lines: excluded("lines"),
          moves: excluded("moves"),
          submittedAt: excluded("submitted_at"),
          statsJson: excluded("stats_json"),
        },
        setWhere: sql`${excluded("score")}>${rankedBests.score} OR
          (${excluded("score")}=${rankedBests.score} AND
            (${excluded("submitted_at")}<${rankedBests.submittedAt} OR
              (${excluded("submitted_at")}=${rankedBests.submittedAt} AND ${excluded("run_id")}<${rankedBests.runId})))`,
      })
      .run();
  }
  /** Apply only on a run's first verified completion, in its scoring
   * transaction. Local scores never enter account records. */
  recordStats(runId: string) {
    const run = this.db
      .select()
      .from(runs)
      .where(and(eq(runs.id, runId), this.ranked, isNotNull(runs.submittedAt)))
      .get();
    const game = run && this.games.get(run.gameId);
    if (!game) return;
    const { best, games, ...totals } = addRecords(
      game.meta,
      this.records(run.userId, run.gameId),
      {
        score: run.score ?? 0,
        games: 1,
        stats: readStats(run.statsJson, run.lines, run.bestCombo),
      },
    );
    const row = {
      best: best!,
      games: games!,
      ...recordStats(run.gameId, totals),
    };
    this.db
      .insert(userRecords)
      .values({ userId: run.userId, gameId: run.gameId, ...row })
      .onConflictDoUpdate({
        target: [userRecords.userId, userRecords.gameId],
        set: row,
      })
      .run();
  }
  records(userId: string, gameId: GameId): AccountRecords | undefined {
    const row = this.db
      .select()
      .from(userRecords)
      .where(
        and(eq(userRecords.userId, userId), eq(userRecords.gameId, gameId)),
      )
      .get();
    if (!row) return undefined;
    const { best, games, lines, combo, statsJson } = row;
    return {
      best,
      games,
      ...readStats(statsJson, lines, combo),
    };
  }

  /** The top 50 ranked bests for a game, mode and day ('' outside Blast's
   * retired Daily). Reads walk the ranking index, never run history. Friends
   * reads first bound the candidates to self and accepted friends, then use
   * the best's primary key. */
  leaderboard(
    gameId: GameId,
    mode: string,
    day: string,
    viewerId: string | null,
    friendsOnly: boolean,
  ) {
    const fields = {
      id: users.id,
      username: users.username,
      score: rankedBests.score,
      lines: rankedBests.lines,
      moves: rankedBests.moves,
      submittedAt: rankedBests.submittedAt,
      stats: rankedBests.statsJson,
    };
    const filter = and(
      eq(rankedBests.gameId, gameId),
      eq(rankedBests.mode, mode),
      eq(rankedBests.day, day),
      viewerId ? this.visibleTo(viewerId) : undefined,
    );
    const order = [
      desc(rankedBests.score),
      asc(rankedBests.submittedAt),
      asc(rankedBests.runId),
    ];
    if (!friendsOnly || !viewerId)
      return this.db
        .select(fields)
        .from(rankedBests)
        .innerJoin(users, eq(users.id, rankedBests.userId))
        .where(filter)
        .orderBy(...order)
        .limit(50)
        .all();
    const candidates = this.db.$with("candidates").as(
      union(
        this.db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, viewerId)),
        this.db
          .select({ id: friendships.userB })
          .from(friendships)
          .where(
            and(
              eq(friendships.userA, viewerId),
              eq(friendships.status, "accepted"),
            ),
          ),
        this.db
          .select({ id: friendships.userA })
          .from(friendships)
          .where(
            and(
              eq(friendships.userB, viewerId),
              eq(friendships.status, "accepted"),
            ),
          ),
      ),
    );
    // CROSS JOIN keeps the bounded candidate set as SQLite's outer loop.
    return this.db
      .with(candidates)
      .select(fields)
      .from(candidates)
      .crossJoin(rankedBests)
      .innerJoin(users, eq(users.id, rankedBests.userId))
      .where(and(eq(rankedBests.userId, candidates.id), filter))
      .orderBy(...order)
      .limit(50)
      .all();
  }
  /** Hides users blocked by, or blocking, the viewer. */
  private visibleTo(viewerId: string) {
    return and(
      notExists(
        this.db
          .select({ id: blocks.id })
          .from(blocks)
          .where(
            and(
              eq(blocks.ownerId, viewerId),
              eq(blocks.targetId, rankedBests.userId),
            ),
          ),
      ),
      notExists(
        this.db
          .select({ id: blocks.id })
          .from(blocks)
          .where(
            and(
              eq(blocks.targetId, viewerId),
              eq(blocks.ownerId, rankedBests.userId),
            ),
          ),
      ),
    );
  }

  /** The user's ranked run joined to its current checkpoint. */
  checkpoint(runId: string, userId: string) {
    return this.db
      .select({
        id: runs.id,
        clientRunId: runs.clientRunId,
        gameId: runs.gameId,
        seed: runs.seed,
        mode: runs.mode,
        submittedAt: runs.submittedAt,
        revision: runCheckpoints.revision,
        state: runCheckpoints.stateJson,
        checkpointExpiry: runCheckpoints.expiresAt,
      })
      .from(runs)
      .innerJoin(runCheckpoints, eq(runCheckpoints.runId, runs.id))
      .where(and(eq(runs.id, runId), eq(runs.userId, userId), this.ranked))
      .get();
  }
  /** Any user's ranked checkpoint, for checking a save's reference. */
  findCheckpoint(runId: string) {
    return this.db
      .select({
        userId: runs.userId,
        gameId: runs.gameId,
        seed: runs.seed,
        mode: runs.mode,
        revision: runCheckpoints.revision,
        state: runCheckpoints.stateJson,
        expiresAt: runCheckpoints.expiresAt,
      })
      .from(runs)
      .innerJoin(runCheckpoints, eq(runCheckpoints.runId, runs.id))
      .where(and(eq(runs.id, runId), this.ranked))
      .get();
  }
  hasCheckpoint(runId: string): boolean {
    return !!this.db
      .select({ runId: runCheckpoints.runId })
      .from(runCheckpoints)
      .where(eq(runCheckpoints.runId, runId))
      .get();
  }
  isCheckpointLive(runId: string, userId: string, now: number): boolean {
    return !!this.db
      .select({ id: runs.id })
      .from(runs)
      .innerJoin(runCheckpoints, eq(runCheckpoints.runId, runs.id))
      .where(
        and(
          eq(runs.id, runId),
          eq(runs.userId, userId),
          gt(runCheckpoints.expiresAt, now),
        ),
      )
      .get();
  }
  /** The user's least recently played unfinished run. */
  leastRecentOutstanding(userId: string, now: number): string | undefined {
    return this.db
      .select({ id: runs.id })
      .from(runs)
      .leftJoin(runCheckpoints, eq(runCheckpoints.runId, runs.id))
      .where(
        and(
          eq(runs.userId, userId),
          isNull(runs.submittedAt),
          gt(runs.expiresAt, now),
        ),
      )
      .orderBy(
        sql`coalesce(${runCheckpoints.updatedAt},${runs.createdAt})`,
        asc(runs.id),
      )
      .limit(1)
      .get()?.id;
  }
  /** Expires a run now and drops its checkpoint and receipts. */
  evict(runId: string, now: number) {
    this.db
      .update(runs)
      .set({ expiresAt: now })
      .where(eq(runs.id, runId))
      .run();
    this.db.delete(runCheckpoints).where(eq(runCheckpoints.runId, runId)).run();
  }
  createCheckpoint(checkpoint: typeof runCheckpoints.$inferInsert) {
    this.db.insert(runCheckpoints).values(checkpoint).run();
  }
  /** Compare-and-set on revision; returns whether this call advanced it.
   * Activity extends both the checkpoint and its run. */
  advanceCheckpoint(
    runId: string,
    expected: number,
    state: typeof runCheckpoints.$inferSelect.stateJson,
    now: number,
    expiresAt: number,
  ): boolean {
    const changed = this.db
      .update(runCheckpoints)
      .set({
        revision: sql`${runCheckpoints.revision}+1`,
        stateJson: state,
        updatedAt: now,
        expiresAt,
      })
      .where(
        and(
          eq(runCheckpoints.runId, runId),
          eq(runCheckpoints.revision, expected),
        ),
      )
      .run().changes;
    if (changed !== 1) return false;
    this.db.update(runs).set({ expiresAt }).where(eq(runs.id, runId)).run();
    return true;
  }

  receipt(runId: string, mutationId: string) {
    return this.db
      .select({
        requestHash: playMutations.requestHash,
        result: playMutations.resultJson,
      })
      .from(playMutations)
      .where(
        and(eq(playMutations.runId, runId), eq(playMutations.id, mutationId)),
      )
      .get();
  }
  /** Stores an acknowledgement, retaining only the latest `keep` per run. */
  addReceipt(receipt: typeof playMutations.$inferInsert, keep: number) {
    this.db.insert(playMutations).values(receipt).run();
    this.db
      .delete(playMutations)
      .where(
        and(
          eq(playMutations.runId, receipt.runId),
          lte(playMutations.revision, receipt.revision - keep),
        ),
      )
      .run();
  }
}
