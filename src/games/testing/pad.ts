import type { GameCore, GameMeta } from "../contract";
import { defineGame } from "../game";

/** Test fixture, never registered: a snapshot-only game. Its UI computes the
 * next state itself, so it can be saved but never ranked. */
export type PadState = { taps: number; done: boolean };

export const padMeta: GameMeta = {
  id: "pad",
  title: "Pad",
  rules: { current: 1, supported: [1] },
  modes: { free: "Free play" },
  rankedModes: [],
  verification: "none",
  stats: { taps: { label: "Taps", records: "sum" } },
};
export const padCore: GameCore<PadState> = {
  newGame: () => ({ taps: 0, done: false }),
  validateState: (value): value is PadState => {
    const state = value as PadState | null;
    return (
      !!state &&
      typeof state === "object" &&
      Object.keys(state).sort().join() === "done,taps" &&
      Number.isSafeInteger(state.taps) &&
      state.taps >= 0 &&
      typeof state.done === "boolean"
    );
  },
  isOver: (state) => state.done,
  result: ({ taps }) => ({ score: taps, stats: { taps } }),
};
export const pad = defineGame(padMeta, padCore);
