import { randomUUID } from "node:crypto";
import {
  BOARD_SIZE,
  RULES_VERSIONS,
  newGame,
  type GameState,
  type RulesVersion,
} from "../game/engine";
import { MAX_PROGRESS_MOVES } from "../game/progress";
import type {
  AccountRecords,
  PlayCheckpoint,
  ReplayMove,
} from "../social-types";
import type { AuthService, Session } from "./auth.server";
import { RANKED_RULES, type SocialDatabase } from "./db.server";
import { ApiError, canonical, fail, hash, object, uuid } from "./http.server";
import { UPDATE_RANKED_BEST, utcDay } from "./rankings.server";
import { UPDATE_RECORDS } from "./records.server";
import { replayCheckpoint } from "./replay.server";

export const CHECKPOINT_IDLE_MS = 90 * 86_400_000;
export const PLAY_RECEIPTS = 20;

type CheckpointRow = {
  id: string;
  client_run_id: string;
  seed: number;
  mode: "classic" | "daily";
  revision: number;
  state_json: string;
  checkpoint_expiry: number;
  submitted_at: number | null;
};
const CHECKPOINT_QUERY = `SELECT r.id,r.client_run_id,r.seed,r.mode,r.submitted_at,
  c.revision,c.state_json,c.expires_at AS checkpoint_expiry
  FROM runs r JOIN run_checkpoints c ON c.run_id=r.id
  WHERE r.id=? AND r.user_id=? AND r.${RANKED_RULES}`;

function checkpoint(row: CheckpointRow): PlayCheckpoint {
  return {
    runId: row.id,
    clientRunId: row.client_run_id,
    mode: row.mode,
    seed: row.seed,
    revision: row.revision,
    state: JSON.parse(row.state_json) as GameState,
    completed: row.submitted_at !== null,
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
function progressMoves(value: unknown): asserts value is ReplayMove[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > MAX_PROGRESS_MOVES
  )
    fail(
      400,
      `Progress must contain 1–${MAX_PROGRESS_MOVES} placements.`,
      "REPLAY_INVALID",
    );
  for (let offset = 0; offset < value.length; offset++) {
    const move: unknown = value[offset];
    object(move, ["index", "row", "col"]);
    for (const [key, max] of [
      ["index", 2],
      ["row", BOARD_SIZE - 1],
      ["col", BOARD_SIZE - 1],
    ] as const)
      if (
        !Number.isInteger(move[key]) ||
        (move[key] as number) < 0 ||
        (move[key] as number) > max
      )
        fail(400, "Invalid placement coordinates.", "REPLAY_INVALID");
  }
}
/** Accept delayed offline Daily registration, but never future or invalid dates. */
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
    readonly db: SocialDatabase,
    readonly auth: AuthService,
    readonly now = Date.now,
  ) {}
  private current(runId: string, userId: string): CheckpointRow {
    const row = this.db.get<CheckpointRow>(CHECKPOINT_QUERY, runId, userId);
    if (!row) fail(404, "Game checkpoint not found.", "RUN_NOT_FOUND");
    if (row.checkpoint_expiry <= this.now())
      fail(410, "This game checkpoint expired.", "RUN_EXPIRED");
    return row;
  }
  start(session: Session, body: unknown): PlayCheckpoint {
    object(body, ["clientRunId", "mode", "seed"], ["rulesVersion"]);
    const clientRunId = uuid(body.clientRunId);
    if (body.mode !== "classic" && body.mode !== "daily")
      fail(400, "Only Classic and Daily games can be ranked.", "RUN_INVALID");
    if (
      !Number.isInteger(body.seed) ||
      (body.seed as number) < 0 ||
      (body.seed as number) > 0xffffffff
    )
      fail(400, "Invalid game seed.", "RUN_INVALID");
    // Clients before rules 4 send no version and keep dealing rules 3 trays;
    // both rule sets are verified identically and share leaderboards.
    const rulesVersion = (
      Object.hasOwn(body, "rulesVersion") ? body.rulesVersion : 3
    ) as RulesVersion;
    if (!RULES_VERSIONS.includes(rulesVersion))
      fail(400, "Unsupported rules version.", "RUN_INVALID");
    const seed = body.seed as number;
    const mode = body.mode;
    const user = this.auth.requireUser(session);
    // Retry lookup precedes the Daily registration window and creation quotas:
    // a registered Daily can resume months later, still under its issued day.
    const existing = (): PlayCheckpoint | undefined => {
      const prior = this.db.get<{
        id: string;
        seed: number;
        mode: string;
        rules_version: number;
      }>(
        "SELECT id,seed,mode,rules_version FROM runs WHERE user_id=? AND client_run_id=?",
        user.user_id,
        clientRunId,
      );
      if (prior) {
        if (
          prior.seed !== seed ||
          prior.mode !== mode ||
          prior.rules_version !== rulesVersion
        )
          fail(
            409,
            "Game identifier was already used for another game.",
            "MUTATION_REUSED",
          );
        if (
          !this.db.get(
            "SELECT run_id FROM run_checkpoints WHERE run_id=?",
            prior.id,
          )
        )
          fail(410, "This game checkpoint expired.", "RUN_EXPIRED");
        return checkpoint(this.current(prior.id, user.user_id));
      }
    };
    const prior = existing();
    if (prior) return prior;
    const day = mode === "daily" ? dailyDay(seed, this.now()) : null;
    this.db.quota(`play:start:${user.user_id}`, 60, 3_600_000, this.now());
    this.db.quota("global:play:start", 600, 60_000, this.now());
    return this.db.transaction(() => {
      this.auth.requireUser(session);
      // Another server process may have registered this ID between the first
      // lookup and acquiring SQLite's write lock.
      const concurrent = existing();
      if (concurrent) return concurrent;
      const outstanding = this.db.get<{ n: number }>(
        "SELECT count(*) AS n FROM runs WHERE user_id=? AND submitted_at IS NULL AND expires_at>?",
        user.user_id,
        this.now(),
      )!.n;
      if (outstanding >= 100) {
        // Bound abandoned verification state without making New game fail.
        // Cloud boards are independent snapshots and survive this eviction.
        const abandoned = this.db.get<{ id: string }>(
          `SELECT r.id FROM runs r LEFT JOIN run_checkpoints c ON c.run_id=r.id
           WHERE r.user_id=? AND r.submitted_at IS NULL AND r.expires_at>?
           ORDER BY coalesce(c.updated_at,r.created_at),r.id LIMIT 1`,
          user.user_id,
          this.now(),
        );
        if (abandoned) {
          this.db.run(
            "UPDATE runs SET expires_at=? WHERE id=?",
            this.now(),
            abandoned.id,
          );
          this.db.run(
            "DELETE FROM run_checkpoints WHERE run_id=?",
            abandoned.id,
          );
        }
      }
      const runId = randomUUID();
      const state = newGame(seed, rulesVersion);
      this.db.run(
        "INSERT INTO runs(id,user_id,client_run_id,seed,mode,day,rules_version,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)",
        runId,
        user.user_id,
        clientRunId,
        seed,
        mode,
        day,
        rulesVersion,
        this.now(),
        this.now() + CHECKPOINT_IDLE_MS,
      );
      this.db.run(
        "INSERT INTO run_checkpoints(run_id,revision,state_json,updated_at,expires_at) VALUES(?,0,?,?,?)",
        runId,
        JSON.stringify(state),
        this.now(),
        this.now() + CHECKPOINT_IDLE_MS,
      );
      return {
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
      [...params.keys()].some((key) => key !== "runId") ||
      params.getAll("runId").length !== 1
    )
      fail(400, "Invalid checkpoint query.", "INVALID_QUERY");
    const id = uuid(params.get("runId"));
    const user = this.auth.requireUser(session);
    return checkpoint(this.current(id, user.user_id));
  }
  private receipt(
    runId: string,
    mutationId: string,
    fingerprint: string,
  ): PlayCheckpoint | undefined {
    const prior = this.db.get<{ request_hash: string; result_json: string }>(
      "SELECT request_hash,result_json FROM play_mutations WHERE run_id=? AND id=?",
      runId,
      mutationId,
    );
    if (!prior) return undefined;
    if (prior.request_hash !== fingerprint)
      fail(
        409,
        "Mutation identifier was already used for different data.",
        "MUTATION_REUSED",
      );
    return JSON.parse(prior.result_json) as PlayCheckpoint;
  }
  async progress(
    session: Session,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<PlayCheckpoint> {
    object(body, ["runId", "revision", "mutationId", "moves"]);
    const id = uuid(body.runId);
    const mutationId = uuid(body.mutationId);
    const expected = revision(body.revision);
    progressMoves(body.moves);
    const moves = body.moves;
    const fingerprint = hash(canonical({ revision: expected, moves }));
    const user = this.auth.requireUser(session);
    const initial = this.current(id, user.user_id);
    const prior = this.receipt(id, mutationId, fingerprint);
    if (prior) return prior;
    if (initial.revision !== expected)
      fail(409, "Game checkpoint changed on another device.", "PLAY_CONFLICT");
    if (initial.submitted_at !== null)
      fail(409, "This game is already finished.", "RUN_COMPLETED");
    const state = await replayCheckpoint(
      JSON.parse(initial.state_json) as GameState,
      moves,
      signal,
      () => {
        // A refused verifier slot must not spend the retrying player's batch
        // allowance. The actor's quota is still checked before shared capacity.
        this.db.quota(`play:progress:${user.user_id}`, 120, 60_000, this.now());
        this.db.quota("global:play:progress", 1200, 60_000, this.now());
      },
    );
    return this.db.transaction(() => {
      // No transaction stays open across await. Revocation, idle expiry and
      // competing acknowledgements must all be checked again before committing.
      this.auth.requireUser(session);
      const current = this.current(id, user.user_id);
      const retry = this.receipt(id, mutationId, fingerprint);
      if (retry) return retry;
      if (current.revision !== expected)
        fail(
          409,
          "Game checkpoint changed on another device.",
          "PLAY_CONFLICT",
        );
      if (current.submitted_at !== null)
        fail(409, "This game is already finished.", "RUN_COMPLETED");
      const time = this.now();
      const changed = this.db.run(
        "UPDATE run_checkpoints SET revision=revision+1,state_json=?,updated_at=?,expires_at=? WHERE run_id=? AND revision=?",
        JSON.stringify(state),
        time,
        time + CHECKPOINT_IDLE_MS,
        id,
        expected,
      );
      if (changed.changes !== 1)
        fail(
          409,
          "Game checkpoint changed on another device.",
          "PLAY_CONFLICT",
        );
      this.db.run(
        "UPDATE runs SET expires_at=? WHERE id=?",
        time + CHECKPOINT_IDLE_MS,
        id,
      );
      if (state.over) {
        this.db.run(
          "UPDATE runs SET proof_hash=?,score=?,lines=?,moves=?,best_combo=?,submitted_at=? WHERE id=? AND user_id=? AND submitted_at IS NULL",
          fingerprint,
          state.score,
          state.lines,
          state.moves,
          state.bestCombo,
          time,
          id,
          user.user_id,
        );
        this.db.run(UPDATE_RANKED_BEST, id);
        this.db.run(UPDATE_RECORDS, id);
      }
      const result: PlayCheckpoint = {
        runId: id,
        clientRunId: current.client_run_id,
        mode: current.mode,
        seed: current.seed,
        revision: expected + 1,
        state,
        completed: state.over,
      };
      this.db.run(
        "INSERT INTO play_mutations(run_id,id,revision,request_hash,result_json,created_at) VALUES(?,?,?,?,?,?)",
        id,
        mutationId,
        result.revision,
        fingerprint,
        JSON.stringify(result),
        time,
      );
      this.db.run(
        "DELETE FROM play_mutations WHERE run_id=? AND revision <= ?",
        id,
        result.revision - PLAY_RECEIPTS,
      );
      return result;
    });
  }
  records(session: Session, params = new URLSearchParams()): AccountRecords {
    if ([...params.keys()].length)
      fail(400, "Invalid records query.", "INVALID_QUERY");
    const user = this.auth.requireUser(session);
    return (
      this.db.get<AccountRecords>(
        "SELECT best,games,lines,combo FROM user_records WHERE user_id=?",
        user.user_id,
      ) ?? { best: 0, games: 0, lines: 0, combo: 0 }
    );
  }
}
