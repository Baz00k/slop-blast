import { setImmediate as yieldTurn } from "node:timers/promises";
import {
  DEFAULT_GAME,
  validSeed,
  type BaseRun,
  type Game,
} from "../games/game";
import { serverGames } from "../games/server";
import { ApiError, fail } from "./http.server";

// No pending queue or unbounded synchronous whole-game request. Each move is
// bounded by its game's own rules: a Blast placement deals with six
// 1,500-node searches (rules 3) or 32 catalogue scans (rules 4).
// This gate is process-wide and shared by every game, not per user/service.
let active = false;
export const REPLAY_BUDGET_MS = 2_000;
export const REPLAY_BATCH_SIZE = 25;

/** Whole-game logs from clients before checkpoints. Blast only. */
export async function replayRankedRun(
  seed: number,
  rulesVersion: number,
  moves: unknown,
  signal?: AbortSignal,
): Promise<BaseRun> {
  const blast = serverGames.get(DEFAULT_GAME)!;
  const legacy = blast.legacy!;
  if (!legacy.validateLog(moves))
    fail(
      400,
      `Invalid replay (maximum ${legacy.maxLogMoves} moves).`,
      "REPLAY_INVALID",
    );
  if (!validSeed(seed)) fail(400, "Invalid run seed.", "REPLAY_INVALID");
  if (!blast.rules.supported.includes(rulesVersion))
    fail(400, "Unsupported ranked rules version.", "REPLAY_INVALID");
  return verifyMoves(
    blast,
    blast.newRun("classic", seed, rulesVersion),
    moves,
    true,
    false,
    signal,
  );
}

/** Checkpoint batches share the legacy verifier's process-wide active gate. */
export async function replayCheckpoint(
  game: Game,
  state: BaseRun,
  moves: unknown[],
  signal?: AbortSignal,
  onAcquired?: () => void,
): Promise<BaseRun> {
  return verifyMoves(game, state, moves, false, true, signal, onAcquired);
}

async function verifyMoves(
  game: Game,
  initial: BaseRun,
  moves: unknown[],
  requireTerminal: boolean,
  yieldFirst: boolean,
  signal?: AbortSignal,
  onAcquired?: () => void,
): Promise<BaseRun> {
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
      const next = game.play(state, moves[index]);
      if (!next)
        return fail(
          400,
          "Replay contains an illegal move or moves after game over.",
          "REPLAY_INVALID",
        );
      state = next;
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
