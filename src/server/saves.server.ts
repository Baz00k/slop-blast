import type { CloudSave, SaveSnapshot } from "../social-types";
import { validateGameState } from "../game/engine";
import { validateReplayMoves } from "../game/replay";
import type { AuthService, Session } from "./auth.server";
import type { Store } from "./db/store";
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

function saveMode(params: URLSearchParams): SaveSnapshot["mode"] | null {
  if (
    [...params.keys()].some((key) => key !== "mode") ||
    params.getAll("mode").length > 1 ||
    (params.has("mode") &&
      !["classic", "daily", "challenge"].includes(params.get("mode")!))
  )
    fail(400, "Invalid save query.", "INVALID_QUERY");
  return params.get("mode") as SaveSnapshot["mode"] | null;
}

export class SavesService {
  constructor(
    readonly store: Store,
    readonly auth: AuthService,
    readonly now = Date.now,
  ) {}
  get(session: Session, params = new URLSearchParams()): CloudSave {
    const mode = saveMode(params);
    const user = this.auth.requireUser(session);
    const row = mode
      ? this.store.saves.slot(user.userId, mode)
      : this.store.saves.active(user.userId);
    if (!row) return { revision: 0, snapshot: null, updatedAt: null };
    const { snapshot } = row;
    // Expired ranked eligibility must not make an ordinary cloud game unusable.
    if (
      snapshot.proof &&
      !this.store.runs.isLive(snapshot.proof.runId, user.userId, this.now())
    )
      delete snapshot.proof;
    if (
      snapshot.checkpoint &&
      !this.store.runs.isCheckpointLive(
        snapshot.checkpoint.runId,
        user.userId,
        this.now(),
      )
    )
      delete snapshot.checkpoint;
    return { revision: row.revision, snapshot, updatedAt: row.updatedAt };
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
    return this.store.transaction(() => {
      const user = this.auth.requireUser(session);
      const prior = this.store.saves.receipt(user.userId, mutationId);
      if (prior) {
        if (prior.requestHash !== fingerprint)
          fail(
            409,
            "Mutation identifier was already used for different data.",
            "MUTATION_REUSED",
          );
        const receipt = prior.result;
        const replay = { ...snapshot };
        if (receipt.proofStripped) delete replay.proof;
        return {
          revision: receipt.revision,
          snapshot: replay,
          updatedAt: receipt.updatedAt,
        };
      }
      if (snapshot.proof) {
        const run = this.store.runs.findRanked(snapshot.proof.runId);
        if (
          run &&
          (run.userId !== user.userId ||
            run.mode !== snapshot.mode ||
            run.seed !== snapshot.game.seed ||
            run.rulesVersion !== snapshot.game.rulesVersion ||
            snapshot.game.moves !== snapshot.proof.moves.length)
        )
          fail(
            400,
            "Ranked proof does not belong to this saved game.",
            "SAVE_INVALID",
          );
        if (!run || run.expiresAt <= this.now()) {
          snapshot = { ...snapshot };
          delete snapshot.proof;
        }
      }
      if (snapshot.checkpoint) {
        const reference = snapshot.checkpoint;
        const row = this.store.runs.findCheckpoint(reference.runId);
        if (
          !row ||
          row.expiresAt <= this.now() ||
          row.userId !== user.userId ||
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
        if (canonical(row.state) !== canonical(snapshot.game))
          fail(
            400,
            "Saved game does not match its verified checkpoint.",
            "SAVE_INVALID",
          );
      }
      if (!mode) {
        const active = this.store.saves.active(user.userId);
        if (
          active &&
          (active.snapshot.mode !== snapshot.mode ||
            active.revision !== revision)
        )
          fail(
            409,
            "The active cloud game changed. Refresh before saving.",
            "SAVE_CONFLICT",
          );
      }
      const current =
        this.store.saves.slot(user.userId, snapshot.mode)?.revision ?? 0;
      if (current !== revision)
        fail(
          409,
          "The cloud save changed. Choose which copy to keep.",
          "SAVE_CONFLICT",
        );
      const updatedAt = this.now();
      const result = { revision: current + 1, snapshot, updatedAt };
      this.store.saves.write(user.userId, snapshot, result.revision, updatedAt);
      // Retries for the latest 20 acknowledged mutations are retained for <=30 days.
      this.store.saves.addReceipt(
        user.userId,
        mutationId,
        fingerprint,
        {
          revision: result.revision,
          updatedAt,
          proofStripped: !snapshot.proof,
        },
        updatedAt,
        20,
      );
      return result;
    });
  }
}
