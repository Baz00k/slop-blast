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
  sql,
} from "drizzle-orm";
import { union } from "drizzle-orm/sqlite-core";
import { RULES_VERSIONS } from "../../../game/engine";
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

const ranked = inArray(runs.rulesVersion, [...RULES_VERSIONS]);
const excluded = (column: string) => sql.raw(`excluded.${column}`);
type Result = Pick<Run, "score" | "lines" | "moves" | "bestCombo"> & {
  proofHash: string;
  submittedAt: number;
};

/** Ranked runs, their verified results, checkpoints and play receipts. */
export class RunsRepo {
  constructor(private readonly db: Db) {}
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
        seed: runs.seed,
        mode: runs.mode,
        rulesVersion: runs.rulesVersion,
        expiresAt: runs.expiresAt,
      })
      .from(runs)
      .where(and(eq(runs.id, id), ranked))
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
  submitProof(id: string, userId: string, result: Result) {
    this.db
      .update(runs)
      .set(result)
      .where(
        and(eq(runs.id, id), eq(runs.userId, userId), isNull(runs.proofHash)),
      )
      .run();
  }
  /** Records a finished checkpointed game unless it was already finished. */
  complete(id: string, userId: string, result: Result) {
    this.db
      .update(runs)
      .set(result)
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
            mode: runs.mode,
            day: sql<string>`coalesce(${runs.day},'')`.as("day"),
            runId: runs.id,
            score: runs.score,
            lines: runs.lines,
            moves: runs.moves,
            submittedAt: runs.submittedAt,
          })
          .from(runs)
          .where(and(eq(runs.id, runId), ranked, isNotNull(runs.submittedAt))),
      )
      .onConflictDoUpdate({
        target: [rankedBests.userId, rankedBests.mode, rankedBests.day],
        set: {
          runId: excluded("run_id"),
          score: excluded("score"),
          lines: excluded("lines"),
          moves: excluded("moves"),
          submittedAt: excluded("submitted_at"),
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
    this.db
      .insert(userRecords)
      .select(
        this.db
          .select({
            userId: runs.userId,
            best: runs.score,
            games: sql<number>`1`.as("games"),
            lines: runs.lines,
            combo: sql<number>`coalesce(${runs.bestCombo},0)`.as("combo"),
          })
          .from(runs)
          .where(and(eq(runs.id, runId), ranked, isNotNull(runs.submittedAt))),
      )
      .onConflictDoUpdate({
        target: userRecords.userId,
        set: {
          best: sql`max(${userRecords.best},${excluded("best")})`,
          games: sql`${userRecords.games}+1`,
          lines: sql`${userRecords.lines}+${excluded("lines")}`,
          combo: sql`max(${userRecords.combo},${excluded("combo")})`,
        },
      })
      .run();
  }
  records(userId: string): AccountRecords | undefined {
    return this.db
      .select({
        best: userRecords.best,
        games: userRecords.games,
        lines: userRecords.lines,
        combo: userRecords.combo,
      })
      .from(userRecords)
      .where(eq(userRecords.userId, userId))
      .get();
  }

  /** The top 50 ranked bests for a mode and day ('' for Classic). Reads walk
   * the ranking index, never run history. Friends reads first bound the
   * candidates to self and accepted friends, then use the best's primary key. */
  leaderboard(
    mode: "classic" | "daily",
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
    };
    const filter = and(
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
        seed: runs.seed,
        mode: runs.mode,
        submittedAt: runs.submittedAt,
        revision: runCheckpoints.revision,
        state: runCheckpoints.stateJson,
        checkpointExpiry: runCheckpoints.expiresAt,
      })
      .from(runs)
      .innerJoin(runCheckpoints, eq(runCheckpoints.runId, runs.id))
      .where(and(eq(runs.id, runId), eq(runs.userId, userId), ranked))
      .get();
  }
  /** Any user's ranked checkpoint, for checking a save's reference. */
  findCheckpoint(runId: string) {
    return this.db
      .select({
        userId: runs.userId,
        seed: runs.seed,
        mode: runs.mode,
        revision: runCheckpoints.revision,
        state: runCheckpoints.stateJson,
        expiresAt: runCheckpoints.expiresAt,
      })
      .from(runs)
      .innerJoin(runCheckpoints, eq(runCheckpoints.runId, runs.id))
      .where(and(eq(runs.id, runId), ranked))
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
