import type { CloudSave, SaveSnapshot } from "../social-types";
import { validateGameState } from "../game/engine";
import { validateReplayMoves } from "../game/replay";
import type { AuthService, Session } from "./auth.server";
import type { SocialDatabase } from "./db.server";
import { canonical, fail, hash, object, uuid } from "./http.server";

const GAME_FIELDS = [
  "rulesVersion",
  "board",
  "tray",
  "score",
  "bestCombo",
  "combo",
  "movesSinceClear",
  "moves",
  "lines",
  "seed",
  "rng",
  "round",
  "over",
];
export function validateSnapshot(
  value: unknown,
): asserts value is SaveSnapshot {
  object(value, ["version", "mode", "game"], ["proof"]);
  if (
    value.version !== 1 ||
    !["classic", "daily", "challenge"].includes(value.mode as string)
  )
    fail(400, "Unsupported save snapshot.", "SAVE_INVALID");
  object(value.game, GAME_FIELDS);
  if (!validateGameState(value.game))
    fail(400, "Invalid saved game.", "SAVE_INVALID");
  for (const piece of value.game.tray)
    if (piece) object(piece, ["id", "shape", "color"]);
  if (Object.hasOwn(value, "proof")) {
    object(value.proof, ["runId", "moves"]);
    uuid(value.proof.runId);
    if (!validateReplayMoves(value.proof.moves))
      fail(400, "Invalid ranked save proof.", "SAVE_INVALID");
  }
}

export class SavesService {
  constructor(
    readonly db: SocialDatabase,
    readonly auth: AuthService,
    readonly now = Date.now,
  ) {}
  get(session: Session): CloudSave {
    const user = this.auth.requireUser(session);
    const row = this.db.get<{
      revision: number;
      snapshot_json: string;
      updated_at: number;
    }>("SELECT * FROM saves WHERE user_id=?", user.user_id);
    if (!row) return { revision: 0, snapshot: null, updatedAt: null };
    const snapshot = JSON.parse(row.snapshot_json) as SaveSnapshot;
    // Expired ranked eligibility must not make an ordinary cloud game unusable.
    if (
      snapshot.proof &&
      !this.db.get(
        "SELECT id FROM runs WHERE id=? AND user_id=? AND expires_at>?",
        snapshot.proof.runId,
        user.user_id,
        this.now(),
      )
    )
      delete snapshot.proof;
    return { revision: row.revision, snapshot, updatedAt: row.updated_at };
  }
  put(session: Session, body: unknown): CloudSave {
    object(body, ["revision", "mutationId", "snapshot"]);
    if (
      !Number.isSafeInteger(body.revision) ||
      (body.revision as number) < 0 ||
      (body.revision as number) >= Number.MAX_SAFE_INTEGER
    )
      fail(400, "Invalid save revision.", "SAVE_INVALID");
    const revision = body.revision as number;
    const mutationId = uuid(body.mutationId);
    validateSnapshot(body.snapshot);
    let snapshot = body.snapshot;
    const fingerprint = hash(canonical({ revision, snapshot }));
    return this.db.transaction(() => {
      const user = this.auth.requireUser(session);
      const prior = this.db.get<{ request_hash: string; result_json: string }>(
        "SELECT request_hash,result_json FROM save_mutations WHERE user_id=? AND id=?",
        user.user_id,
        mutationId,
      );
      if (prior) {
        if (prior.request_hash !== fingerprint)
          fail(
            409,
            "Mutation identifier was already used for different data.",
            "MUTATION_REUSED",
          );
        const receipt = JSON.parse(prior.result_json) as {
          revision: number;
          updatedAt: number;
          proofStripped: boolean;
        };
        const replay = { ...snapshot };
        if (receipt.proofStripped) delete replay.proof;
        return {
          revision: receipt.revision,
          snapshot: replay,
          updatedAt: receipt.updatedAt,
        };
      }
      if (snapshot.proof) {
        const run = this.db.get<{
          user_id: string;
          seed: number;
          mode: string;
          expires_at: number;
        }>(
          "SELECT user_id,seed,mode,expires_at FROM runs WHERE id=? AND rules_version=3",
          snapshot.proof.runId,
        );
        if (
          run &&
          (run.user_id !== user.user_id ||
            run.mode !== snapshot.mode ||
            run.seed !== snapshot.game.seed ||
            snapshot.game.moves !== snapshot.proof.moves.length)
        )
          fail(
            400,
            "Ranked proof does not belong to this saved game.",
            "SAVE_INVALID",
          );
        if (!run || run.expires_at <= this.now()) {
          snapshot = { ...snapshot };
          delete snapshot.proof;
        }
      }
      const current =
        this.db.get<{ revision: number }>(
          "SELECT revision FROM saves WHERE user_id=?",
          user.user_id,
        )?.revision ?? 0;
      if (current !== revision)
        fail(
          409,
          "The cloud save changed. Choose which copy to keep.",
          "SAVE_CONFLICT",
        );
      const result: CloudSave = {
        revision: current + 1,
        snapshot,
        updatedAt: this.now(),
      };
      this.db.run(
        `INSERT INTO saves(user_id,revision,snapshot_json,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision,snapshot_json=excluded.snapshot_json,updated_at=excluded.updated_at`,
        user.user_id,
        result.revision,
        JSON.stringify(snapshot),
        result.updatedAt,
      );
      this.db.run(
        "INSERT INTO save_mutations(user_id,id,request_hash,result_json,created_at) VALUES(?,?,?,?,?)",
        user.user_id,
        mutationId,
        fingerprint,
        JSON.stringify({
          revision: result.revision,
          updatedAt: result.updatedAt,
          proofStripped: !snapshot.proof,
        }),
        this.now(),
      );
      // Retries for the latest 20 acknowledged mutations are retained for <=30 days.
      this.db.run(
        "DELETE FROM save_mutations WHERE user_id=? AND id IN (SELECT id FROM save_mutations WHERE user_id=? ORDER BY created_at DESC,rowid DESC LIMIT -1 OFFSET 20)",
        user.user_id,
        user.user_id,
      );
      return result;
    });
  }
}
