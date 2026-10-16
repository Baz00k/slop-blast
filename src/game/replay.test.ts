import { describe, expect, it } from "vitest";
import { newGame, placePiece, solveTray, type GameState } from "./engine";
import {
  MAX_REPLAY_MOVES,
  REPLAY_VERSION,
  validateReplayMoves,
  verifyReplay,
  type ReplayMove,
  type ReplayProof,
} from "./replay";

/** Generate independent gameplay through public engine transitions only. */
function scanToTerminal(seed: number): {
  moves: ReplayMove[];
  state: GameState;
} {
  let state = newGame(seed);
  const moves: ReplayMove[] = [];
  while (!state.over) {
    let played = false;
    for (let index = 0; index < 3 && !played; index++) {
      for (let row = 0; row < 8 && !played; row++) {
        for (let col = 0; col < 8 && !played; col++) {
          const result = placePiece(state, index, row, col);
          if (!result) continue;
          moves.push({ index, row, col });
          state = result.state;
          played = true;
        }
      }
    }
    if (!played || moves.length > MAX_REPLAY_MOVES)
      throw new Error("Terminal test fixture did not finish within the cap.");
  }
  return { moves, state };
}

const completed = scanToTerminal(42);

describe("replay protocol structure", () => {
  it("exports a bounded, versioned cross-device proof format", () => {
    const proof: ReplayProof = { runId: "server-issued-id", moves: [] };
    expect(REPLAY_VERSION).toBe(1);
    expect(MAX_REPLAY_MOVES).toBe(2000);
    expect(validateReplayMoves(proof.moves)).toBe(true);
    expect(validateReplayMoves(proof)).toBe(false);
  });

  it("accepts empty, exact, frozen and boundary records structurally", () => {
    expect(validateReplayMoves([])).toBe(true);
    expect(
      validateReplayMoves(
        Object.freeze([
          Object.freeze({ index: 0, row: 0, col: 0 }),
          Object.freeze({ index: 2, row: 7, col: 7 }),
        ]),
      ),
    ).toBe(true);
    // Structurally valid does not imply that pieces fit or slots are available.
    expect(validateReplayMoves([{ index: 2, row: 7, col: 7 }])).toBe(true);
  });

  it.each([
    undefined,
    null,
    false,
    42,
    "[]",
    {},
    { length: 0 },
    new Uint8Array(3),
    [null],
    [undefined],
    [false],
    [1],
    ["move"],
    [[]],
    [[0, 0, 0]],
    [{}],
    [{ index: 0, row: 0 }],
    [{ index: 0, col: 0 }],
    [{ row: 0, col: 0 }],
    [{ index: 0, row: 0, col: 0, score: 999999 }],
    [{ index: 0, row: 0, col: 0, state: newGame(42) }],
    [Object.create({ index: 0, row: 0, col: 0 })],
    // Sparse arrays are deliberately malformed replay inputs.
    // oxlint-disable-next-line unicorn/no-new-array
    new Array(1),
    // oxlint-disable-next-line eslint/no-sparse-arrays
    [{ index: 0, row: 0, col: 0 }, ,],
  ])("rejects malformed input %# before replaying", (value) => {
    expect(validateReplayMoves(value)).toBe(false);
    expect(() => verifyReplay(42, value, { requireTerminal: false })).toThrow(
      /Replay must be an array/,
    );
  });

  it.each(["index", "row", "col"] as const)(
    "rejects invalid numeric values in %s without coercion",
    (field) => {
      const max = field === "index" ? 2 : 7;
      for (const value of [
        -1,
        max + 1,
        0.5,
        NaN,
        Infinity,
        -Infinity,
        "0",
        null,
        true,
      ]) {
        const moves = [{ index: 0, row: 0, col: 0, [field]: value }];
        expect(validateReplayMoves(moves)).toBe(false);
        expect(() => verifyReplay(42, moves)).toThrow(/integer index/);
      }
    },
  );

  it("rejects symbol and nonenumerable metadata on a move", () => {
    const move = { index: 0, row: 0, col: 0 };
    Object.defineProperty(move, "score", { value: 999999 });
    expect(validateReplayMoves([move])).toBe(false);
    expect(
      validateReplayMoves([{ index: 0, row: 0, col: 0, [Symbol("score")]: 1 }]),
    ).toBe(false);
  });

  it("checks the limit before inspecting any move and includes both endpoints", () => {
    const move = { index: 0, row: 0, col: 0 };
    expect(validateReplayMoves(Array(MAX_REPLAY_MOVES).fill(move))).toBe(true);
    const oversized = Array(MAX_REPLAY_MOVES + 1).fill(move);
    Object.defineProperty(oversized, 0, {
      get() {
        throw new Error("Oversized input must not be traversed");
      },
    });
    expect(validateReplayMoves(oversized)).toBe(false);
    expect(() => verifyReplay(42, oversized)).toThrow(/exceeds the limit/);
    // Keep this sparse: allocating four billion elements would exhaust memory.
    // oxlint-disable-next-line unicorn/no-new-array
    expect(validateReplayMoves(new Array(0xffffffff))).toBe(false);
  });
});

describe("authoritative deterministic replay", () => {
  it.each([0, 1, 42, 99, 0xffffffff])(
    "reconstructs a full legal terminal run from seed %s",
    (seed) => {
      const { moves, state } = scanToTerminal(seed);
      expect(moves.length).toBeGreaterThan(3);
      expect(state.over).toBe(true);
      expect(state.score).toBeGreaterThan(0);
      expect(verifyReplay(seed, moves)).toEqual(state);
      expect(verifyReplay(seed, JSON.parse(JSON.stringify(moves)))).toEqual(
        state,
      );
      expect(verifyReplay(seed, moves, { requireTerminal: true })).toEqual(
        state,
      );
    },
  );

  it("rejects empty and truncated runs by default, but permits explicit save verification", () => {
    expect(() => verifyReplay(42, [])).toThrow(/not terminal/);
    expect(() => verifyReplay(42, completed.moves.slice(0, -1))).toThrow(
      /not terminal/,
    );
    expect(verifyReplay(42, [], { requireTerminal: false })).toEqual(
      newGame(42),
    );
    const first = completed.moves[0]!;
    expect(verifyReplay(42, [first], { requireTerminal: false })).toEqual(
      placePiece(newGame(42), first.index, first.row, first.col)!.state,
    );
    expect(
      verifyReplay(42, completed.moves, { requireTerminal: false }).over,
    ).toBe(true);
  });

  it.each([
    -1,
    0x100000000,
    0.5,
    NaN,
    Infinity,
    -Infinity,
    "42",
    null,
    undefined,
  ])("rejects non-uint32 seed %#", (seed) => {
    expect(() => verifyReplay(seed as number, [])).toThrow(
      /seed.*unsigned 32-bit integer/,
    );
  });

  it("rejects altered placements, overlap and already-consumed tray slots", () => {
    // Seed 42's first piece does not fit at this otherwise valid origin.
    expect(() => verifyReplay(42, [{ index: 0, row: 7, col: 7 }])).toThrow(
      /move 1.*legal placement/,
    );
    const first = completed.moves[0]!;
    expect(() =>
      verifyReplay(42, [first, first], { requireTerminal: false }),
    ).toThrow(/move 2.*legal placement/);
    const overlap = { ...first, index: 1 };
    expect(() =>
      verifyReplay(42, [first, overlap], { requireTerminal: false }),
    ).toThrow(/move 2.*legal placement/);
  });

  it("rejects even a structurally valid extra move after game over", () => {
    const extra = [...completed.moves, { index: 0, row: 0, col: 0 }];
    expect(validateReplayMoves(extra)).toBe(true);
    expect(() => verifyReplay(42, extra)).toThrow(/after game over/);
    expect(() => verifyReplay(42, extra, { requireTerminal: false })).toThrow(
      /after game over/,
    );
  });

  it("does not accept a claimed score, state or other metadata instead of moves", () => {
    const fake = {
      seed: 42,
      moves: completed.moves,
      score: 999999,
      over: true,
    };
    expect(() => verifyReplay(42, fake)).toThrow(/Replay must be an array/);
    expect(() =>
      verifyReplay(42, [
        ...completed.moves.slice(0, -1),
        { ...completed.moves.at(-1)!, score: 999999 },
      ]),
    ).toThrow(/Replay must be an array/);
    // Mutating a previously returned state never influences later verification.
    const state = verifyReplay(42, completed.moves);
    state.score = 999999;
    state.rng = 0;
    state.board[0]![0] = 99;
    state.tray.fill(null);
    expect(verifyReplay(42, completed.moves)).toEqual(completed.state);
  });

  it("does not mutate the move log and produces independent states", () => {
    const moves = structuredClone(completed.moves);
    const before = structuredClone(moves);
    moves.forEach(Object.freeze);
    Object.freeze(moves);
    const first = verifyReplay(42, moves);
    const second = verifyReplay(42, moves);
    expect(moves).toEqual(before);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    expect(second.board).not.toBe(first.board);
  });

  it("verifies a real legal history at the cap without accepting a nonterminal submission", () => {
    let state = newGame(99);
    const moves: ReplayMove[] = [];
    while (moves.length < MAX_REPLAY_MOVES) {
      const witness = solveTray(state.board, state.tray);
      if (!witness) throw new Error("Expected a complete tray witness");
      for (const move of witness) {
        moves.push(move);
        state = placePiece(state, move.index, move.row, move.col)!.state;
        if (moves.length === MAX_REPLAY_MOVES) break;
      }
    }
    expect(state.over).toBe(false);
    expect(verifyReplay(99, moves, { requireTerminal: false })).toEqual(state);
    expect(() => verifyReplay(99, moves)).toThrow(/not terminal/);
    expect(() => verifyReplay(99, [...moves, moves[0]!])).toThrow(
      /exceeds the limit/,
    );
  });
});
