import { describe, expect, it } from "vitest";
import { canPlace, placePiece, validateGameState } from "./engine";
import { createDailyPuzzle, puzzleStatus } from "./puzzle";

describe("finite daily puzzles", () => {
  it("is day deterministic, independent, normalized, and varies board masks", () => {
    expect(createDailyPuzzle(20261016)).toEqual(createDailyPuzzle(20261016));
    expect(createDailyPuzzle(-1)).toEqual(createDailyPuzzle(0xffffffff));
    const masks = new Set(
      Array.from({ length: 24 }, (_, seed) =>
        JSON.stringify(
          createDailyPuzzle(seed).game.board.map((row) => row.map(Boolean)),
        ),
      ),
    );
    expect(masks.size).toBeGreaterThanOrEqual(12);
    const first = createDailyPuzzle(42);
    const expected = createDailyPuzzle(42);
    first.game.board[0]![0] = 7;
    first.game.tray[0]!.shape[0]![0] = 0;
    expect(createDailyPuzzle(42)).toEqual(expected);
  });

  it("has an executable objective proof for all authored masks and symmetries", () => {
    for (let seed = 0; seed < 240; seed++) {
      const puzzle = createDailyPuzzle(seed);
      let game = puzzle.game;
      expect(game.moves).toBe(0);
      expect(game.lines).toBe(0);
      expect(validateGameState(game)).toBe(true);
      expect(puzzleStatus(game)).toEqual({
        won: false,
        failed: false,
        movesLeft: 3,
        linesLeft: puzzle.targetLines,
      });
      for (const [step, move] of puzzle.solution.entries()) {
        expect(game.over).toBe(false);
        expect(
          canPlace(game.board, game.tray[move.index]!, move.row, move.col),
        ).toBe(true);
        const result = placePiece(game, move.index, move.row, move.col)!;
        expect(result).not.toBeNull();
        game = result.state;
        expect(validateGameState(game)).toBe(true);
        expect(game.rng).toBe(puzzle.game.rng);
        expect(game.round).toBe(1);
        if (step < 2) expect(game.over).toBe(false);
      }
      expect(game.tray).toEqual([null, null, null]);
      expect(game.over).toBe(true);
      expect(game.board.flat().every((cell) => cell === 0)).toBe(true);
      expect(puzzleStatus(game)).toEqual({
        won: true,
        failed: false,
        movesLeft: 0,
        linesLeft: 0,
      });
      expect(placePiece(game, 0, 0, 0)).toBeNull();
    }
  });

  it("requires planning on the cross: early keystone is legal but loses", () => {
    const puzzle = createDailyPuzzle(1);
    let game = placePiece(puzzle.game, 2, 3, 3)!.state;
    expect(game.lines).toBe(1);
    game = placePiece(game, 0, 3, 0)!.state;
    game = placePiece(game, 1, 3, 4)!.state;
    expect(puzzleStatus(game)).toEqual({
      won: false,
      failed: true,
      movesLeft: 0,
      linesLeft: 1,
    });
    expect(game.tray).toEqual([null, null, null]);
    expect(validateGameState(game)).toBe(true);
  });

  it("preserves one point per placed cell and stops immediately on an achieved goal", () => {
    const puzzle = createDailyPuzzle(1);
    expect(placePiece(puzzle.game, 0, 3, 0)!.points).toBe(3);
    const game = { ...puzzle.game, goal: { lines: 1, moves: 3 } };
    const won = placePiece(game, 2, 3, 3)!.state;
    expect(won.over).toBe(true);
    expect(won.tray.filter(Boolean)).toHaveLength(2);
    expect(validateGameState(won)).toBe(true);
    expect(puzzleStatus(won).won).toBe(true);
    expect(placePiece(won, 0, 3, 0)).toBeNull();
  });

  it("rejects malformed goals and false terminal flags", () => {
    const { game } = createDailyPuzzle(0);
    for (const goal of [
      null,
      {},
      { lines: 0, moves: 3 },
      { lines: 2, moves: 4 },
      { lines: 2, moves: 1.5 },
    ]) {
      expect(validateGameState({ ...game, goal })).toBe(false);
    }
    expect(validateGameState({ ...game, over: true })).toBe(false);
    expect(validateGameState({ ...game, moves: 4 })).toBe(false);
    expect(
      validateGameState({ ...game, over: true, tray: [null, null, null] }),
    ).toBe(false);
  });
});
