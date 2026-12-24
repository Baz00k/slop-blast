import type { GameCore } from "../contract";
import {
  newGame,
  placePiece,
  validateGameState,
  type GameState,
  type RulesVersion,
} from "./engine";
import {
  MAX_REPLAY_MOVES,
  validateReplayMoves,
  validateReplayMove,
  type ReplayMove,
} from "./replay";

import { validAppearance } from "./ui/skins";

const STATE_FIELDS =
  "bestCombo,board,combo,lines,moves,movesSinceClear,over,rng,round,rulesVersion,score,seed,tray";
const fields = (value: object) => Object.keys(value).sort().join();

export const core: GameCore<GameState, ReplayMove> = {
  newGame: ({ seed, rules }) => newGame(seed, rules as RulesVersion),
  validateState: (value): value is GameState => validateGameState(value),
  isOver: (state) => state.over,
  result: ({ score, lines, bestCombo }) => ({
    score,
    stats: { lines, combo: bestCombo },
  }),
  replay: {
    validateMove: validateReplayMove,
    applyMove: (state, { index, row, col }) =>
      placePiece(state, index, row, col)?.state ?? null,
  },
  validateSettings: validAppearance,
  legacy: {
    bareState: true,
    retiredModes: ["daily"],
    // Clients before rules 4 name no version and keep dealing rules 3 trays.
    unversionedRules: 3,
    exactState: (value) =>
      validateGameState(value) &&
      fields(value) === STATE_FIELDS &&
      value.tray.every((piece) => !piece || fields(piece) === "color,id,shape"),
    validateLog: validateReplayMoves,
    maxLogMoves: MAX_REPLAY_MOVES,
  },
};
