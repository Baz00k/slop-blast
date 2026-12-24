import {
  BOARD_SIZE,
  RULES_VERSION,
  newGame,
  placePiece,
  type GameState,
  type RulesVersion,
} from "./engine";

/** Replay wire format; independent of the engine's rulesVersion. */
export const REPLAY_VERSION = 1;

/**
 * Bound both input inspection and synchronous engine work. Representative
 * runs take ~30 ms/1,000 moves under rules 4 (rules 3: ~8–14 ms) on the
 * development host; this is not a worst-case latency guarantee. Servers
 * should use a bounded worker pool with request-size, queue, rate and
 * execution-time limits, never the main loop.
 * Longer official runs need a separately designed server-verified checkpoint
 * protocol; do not silently truncate proofs or trust client checkpoints.
 */
export const MAX_REPLAY_MOVES = 2000;

export type ReplayMove = { index: number; row: number; col: number };
export type ReplayProof = { runId: string; moves: ReplayMove[] };

function integerInRange(value: unknown, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= max
  );
}

/** Cheap structure check only: does not establish placement legality. */
export function validateReplayMove(move: unknown): move is ReplayMove {
  if (!move || typeof move !== "object" || Array.isArray(move)) return false;
  const record = move as Record<string, unknown>;
  return (
    Reflect.ownKeys(move).length === 3 &&
    Object.hasOwn(record, "index") &&
    Object.hasOwn(record, "row") &&
    Object.hasOwn(record, "col") &&
    integerInRange(record.index, 2) &&
    integerInRange(record.row, BOARD_SIZE - 1) &&
    integerInRange(record.col, BOARD_SIZE - 1)
  );
}
export function validateReplayMoves(value: unknown): value is ReplayMove[] {
  if (!Array.isArray(value) || value.length > MAX_REPLAY_MOVES) return false;
  // Index explicitly: Array.every would skip holes in sparse input.
  for (let offset = 0; offset < value.length; offset++)
    if (!validateReplayMove(value[offset])) return false;
  return true;
}

/**
 * Reconstruct authoritative state solely from a trusted server-issued uint32
 * seed, the run's rules version and exact move records. No client score, board, tray or RNG is accepted.
 * Authentication, run ownership/expiry, replay version and seed issuance belong
 * to the caller. Nonterminal verification is explicitly opt-in for saves only;
 * leaderboard submissions must keep the terminal requirement enabled.
 */
export function verifyReplay(
  seed: number,
  moves: unknown,
  options: { requireTerminal?: boolean; rulesVersion?: RulesVersion } = {},
): GameState {
  if (!integerInRange(seed, 0xffffffff))
    throw new Error("Replay seed must be an unsigned 32-bit integer.");
  if (Array.isArray(moves) && moves.length > MAX_REPLAY_MOVES)
    throw new Error(`Replay exceeds the limit of ${MAX_REPLAY_MOVES} moves.`);
  if (!validateReplayMoves(moves))
    throw new Error(
      "Replay must be an array of exact { index, row, col } records with integer index 0–2 and row/col 0–7.",
    );

  let state = newGame(seed, options.rulesVersion ?? RULES_VERSION);
  for (let offset = 0; offset < moves.length; offset++) {
    if (state.over)
      throw new Error(`Replay move ${offset + 1} occurs after game over.`);
    const move = moves[offset]!;
    const result = placePiece(state, move.index, move.row, move.col);
    if (!result)
      throw new Error(`Replay move ${offset + 1} is not a legal placement.`);
    state = result.state;
  }
  if (options.requireTerminal !== false && !state.over)
    throw new Error("Replay is not terminal: the game still has legal moves.");
  return state;
}
