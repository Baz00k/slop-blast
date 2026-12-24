import type { GameCore, GameMeta } from "../contract";
import { defineGame } from "../game";

/** Test fixture, never registered: a replay game as unlike Blast as possible.
 * Bare string moves, its own mode names, rules version 1 and a state without
 * seed, move count or game-over flag. */
type Arrow = "left" | "right";
export type ArrowsState = {
  x: number;
  goal: number;
  hits: number;
  fuel: number;
};

export const arrowsMeta: GameMeta = {
  id: "arrows",
  title: "Arrows",
  rules: { current: 1, supported: [1] },
  modes: { sprint: "Sprint", zen: "Zen" },
  rankedModes: ["sprint"],
  verification: "replay",
  stats: {
    hits: { label: "Goals hit", records: "sum", board: "hits" },
    streak: { label: "Longest streak", records: "max" },
  },
};
const goalAfter = (goal: number) => ((goal * 7 + 3) % 5) + 1;
const whole = (value: unknown, max: number) =>
  Number.isInteger(value) && Math.abs(value as number) <= max;

export const arrowsCore: GameCore<ArrowsState, Arrow> = {
  newGame: ({ seed }) => ({ x: 0, goal: (seed % 5) + 1, hits: 0, fuel: 12 }),
  validateState: (value): value is ArrowsState => {
    const state = value as ArrowsState | null;
    return (
      !!state &&
      typeof state === "object" &&
      Object.keys(state).sort().join() === "fuel,goal,hits,x" &&
      whole(state.x, 5) &&
      whole(state.goal, 5) &&
      whole(state.hits, 1e6) &&
      whole(state.fuel, 12) &&
      state.fuel >= 0
    );
  },
  isOver: (state) => state.fuel === 0,
  result: ({ hits }) => ({
    score: hits * 10,
    stats: { hits, streak: Math.min(hits, 3) },
  }),
  replay: {
    validateMove: (value): value is Arrow =>
      value === "left" || value === "right",
    applyMove(state, move) {
      const x = state.x + (move === "right" ? 1 : -1);
      if (x < 0 || x > 5) return null;
      const hit = x === state.goal;
      return {
        x,
        goal: hit ? goalAfter(state.goal) : state.goal,
        hits: state.hits + Number(hit),
        fuel: state.fuel - 1,
      };
    },
    maxMovesPerBatch: 4,
  },
};
export const arrows = defineGame(arrowsMeta, arrowsCore);
