import { randomUUID } from "node:crypto";
import { DEFAULT_GAME, validSeed, type Game } from "../games/game";
import { emptyRecords } from "../games/records";
import type { AccountRecords, PlayCheckpoint } from "../social-types";
import type { AuthService, Session } from "./auth.server";
import type { RunsRepo } from "./db/repositories/runs";
import type { Store } from "./db/store";
import {
  ApiError,
  canonical,
  fail,
  hash,
  object,
  requestedGame,
  uuid,
} from "./http.server";
import { utcDay } from "./rankings.server";
import { replayCheckpoint } from "./replay.server";

export const CHECKPOINT_IDLE_MS = 90 * 86_400_000;
export const PLAY_RECEIPTS = 20;

type CheckpointRow = NonNullable<ReturnType<RunsRepo["checkpoint"]>>;

/** Blast's clients never saw a game id, so its responses stay without one. */
const named = (gameId: string) => (gameId === DEFAULT_GAME ? {} : { gameId });

function checkpoint(row: CheckpointRow): PlayCheckpoint {
  return {
    ...named(row.gameId),
    runId: row.id,
    // Every checkpointed run was started with a client run id.
    clientRunId: row.clientRunId!,
    mode: row.mode,
    seed: row.seed,
    revision: row.revision,
    state: row.state,
    completed: row.submittedAt !== null,
  };
}
function revision(value: unknown): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 0 ||
    (value as number) >= Number.MAX_SAFE_INTEGER
  )
    fail(400, "Invalid play revision.", "INVALID_BODY");
  return value as number;
}
function progressMoves(game: Game, value: unknown): asserts value is unknown[] {
  const max = game.maxMovesPerBatch;
  if (!Array.isArray(value) || value.length < 1 || value.length > max)
    fail(400, `Progress must contain 1–${max} moves.`, "REPLAY_INVALID");
  for (let offset = 0; offset < value.length; offset++)
    if (!game.validMove(value[offset]))
      fail(400, "Invalid move.", "REPLAY_INVALID");
}
/** Blast's retired Daily, still played by apps that have not updated. Accept
 * delayed offline registration, but never future or invalid dates. */
function dailyDay(seed: number, now: number): string {
  const text = String(seed);
  if (!/^\d{8}$/.test(text)) fail(400, "Invalid Daily seed.", "RUN_INVALID");
  const day = `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
  const midnight = Date.parse(`${day}T00:00:00.000Z`);
  const today = Date.parse(`${utcDay(now)}T00:00:00.000Z`);
  if (
    Number.isFinite(midnight) &&
    utcDay(midnight) === day &&
    midnight === today + 86_400_000 &&
    midnight - now <= 10 * 60_000
  )
    throw new ApiError(
      503,
      "Today's Daily game is not ready yet. Try again shortly.",
      "RUN_NOT_READY",
      {
        "Retry-After": String(Math.max(1, Math.ceil((midnight - now) / 1000))),
      },
    );
  if (
    !Number.isFinite(midnight) ||
    utcDay(midnight) !== day ||
    midnight > today ||
    midnight < today - 7 * 86_400_000
  )
    fail(400, "Daily seed is outside the registration window.", "RUN_INVALID");
  return day;
}

/** Incremental authority: persisted server boards, bounded work, no total move cap. */
export class PlayService {
  constructor(
    readonly store: Store,
    readonly auth: AuthService,
    readonly now = Date.now,
  ) {}
  private current(runId: string, userId: string): CheckpointRow {
    const row = this.store.runs.checkpoint(runId, userId);
    if (!row) return fail(404, "Game checkpoint not found.", "RUN_NOT_FOUND");
    if (row.checkpointExpiry <= this.now())
      fail(410, "This game checkpoint expired.", "RUN_EXPIRED");
    return row;
  }
  /** The stored run decides its game. A request may name it, never change it. */
  private gameOf(row: CheckpointRow, requested: unknown): Game {
    if (requested !== undefined && requested !== row.gameId)
      fail(400, "This run belongs to another game.", "GAME_MISMATCH");
    return this.store.games.get(row.gameId)!;
  }
  start(session: Session, body: unknown): PlayCheckpoint {
    object(body, ["clientRunId", "mode", "seed"], ["rulesVersion", "game"]);
    const clientRunId = uuid(body.clientRunId);
    const game = requestedGame(this.store.games, body.game);
    const { mode, seed } = body;
    if (typeof mode !== "string" || !game.isRanked(mode))
      return fail(400, "This game mode is not ranked.", "RUN_INVALID");
    if (!validSeed(seed)) return fail(400, "Invalid game seed.", "RUN_INVALID");
    // All supported rule sets are verified identically and share leaderboards.
    const rulesVersion = Object.hasOwn(body, "rulesVersion")
      ? (body.rulesVersion as number)
      : game.legacy?.unversionedRules;
    if (!rulesVersion || !game.rules.supported.includes(rulesVersion))
      return fail(400, "Unsupported rules version.", "RUN_INVALID");
    const user = this.auth.requireUser(session);
    // Retry lookup precedes the Daily registration window and creation quotas:
    // a registered Daily can resume months later, still under its issued day.
    const existing = (): PlayCheckpoint | undefined => {
      const prior = this.store.runs.findByClientRunId(user.userId, clientRunId);
      if (prior) {
        if (
          prior.gameId !== game.id ||
          prior.seed !== seed ||
          prior.mode !== mode ||
          prior.rulesVersion !== rulesVersion
        )
          fail(
            409,
            "Game identifier was already used for another game.",
            "MUTATION_REUSED",
          );
        if (!this.store.runs.hasCheckpoint(prior.id))
          fail(410, "This game checkpoint expired.", "RUN_EXPIRED");
        return checkpoint(this.current(prior.id, user.userId));
      }
    };
    const prior = existing();
    if (prior) return prior;
    const day = game.isRetired(mode) ? dailyDay(seed, this.now()) : null;
    const quotas = this.store.quotas;
    quotas.consume(`play:start:${user.userId}`, 60, 3_600_000, this.now());
    quotas.consume("global:play:start", 600, 60_000, this.now());
    return this.store.transaction(() => {
      this.auth.requireUser(session);
      // Another server process may have registered this ID between the first
      // lookup and acquiring SQLite's write lock.
      const concurrent = existing();
      if (concurrent) return concurrent;
      const runs = this.store.runs;
      if (runs.outstandingCount(user.userId, this.now()) >= 100) {
        // Bound abandoned verification state without making New game fail.
        // Cloud boards are independent snapshots and survive this eviction.
        const abandoned = runs.leastRecentOutstanding(user.userId, this.now());
        if (abandoned) runs.evict(abandoned, this.now());
      }
      const runId = randomUUID();
      const state = game.newRun(mode, seed, rulesVersion);
      runs.create({
        id: runId,
        userId: user.userId,
        gameId: game.id,
        clientRunId,
        seed,
        mode,
        day,
        rulesVersion,
        createdAt: this.now(),
        expiresAt: this.now() + CHECKPOINT_IDLE_MS,
      });
      runs.createCheckpoint({
        runId,
        revision: 0,
        stateJson: state,
        updatedAt: this.now(),
        expiresAt: this.now() + CHECKPOINT_IDLE_MS,
      });
      return {
        ...named(game.id),
        runId,
        clientRunId,
        mode,
        seed,
        revision: 0,
        state,
        completed: false,
      };
    });
  }
  get(session: Session, params: URLSearchParams): PlayCheckpoint {
    if (
      [...params.keys()].some((key) => key !== "runId" && key !== "game") ||
      params.getAll("runId").length !== 1 ||
      params.getAll("game").length > 1
    )
      fail(400, "Invalid checkpoint query.", "INVALID_QUERY");
    const id = uuid(params.get("runId"));
    const user = this.auth.requireUser(session);
    const row = this.current(id, user.userId);
    this.gameOf(row, params.get("game") ?? undefined);
    return checkpoint(row);
  }
  private receipt(
    runId: string,
    mutationId: string,
    fingerprint: string,
  ): PlayCheckpoint | undefined {
    const prior = this.store.runs.receipt(runId, mutationId);
    if (!prior) return undefined;
    if (prior.requestHash !== fingerprint)
      fail(
        409,
        "Mutation identifier was already used for different data.",
        "MUTATION_REUSED",
      );
    return prior.result;
  }
  async progress(
    session: Session,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<PlayCheckpoint> {
    object(body, ["runId", "revision", "mutationId", "moves"], ["game"]);
    const id = uuid(body.runId);
    const mutationId = uuid(body.mutationId);
    const expected = revision(body.revision);
    const user = this.auth.requireUser(session);
    const initial = this.current(id, user.userId);
    const game = this.gameOf(initial, body.game);
    progressMoves(game, body.moves);
    const moves = body.moves;
    const fingerprint = hash(canonical({ revision: expected, moves }));
    const prior = this.receipt(id, mutationId, fingerprint);
    if (prior) return prior;
    if (initial.revision !== expected)
      fail(409, "Game checkpoint changed on another device.", "PLAY_CONFLICT");
    if (initial.submittedAt !== null)
      fail(409, "This game is already finished.", "RUN_COMPLETED");
    const state = await replayCheckpoint(
      game,
      initial.state,
      moves,
      signal,
      () => {
        // A refused verifier slot must not spend the retrying player's batch
        // allowance. The actor's quota is still checked before shared capacity.
        const quotas = this.store.quotas;
        quotas.consume(`play:progress:${user.userId}`, 120, 60_000, this.now());
        quotas.consume("global:play:progress", 1200, 60_000, this.now());
      },
    );
    return this.store.transaction(() => {
      // No transaction stays open across await. Revocation, idle expiry and
      // competing acknowledgements must all be checked again before committing.
      this.auth.requireUser(session);
      const current = this.current(id, user.userId);
      const retry = this.receipt(id, mutationId, fingerprint);
      if (retry) return retry;
      if (current.revision !== expected)
        fail(
          409,
          "Game checkpoint changed on another device.",
          "PLAY_CONFLICT",
        );
      if (current.submittedAt !== null)
        fail(409, "This game is already finished.", "RUN_COMPLETED");
      const time = this.now();
      const runs = this.store.runs;
      if (
        !runs.advanceCheckpoint(
          id,
          expected,
          state,
          time,
          time + CHECKPOINT_IDLE_MS,
        )
      )
        fail(
          409,
          "Game checkpoint changed on another device.",
          "PLAY_CONFLICT",
        );
      if (state.over) {
        runs.complete(game.id, id, user.userId, {
          proofHash: fingerprint,
          score: state.score,
          moves: state.moves,
          stats: game.statsOf(state),
          submittedAt: time,
        });
        runs.recordRankedBest(id);
        runs.recordStats(id);
      }
      const result: PlayCheckpoint = {
        ...named(game.id),
        runId: id,
        clientRunId: current.clientRunId!,
        mode: current.mode,
        seed: current.seed,
        revision: expected + 1,
        state,
        completed: state.over,
      };
      runs.addReceipt(
        {
          runId: id,
          id: mutationId,
          revision: result.revision,
          requestHash: fingerprint,
          resultJson: result,
          createdAt: time,
        },
        PLAY_RECEIPTS,
      );
      return result;
    });
  }
  records(session: Session, params = new URLSearchParams()): AccountRecords {
    if (
      [...params.keys()].some((key) => key !== "game") ||
      params.getAll("game").length > 1
    )
      fail(400, "Invalid records query.", "INVALID_QUERY");
    const game = requestedGame(this.store.games, params.get("game"));
    const user = this.auth.requireUser(session);
    return (
      this.store.runs.records(user.userId, game.id) ?? emptyRecords(game.meta)
    );
  }
}
