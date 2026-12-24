import { describe, expect, it } from "vitest";
import type { GameCore, GameMeta } from "../contract";
import { defineGame, sameRun } from "../game";

/** Keys the platform already uses beside stats, and Blast's storage names. */
const RESERVED_STATS = [
  "best",
  "games",
  "moves",
  "rank",
  "score",
  "submittedAt",
  "user",
];
const RESERVED_IDS = [
  "appearance",
  "archive",
  "automation",
  "game",
  "journal",
  "lastgame",
  "proof",
  "session",
  "settings",
  "stats",
];
const VERIFIER_BUDGET_MS = 2_000;

/** What every game promises the platform. `sample` lists candidate moves for a
 * replay game; the suite plays the legal ones. */
export function testGame<State, Move>(
  meta: GameMeta,
  core: GameCore<State, Move>,
  sample?: (state: State) => readonly Move[],
) {
  const game = defineGame(meta, core);
  const info = (mode: string, seed: number) => ({
    mode,
    seed,
    rules: meta.rules.current,
  });
  const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  /** Legal play from a seed, up to `limit` moves. */
  function play(mode: string, seed: number, limit: number) {
    let state = core.newGame(info(mode, seed));
    const states = [state];
    const moves: Move[] = [];
    while (moves.length < limit && !core.isOver(state)) {
      let next: State | null = null;
      for (const move of sample?.(state) ?? []) {
        next = core.replay!.applyMove(state, move);
        if (!next) continue;
        moves.push(move);
        break;
      }
      if (!next) break;
      states.push((state = next));
    }
    return { states, moves };
  }

  describe(`${meta.id} keeps the game contract`, () => {
    it("has metadata the platform can store and route", () => {
      expect(meta.id).toMatch(/^[a-z][a-z0-9-]{0,31}$/);
      expect(RESERVED_IDS).not.toContain(meta.id);
      expect(Object.keys(meta.modes).length).toBeGreaterThan(0);
      for (const mode of Object.keys(meta.modes))
        expect(mode).toMatch(/^[a-z][a-z0-9-]*$/);
      // Daily's dates, windows and boards belong to Blast alone.
      if (!core.legacy) expect(Object.keys(meta.modes)).not.toContain("daily");
      for (const mode of [...meta.rankedModes, ...(meta.seededModes ?? [])])
        expect(meta.modes).toHaveProperty(mode);
      for (const stat of Object.keys(meta.stats))
        expect(RESERVED_STATS).not.toContain(stat);
      expect(meta.rules.supported).toContain(meta.rules.current);
      expect(!!core.replay).toBe(meta.verification === "replay");
      if (!core.replay) expect(meta.rankedModes).toEqual([]);
    });

    it("deals the same game for the same mode, seed and rules", () => {
      for (const mode of Object.keys(meta.modes))
        for (const rules of meta.rules.supported)
          for (const seed of [1, 42, 0xffffffff])
            expect(core.newGame({ mode, seed, rules })).toEqual(
              core.newGame({ mode, seed, rules }),
            );
    });

    it("accepts its own states after a JSON round trip and rejects junk", () => {
      for (const mode of Object.keys(meta.modes)) {
        for (const state of play(mode, 42, 40).states) {
          expect(json(state)).toEqual(state);
          expect(core.validateState(json(state), info(mode, 42))).toBe(true);
        }
        for (const junk of [null, undefined, 0, "", [], {}, { state: 1 }])
          expect(core.validateState(junk, info(mode, 42))).toBe(false);
      }
    });

    it("reports a finite score and exactly the stats it declares", () => {
      const mode = Object.keys(meta.modes)[0]!;
      for (const state of play(mode, 7, 40).states) {
        const result = core.result(state);
        expect(Object.keys(result.stats).sort()).toEqual(
          Object.keys(meta.stats).sort(),
        );
        for (const value of [result.score, ...Object.values(result.stats)])
          expect(Number.isSafeInteger(value) && value >= 0).toBe(true);
      }
    });

    it("stores runs that survive JSON and cannot claim another result", () => {
      const mode = Object.keys(meta.modes)[0]!;
      const run = game.newRun(mode, 42);
      expect(game.validRun(json(run), mode)).toBe(true);
      expect(sameRun(run, json(run))).toBe(true);
      expect(game.validRun({ ...run, rulesVersion: 999 }, mode)).toBe(false);
      if (!core.legacy)
        for (const forged of [
          { ...run, score: run.score + 1 },
          { ...run, over: !run.over },
          { ...run, extra: 1 },
          { ...run, moves: -1 },
        ])
          expect(game.validRun(forged, mode)).toBe(false);
    });

    if (!core.replay) return;
    const replay = core.replay;
    it("replays moves without mutating state, and refuses junk moves", () => {
      if (!sample) throw new Error(`Pass sample moves for ${meta.id}`);
      const mode = meta.rankedModes[0] ?? Object.keys(meta.modes)[0]!;
      const { states, moves } = play(mode, 42, 40);
      expect(moves.length).toBeGreaterThan(0);
      moves.forEach((move, index) => {
        expect(replay.validateMove(json(move))).toBe(true);
        const before = json(states[index]);
        expect(replay.applyMove(states[index]!, move)).toEqual(
          states[index + 1],
        );
        expect(states[index]).toEqual(before);
      });
      for (const junk of [null, undefined, NaN, "", "\0", [], {}, { a: 1 }])
        expect(replay.validateMove(junk)).toBe(false);
      let run = game.newRun(mode, 42);
      for (const move of moves) run = game.play(run, move)!;
      expect(run.moves).toBe(moves.length);
      expect(game.play({ ...run, over: true }, moves[0])).toBeNull();
    });

    it("verifies a full batch well within the server's time budget", () => {
      const mode = meta.rankedModes[0] ?? Object.keys(meta.modes)[0]!;
      const { moves } = play(mode, 9, game.maxMovesPerBatch);
      const started = performance.now();
      let run = game.newRun(mode, 9);
      for (const move of moves) run = game.play(run, move)!;
      expect(performance.now() - started).toBeLessThan(VERIFIER_BUDGET_MS / 4);
    });
  });
}
