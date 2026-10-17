import { setImmediate as yieldTurn } from "node:timers/promises";
import {
  RULES_VERSIONS,
  newGame,
  placePiece,
  type GameState,
  type RulesVersion,
} from "../game/engine";
import {
  MAX_REPLAY_MOVES,
  validateReplayMoves,
  type ReplayMove,
} from "../game/replay";
import { ApiError, fail } from "./http.server";

// No pending queue or unbounded synchronous 2,000-placement request. Each
// placement itself is bounded by the engine's fixed dealing work: six
// 1,500-node searches (rules 3) or 19 catalogue scans (rules 4).
// This gate is process-wide, not per user/service instance.
let active = false;
export const REPLAY_BUDGET_MS = 2_000;
export const REPLAY_BATCH_SIZE = 25;
export { MAX_REPLAY_MOVES };

export async function replayRankedRun(
  seed: number,
  rulesVersion: RulesVersion,
  moves: unknown,
  signal?: AbortSignal,
): Promise<GameState> {
  if (!validateReplayMoves(moves))
    fail(
      400,
      `Invalid replay (maximum ${MAX_REPLAY_MOVES} moves).`,
      "REPLAY_INVALID",
    );
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    fail(400, "Invalid run seed.", "REPLAY_INVALID");
  if (!RULES_VERSIONS.includes(rulesVersion))
    fail(400, "Unsupported ranked rules version.", "REPLAY_INVALID");
  return verifyPlacements(
    newGame(seed, rulesVersion),
    moves,
    true,
    false,
    signal,
  );
}

/** Checkpoint batches share the legacy verifier's process-wide active gate. */
export async function replayCheckpoint(
  state: GameState,
  moves: ReplayMove[],
  signal?: AbortSignal,
  onAcquired?: () => void,
): Promise<GameState> {
  return verifyPlacements(state, moves, false, true, signal, onAcquired);
}

async function verifyPlacements(
  initial: GameState,
  moves: ReplayMove[],
  requireTerminal: boolean,
  yieldFirst: boolean,
  signal?: AbortSignal,
  onAcquired?: () => void,
): Promise<GameState> {
  if (active)
    throw new ApiError(
      429,
      "Another replay is being verified. Try again shortly.",
      "REPLAY_BUSY",
      { "Retry-After": "1" },
    );
  active = true;
  const started = performance.now();
  const check = () => {
    if (signal?.aborted)
      fail(408, "Replay request was cancelled.", "REPLAY_CANCELLED");
    if (performance.now() - started > REPLAY_BUDGET_MS)
      fail(
        422,
        "Replay verification exceeded its time budget.",
        "REPLAY_BUDGET",
      );
  };
  try {
    onAcquired?.();
    check();
    let state = initial;
    // Progress always yields before engine work, including one-move autosaves.
    if (yieldFirst) await yieldTurn();
    for (let index = 0; index < moves.length; index++) {
      check();
      const move = moves[index]!;
      const next = placePiece(state, move.index, move.row, move.col);
      if (!next)
        fail(
          400,
          "Replay contains an illegal placement or moves after game over.",
          "REPLAY_INVALID",
        );
      state = next!.state;
      if ((index + 1) % REPLAY_BATCH_SIZE === 0) {
        await yieldTurn(undefined, signal ? { signal } : undefined).catch(() =>
          fail(408, "Replay request was cancelled.", "REPLAY_CANCELLED"),
        );
      }
    }
    check();
    if (requireTerminal && !state.over)
      fail(
        400,
        "Only a completed ranked game can be submitted.",
        "REPLAY_NOT_TERMINAL",
      );
    return state;
  } finally {
    active = false;
  }
}
