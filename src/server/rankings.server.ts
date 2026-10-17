import { randomBytes, randomUUID } from "node:crypto";
import type { LeaderboardEntry, RankedRun } from "../social-types";
import {
  RULES_VERSION,
  RULES_VERSIONS,
  type RulesVersion,
} from "../game/engine";
import { validateReplayMoves } from "../game/replay";
import type { AuthService, Session } from "./auth.server";
import { RANKED_RULES, type SocialDatabase } from "./db.server";
import { canonical, fail, hash, object, uuid } from "./http.server";
import { UPDATE_RECORDS } from "./records.server";
import { replayRankedRun } from "./replay.server";

type Run = {
  id: string;
  client_run_id: string | null;
  user_id: string;
  seed: number;
  mode: "classic" | "daily";
  day: string | null;
  rules_version: RulesVersion;
  expires_at: number;
  proof_hash: string | null;
  score: number | null;
  submitted_at: number | null;
};

/** Caller must own the score submission transaction. Equal scores retain the
 * earliest submission, with run id as the final deterministic tie breaker. */
export const UPDATE_RANKED_BEST = `
  INSERT INTO ranked_bests(user_id,mode,day,run_id,score,lines,moves,submitted_at)
  SELECT user_id,mode,coalesce(day,''),id,score,lines,moves,submitted_at
  FROM runs WHERE id=? AND ${RANKED_RULES} AND submitted_at IS NOT NULL
  ON CONFLICT(user_id,mode,day) DO UPDATE SET
    run_id=excluded.run_id,score=excluded.score,lines=excluded.lines,
    moves=excluded.moves,submitted_at=excluded.submitted_at
  WHERE excluded.score>ranked_bests.score OR
    (excluded.score=ranked_bests.score AND
      (excluded.submitted_at<ranked_bests.submitted_at OR
        (excluded.submitted_at=ranked_bests.submitted_at AND excluded.run_id<ranked_bests.run_id)))`;

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}
export class RankingsService {
  constructor(
    readonly db: SocialDatabase,
    readonly auth: AuthService,
    readonly now = Date.now,
  ) {}
  create(session: Session, body: unknown): RankedRun {
    object(body, ["mode"]);
    if (body.mode !== "classic" && body.mode !== "daily")
      fail(400, "Ranked games must be Classic or Daily.", "INVALID_BODY");
    const user = this.auth.requireUser(session);
    this.db.quota(`runs:${user.user_id}`, 10, 3_600_000, this.now());
    this.db.quota("global:runs", 120, 60_000, this.now());
    return this.db.transaction(() => {
      this.auth.requireUser(session);
      const outstanding = this.db.get<{ n: number }>(
        "SELECT count(*) AS n FROM runs WHERE user_id=? AND submitted_at IS NULL AND expires_at>?",
        user.user_id,
        this.now(),
      )!.n;
      if (outstanding >= 20)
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
        rulesVersion: RULES_VERSION,
        expiresAt: this.now() + 7 * 86_400_000,
      };
      this.db.run(
        "INSERT INTO runs(id,user_id,seed,mode,day,rules_version,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)",
        result.id,
        user.user_id,
        result.seed,
        mode,
        day,
        result.rulesVersion,
        this.now(),
        result.expiresAt,
      );
      return result;
    });
  }
  async submit(session: Session, body: unknown, signal?: AbortSignal) {
    object(body, ["runId", "moves"]);
    const id = uuid(body.runId);
    if (!validateReplayMoves(body.moves))
      fail(400, "Invalid or oversized replay log.", "REPLAY_INVALID");
    const user = this.auth.requireUser(session);
    const run = this.db.get<Run>(
      "SELECT * FROM runs WHERE id=? AND user_id=?",
      id,
      user.user_id,
    );
    if (!run) return fail(404, "Ranked run not found.", "RUN_NOT_FOUND");
    if (
      !RULES_VERSIONS.includes(run.rules_version) ||
      run.client_run_id !== null
    )
      fail(400, "Unsupported ranked rules version.", "RUN_INVALID");
    const fingerprint = hash(canonical(body.moves));
    if (run.proof_hash) {
      if (run.proof_hash !== fingerprint)
        fail(
          409,
          "This run already has a different submitted replay.",
          "RUN_SUBMITTED",
        );
      return { ok: true, score: run.score! };
    }
    if (run.expires_at <= this.now())
      fail(410, "This ranked run expired.", "RUN_EXPIRED");
    this.db.quota(`scores:${user.user_id}`, 10, 3_600_000, this.now());
    this.db.quota("global:scores", 60, 60_000, this.now());
    const state = await replayRankedRun(
      run.seed,
      run.rules_version,
      body.moves,
      signal,
    );
    return this.db.transaction(() => {
      this.auth.requireUser(session);
      const current = this.db.get<Run>(
        "SELECT * FROM runs WHERE id=? AND user_id=?",
        id,
        user.user_id,
      );
      if (!current) return fail(404, "Ranked run not found.", "RUN_NOT_FOUND");
      if (current.proof_hash) {
        if (current.proof_hash !== fingerprint)
          fail(
            409,
            "This run already has a different submitted replay.",
            "RUN_SUBMITTED",
          );
        return { ok: true, score: current.score! };
      }
      if (current.expires_at <= this.now())
        fail(410, "This ranked run expired.", "RUN_EXPIRED");
      this.db.run(
        "UPDATE runs SET proof_hash=?,score=?,lines=?,moves=?,best_combo=?,submitted_at=? WHERE id=? AND user_id=? AND proof_hash IS NULL",
        fingerprint,
        state.score,
        state.lines,
        state.moves,
        state.bestCombo,
        this.now(),
        id,
        user.user_id,
      );
      this.db.run(UPDATE_RANKED_BEST, id);
      this.db.run(UPDATE_RECORDS, id);
      return { ok: true, score: state.score };
    });
  }
  leaderboard(
    session: Session | undefined,
    params: URLSearchParams,
  ): { entries: LeaderboardEntry[]; day: string | null } {
    const mode = params.get("mode") ?? "classic";
    const scope = params.get("scope") ?? "global";
    if (
      !["classic", "daily"].includes(mode) ||
      !["global", "friends"].includes(scope) ||
      [...params.keys()].some((key) => key !== "mode" && key !== "scope") ||
      params.getAll("mode").length > 1 ||
      params.getAll("scope").length > 1
    )
      fail(400, "Invalid leaderboard query.", "INVALID_QUERY");
    const viewer =
      scope === "friends"
        ? this.auth.requireUser(session)
        : session?.user_id
          ? this.auth.requireUser(session)
          : null;
    const day = mode === "daily" ? utcDay(this.now()) : null;
    // Global reads walk the ranking index, never replay history. Friends reads
    // first bound the candidate set to self + accepted friends, then use the
    // best table's primary key, independent of unrelated accounts or history.
    const friendCandidates = scope === "friends";
    const candidates = friendCandidates
      ? `WITH candidates(user_id) AS (
          SELECT ? UNION
          SELECT user_b FROM friendships WHERE user_a=? AND status='accepted' UNION
          SELECT user_a FROM friendships WHERE user_b=? AND status='accepted'
        )`
      : "";
    const source = friendCandidates
      ? "candidates c CROSS JOIN ranked_bests b ON b.user_id=c.user_id"
      : "ranked_bests b";
    const visible = viewer
      ? `AND NOT EXISTS (SELECT 1 FROM blocks WHERE owner_id=? AND target_id=b.user_id)
         AND NOT EXISTS (SELECT 1 FROM blocks WHERE target_id=? AND owner_id=b.user_id)`
      : "";
    const entries = this.db.all<{
      id: string;
      username: string;
      score: number;
      lines: number;
      moves: number;
      submittedAt: number;
    }>(
      `${candidates}
      SELECT u.id,u.username,b.score,b.lines,b.moves,b.submitted_at AS submittedAt
      FROM ${source} JOIN users u ON u.id=b.user_id
      WHERE b.mode=? AND b.day=? ${visible}
      ORDER BY b.score DESC,b.submitted_at,b.run_id LIMIT 50`,
      ...(friendCandidates
        ? [viewer!.user_id, viewer!.user_id, viewer!.user_id]
        : []),
      mode,
      day ?? "",
      ...(viewer ? [viewer.user_id, viewer.user_id] : []),
    );
    return {
      entries: entries.map((entry, index) => ({
        rank: index + 1,
        user: { id: entry.id, username: entry.username },
        score: entry.score,
        lines: entry.lines,
        moves: entry.moves,
        submittedAt: entry.submittedAt,
      })),
      day,
    };
  }
}
