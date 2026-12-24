import { randomBytes, randomUUID } from "node:crypto";
import type { LeaderboardEntry, RankedRun } from "../social-types";
import { DEFAULT_GAME, defaultMode, type Game } from "../games/game";
import type { AuthService, Session } from "./auth.server";
import type { Store } from "./db/store";
import {
  canonical,
  fail,
  hash,
  object,
  requestedGame,
  uuid,
} from "./http.server";
import { replayRankedRun } from "./replay.server";

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}
export class RankingsService {
  constructor(
    readonly store: Store,
    readonly auth: AuthService,
    readonly now = Date.now,
  ) {}
  /** create() and submit() serve clients from before checkpoints. */
  private get blast(): Game {
    return this.store.games.get(DEFAULT_GAME)!;
  }
  create(session: Session, body: unknown): RankedRun {
    object(body, ["mode"]);
    if (body.mode !== "classic" && body.mode !== "daily")
      fail(400, "Ranked games must be Classic or Daily.", "INVALID_BODY");
    const user = this.auth.requireUser(session);
    this.store.quotas.consume(`runs:${user.userId}`, 10, 3_600_000, this.now());
    this.store.quotas.consume("global:runs", 120, 60_000, this.now());
    return this.store.transaction(() => {
      this.auth.requireUser(session);
      if (this.store.runs.outstandingCount(user.userId, this.now()) >= 20)
        fail(
          409,
          "Finish an existing ranked run before starting another.",
          "RUN_LIMIT",
        );
      const mode = body.mode as "classic" | "daily";
      const day = mode === "daily" ? utcDay(this.now()) : null;
      const result: RankedRun = {
        id: randomUUID(),
        seed: day
          ? Number(day.replaceAll("-", ""))
          : randomBytes(4).readUInt32BE(),
        mode,
        rulesVersion: this.blast.rules.current,
        expiresAt: this.now() + 7 * 86_400_000,
      };
      this.store.runs.create({
        id: result.id,
        userId: user.userId,
        seed: result.seed,
        mode,
        day,
        rulesVersion: result.rulesVersion,
        createdAt: this.now(),
        expiresAt: result.expiresAt,
      });
      return result;
    });
  }
  async submit(session: Session, body: unknown, signal?: AbortSignal) {
    object(body, ["runId", "moves"]);
    const id = uuid(body.runId);
    if (!this.blast.legacy!.validateLog(body.moves))
      fail(400, "Invalid or oversized replay log.", "REPLAY_INVALID");
    const user = this.auth.requireUser(session);
    const run = this.store.runs.findOwned(id, user.userId);
    if (!run) return fail(404, "Ranked run not found.", "RUN_NOT_FOUND");
    if (
      run.gameId !== DEFAULT_GAME ||
      !this.blast.rules.supported.includes(run.rulesVersion) ||
      run.clientRunId !== null
    )
      fail(400, "Unsupported ranked rules version.", "RUN_INVALID");
    const fingerprint = hash(canonical(body.moves));
    if (run.proofHash) {
      if (run.proofHash !== fingerprint)
        fail(
          409,
          "This run already has a different submitted replay.",
          "RUN_SUBMITTED",
        );
      return { ok: true, score: run.score! };
    }
    if (run.expiresAt <= this.now())
      fail(410, "This ranked run expired.", "RUN_EXPIRED");
    this.store.quotas.consume(
      `scores:${user.userId}`,
      10,
      3_600_000,
      this.now(),
    );
    this.store.quotas.consume("global:scores", 60, 60_000, this.now());
    const state = await replayRankedRun(
      run.seed,
      run.rulesVersion,
      body.moves,
      signal,
    );
    return this.store.transaction(() => {
      this.auth.requireUser(session);
      const runs = this.store.runs;
      const current = runs.findOwned(id, user.userId);
      if (!current) return fail(404, "Ranked run not found.", "RUN_NOT_FOUND");
      if (current.proofHash) {
        if (current.proofHash !== fingerprint)
          fail(
            409,
            "This run already has a different submitted replay.",
            "RUN_SUBMITTED",
          );
        return { ok: true, score: current.score! };
      }
      if (current.expiresAt <= this.now())
        fail(410, "This ranked run expired.", "RUN_EXPIRED");
      runs.submitProof(DEFAULT_GAME, id, user.userId, {
        proofHash: fingerprint,
        score: state.score,
        moves: state.moves,
        stats: this.blast.statsOf(state),
        submittedAt: this.now(),
      });
      runs.recordRankedBest(id);
      runs.recordStats(id);
      return { ok: true, score: state.score };
    });
  }
  leaderboard(
    session: Session | undefined,
    params: URLSearchParams,
  ): { entries: LeaderboardEntry[]; day: string | null } {
    const game = requestedGame(this.store.games, params.get("game"));
    const mode = params.get("mode") ?? defaultMode(game.meta);
    const scope = params.get("scope") ?? "global";
    if (
      !game.isRanked(mode) ||
      !["global", "friends"].includes(scope) ||
      [...params.keys()].some(
        (key) => key !== "game" && key !== "mode" && key !== "scope",
      ) ||
      params.getAll("game").length > 1 ||
      params.getAll("mode").length > 1 ||
      params.getAll("scope").length > 1
    )
      fail(400, "Invalid leaderboard query.", "INVALID_QUERY");
    const viewer =
      scope === "friends"
        ? this.auth.requireUser(session)
        : session?.userId
          ? this.auth.requireUser(session)
          : null;
    const day = game.isRetired(mode) ? utcDay(this.now()) : null;
    const entries = this.store.runs.leaderboard(
      game.id,
      mode,
      day ?? "",
      viewer?.userId ?? null,
      scope === "friends",
    );
    return {
      entries: entries.map((entry, index) => ({
        rank: index + 1,
        user: { id: entry.id, username: entry.username },
        score: entry.score,
        // Blast rows predate stats_json and have always shown their lines.
        ...(entry.stats ?? { lines: entry.lines }),
        moves: entry.moves,
        submittedAt: entry.submittedAt,
      })),
      day,
    };
  }
}
