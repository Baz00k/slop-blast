import { solveTray, type GameState } from "./engine";
import type { ReplayMove } from "./replay";

/** Moves for the contract tests: the solver keeps games going longest. */
export const sampleMoves = ({ board, tray }: GameState): ReplayMove[] =>
  solveTray(board, tray) ?? [];
