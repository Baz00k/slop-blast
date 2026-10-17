import type { CloudSave, SaveSnapshot } from "../social-types";
import { validateGameState } from "../game/engine";
import { validateReplayMoves } from "../game/replay";
import type { AuthService, Session } from "./auth.server";
import { RANKED_RULES, type SocialDatabase } from "./db.server";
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
  object(value, ["version", "mode", "game"], ["proof", "checkpoint"]);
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
  if (Object.hasOwn(value, "checkpoint")) {
    if (Object.hasOwn(value, "proof"))
      fail(400, "A save cannot have two ranking references.", "SAVE_INVALID");
    object(value.checkpoint, ["runId", "revision", "moves"]);
    uuid(value.checkpoint.runId);
    for (const key of ["revision", "moves"])
      if (
        !Number.isSafeInteger(value.checkpoint[key]) ||
        (value.checkpoint[key] as number) < 0
      )
        fail(400, "Invalid saved checkpoint reference.", "SAVE_INVALID");
  }
}

function saveMode(params: URLSearchParams): string | null {
  if (
    [...params.keys()].some((key) => key !== "mode") ||
    params.getAll("mode").length > 1 ||
    (params.has("mode") &&
      !["classic", "daily", "challenge"].includes(params.get("mode")!))
  )
    fail(400, "Invalid save query.", "INVALID_QUERY");
  return params.get("mode");
}

export class SavesService {
  constructor(
    readonly db: SocialDatabase,
    readonly auth: AuthService,
    readonly now = Date.now,
  ) {}
  get(session: Session, params = new URLSearchParams()): CloudSave {
    const mode = saveMode(params);
    const user = this.auth.requireUser(session);
    const row = this.db.get<{
      revision: number;
      snapshot_json: string;
      updated_at: number;
    }>(
      mode
        ? "SELECT * FROM save_slots WHERE user_id=? AND mode=?"
        : "SELECT * FROM saves WHERE user_id=?",
      user.user_id,
      ...(mode ? [mode] : []),
    );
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
    if (
      snapshot.checkpoint &&
      !this.db.get(
        "SELECT r.id FROM runs r JOIN run_checkpoints c ON c.run_id=r.id WHERE r.id=? AND r.user_id=? AND c.expires_at>?",
        snapshot.checkpoint.runId,
        user.user_id,
        this.now(),
      )
    )
      delete snapshot.checkpoint;
    return { revision: row.revision, snapshot, updatedAt: row.updated_at };
  }
  put(
    session: Session,
    body: unknown,
    params = new URLSearchParams(),
  ): CloudSave {
    const mode = saveMode(params);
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
    if (mode && mode !== snapshot.mode)
      fail(400, "Save mode does not match its snapshot.", "SAVE_INVALID");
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
          rules_version: number;
          expires_at: number;
        }>(
          `SELECT user_id,seed,mode,rules_version,expires_at FROM runs WHERE id=? AND ${RANKED_RULES}`,
          snapshot.proof.runId,
        );
        if (
          run &&
          (run.user_id !== user.user_id ||
            run.mode !== snapshot.mode ||
            run.seed !== snapshot.game.seed ||
            run.rules_version !== snapshot.game.rulesVersion ||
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
      if (snapshot.checkpoint) {
        const reference = snapshot.checkpoint;
        const row = this.db.get<{
          user_id: string;
          seed: number;
          mode: string;
          revision: number;
          state_json: string;
          expires_at: number;
        }>(
          `SELECT r.user_id,r.seed,r.mode,c.revision,c.state_json,c.expires_at FROM runs r
           JOIN run_checkpoints c ON c.run_id=r.id WHERE r.id=? AND r.${RANKED_RULES}`,
          reference.runId,
        );
        if (
          !row ||
          row.expires_at <= this.now() ||
          row.user_id !== user.user_id ||
          row.seed !== snapshot.game.seed ||
          row.mode !== snapshot.mode ||
          reference.moves !== snapshot.game.moves
        )
          fail(
            400,
            "Saved game does not match its verified checkpoint.",
            "SAVE_INVALID",
          );
        if (row.revision !== reference.revision)
          fail(
            409,
            "The verified game checkpoint changed. Sync before saving.",
            "CHECKPOINT_STALE",
          );
        if (canonical(JSON.parse(row.state_json)) !== canonical(snapshot.game))
          fail(
            400,
            "Saved game does not match its verified checkpoint.",
            "SAVE_INVALID",
          );
      }
      if (!mode) {
        const active = this.db.get<{ revision: number; snapshot_json: string }>(
          "SELECT revision,snapshot_json FROM saves WHERE user_id=?",
          user.user_id,
        );
        if (
          active &&
          ((JSON.parse(active.snapshot_json) as SaveSnapshot).mode !==
            snapshot.mode ||
            active.revision !== revision)
        )
          fail(
            409,
            "The active cloud game changed. Refresh before saving.",
            "SAVE_CONFLICT",
          );
      }
      const current =
        this.db.get<{ revision: number }>(
          "SELECT revision FROM save_slots WHERE user_id=? AND mode=?",
          user.user_id,
          snapshot.mode,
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
        `INSERT INTO save_slots(user_id,mode,revision,snapshot_json,updated_at) VALUES(?,?,?,?,?)
        ON CONFLICT(user_id,mode) DO UPDATE SET revision=excluded.revision,snapshot_json=excluded.snapshot_json,updated_at=excluded.updated_at`,
        user.user_id,
        snapshot.mode,
        result.revision,
        JSON.stringify(snapshot),
        result.updatedAt,
      );
      // Legacy GET without a mode remains the last-written active game.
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
