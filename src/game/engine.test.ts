import { describe, expect, it } from "vitest";
import {
  BOARD_SIZE,
  SHAPES,
  canPlace,
  hasMoves,
  newGame,
  placePiece,
  previewLines,
  validateGameState,
  type Board,
  type GameState,
  type Piece,
} from "./engine";

const mono = (id = "test"): Piece => ({ id, color: 4, shape: [[1]] });
const empty = (): Board =>
  Array.from({ length: 8 }, () => Array<number>(8).fill(0));
const fixture = (board = empty()): GameState => ({
  ...newGame(42),
  board,
  tray: [mono(), mono("b"), mono("c")],
});
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
function freeze(value: unknown): void {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
}

describe("catalogue and initialization", () => {
  it("starts empty with three independent, bounded pieces and counters", () => {
    const state = newGame(0);
    expect(BOARD_SIZE).toBe(8);
    expect(state.board).toEqual(empty());
    expect(new Set(state.board).size).toBe(8);
    expect(state.tray).toHaveLength(3);
    expect(new Set(state.tray.map((p) => p!.id)).size).toBe(3);
    expect(state).toMatchObject({
      score: 0,
      bestCombo: 0,
      combo: 0,
      moves: 0,
      lines: 0,
      round: 1,
      over: false,
    });
    expect(validateGameState(state)).toBe(true);
  });

  it("contains unique normalized fixed orientations and the expected families", () => {
    expect(new Set(SHAPES.map((shape) => JSON.stringify(shape))).size).toBe(
      SHAPES.length,
    );
    for (const shape of SHAPES) {
      expect(shape.every((row) => row.length === shape[0]!.length)).toBe(true);
      expect(shape.flat().every((cell) => cell === 0 || cell === 1)).toBe(true);
      expect(shape[0]!.some(Boolean)).toBe(true);
      expect(shape.at(-1)!.some(Boolean)).toBe(true);
      expect(shape.some((row) => row[0] === 1)).toBe(true);
      expect(shape.some((row) => row.at(-1) === 1)).toBe(true);
    }
    expect(SHAPES).toContainEqual([[1, 1, 1, 1, 1]]);
    expect(SHAPES).toContainEqual([[1], [1], [1], [1], [1]]);
    expect(SHAPES).toContainEqual([
      [1, 1, 1],
      [1, 1, 1],
      [1, 1, 1],
    ]);
    expect(SHAPES).toContainEqual([
      [1, 1, 1],
      [1, 1, 1],
    ]);
  });

  it("reproduces seeds including zero and normalizes seeds to uint32", () => {
    for (const seed of [0, 1, 42, 0xffffffff])
      expect(newGame(seed)).toEqual(newGame(seed));
    expect(newGame(-1)).toEqual(newGame(0xffffffff));
    expect(newGame(4294967296)).toEqual(newGame(0));
    expect(newGame(1).tray).not.toEqual(newGame(2).tray);
  });

  it("does not share mutable shapes with other games or the catalogue", () => {
    const first = newGame(42);
    const expected = newGame(42);
    first.tray[0]!.shape[0]![0] = 99;
    first.board[0]![0] = 7;
    expect(newGame(42)).toEqual(expected);
  });
});

describe("placement legality and previews", () => {
  it.each([
    [-1, 0],
    [0, -1],
    [8, 0],
    [0, 8],
    [0.5, 0],
    [0, NaN],
    [Infinity, 0],
  ])("rejects out of bounds or noninteger coordinates (%s, %s)", (row, col) => {
    expect(canPlace(empty(), mono(), row, col)).toBe(false);
  });

  it("allows exact edges but not overflow or collisions", () => {
    const board = empty();
    const piece = {
      ...mono(),
      shape: [
        [1, 1],
        [1, 1],
      ],
    };
    expect(canPlace(board, piece, 6, 6)).toBe(true);
    expect(canPlace(board, piece, 7, 6)).toBe(false);
    expect(canPlace(board, piece, 6, 7)).toBe(false);
    board[7]![7] = 1;
    expect(canPlace(board, piece, 6, 6)).toBe(false);
  });

  it("ignores shape holes rather than treating the bounding box as occupied", () => {
    const board = empty();
    board[0]![1] = 3;
    expect(
      canPlace(
        board,
        {
          ...mono(),
          shape: [
            [1, 0],
            [1, 1],
          ],
        },
        0,
        0,
      ),
    ).toBe(true);
  });

  it("checks every remaining piece and skips used slots", () => {
    const board = Array.from({ length: 8 }, () => Array<number>(8).fill(1));
    board[7]![7] = 0;
    const domino = { ...mono(), shape: [[1, 1]] };
    expect(hasMoves(board, [null, domino, mono()])).toBe(true);
    expect(hasMoves(board, [null, domino, null])).toBe(false);
    expect(hasMoves(empty(), [null, null, null])).toBe(false);
  });

  it("previews intersecting lines without changing the board", () => {
    const state = cross();
    const before = clone(state);
    expect(previewLines(state.board, mono(), 3, 4)).toEqual({
      rows: [3],
      cols: [4],
    });
    expect(previewLines(state.board, mono(), 3, 3)).toEqual({
      rows: [],
      cols: [],
    });
    expect(previewLines(state.board, mono(), -1, 0)).toEqual({
      rows: [],
      cols: [],
    });
    expect(state).toEqual(before);
  });
});

function cross(): GameState {
  const state = fixture();
  for (let i = 0; i < 8; i++) {
    state.board[3]![i] = 1;
    state.board[i]![4] = 2;
  }
  state.board[3]![4] = 0;
  return state;
}

describe("scoring, clearing, and immutable transitions", () => {
  it("scores occupied cells only and consumes exactly one slot", () => {
    const state = fixture();
    state.tray[1] = {
      ...mono("b"),
      shape: [
        [1, 0],
        [1, 1],
      ],
    };
    const result = placePiece(state, 1, 0, 0)!;
    expect(result).toMatchObject({
      points: 3,
      lineCount: 0,
      cleared: [],
      allClear: false,
    });
    expect(result.state).toMatchObject({
      score: 3,
      moves: 1,
      movesSinceClear: 1,
      round: 1,
      rng: state.rng,
    });
    expect(result.state.tray).toEqual([state.tray[0], null, state.tray[2]]);
    expect(result.state.board[0]!.slice(0, 2)).toEqual([4, 0]);
  });

  it("clears simultaneous row/column unions once and awards quadratic score plus all clear", () => {
    const result = placePiece(cross(), 0, 3, 4)!;
    expect(result.lineCount).toBe(2);
    expect(result.cleared).toHaveLength(15);
    expect(new Set(result.cleared.map(String)).size).toBe(15);
    expect(result.cleared).toContainEqual([3, 4]);
    expect(result.state.board).toEqual(empty());
    expect(result).toMatchObject({ points: 141, allClear: true });
    expect(result.state).toMatchObject({
      combo: 1,
      bestCombo: 1,
      movesSinceClear: 0,
      lines: 2,
      score: 141,
    });
  });

  it("clears multiple parallel lines and preserves unrelated cells", () => {
    const state = fixture();
    state.board[0] = Array<number>(8).fill(1);
    state.board[1] = Array<number>(8).fill(2);
    state.board[0]![7] = state.board[1]![7] = 0;
    state.board[5]![5] = 7;
    state.tray[0] = { ...mono(), shape: [[1], [1]] };
    const result = placePiece(state, 0, 0, 7)!;
    expect(result).toMatchObject({ lineCount: 2, points: 42, allClear: false });
    expect(result.cleared).toHaveLength(16);
    expect(result.state.board[5]![5]).toBe(7);
  });

  it.each([0, 1, 2])("continues a combo after %s misses", (misses) => {
    const state = cross();
    Object.assign(state, { combo: 3, bestCombo: 3, movesSinceClear: misses });
    const result = placePiece(state, 0, 3, 4)!;
    expect(result.state).toMatchObject({
      combo: 4,
      bestCombo: 4,
      movesSinceClear: 0,
    });
    expect(result.points).toBe(261);
  });

  it("resets after the third miss and starts the next clear at one", () => {
    let state = fixture();
    Object.assign(state, { combo: 4, bestCombo: 4 });
    for (let i = 0; i < 3; i++) {
      state = placePiece(state, i, 0, i)!.state;
      expect(state.combo).toBe(i === 2 ? 0 : 4);
      expect(state.movesSinceClear).toBe(i + 1);
    }
    state = {
      ...cross(),
      combo: state.combo,
      bestCombo: state.bestCombo,
      movesSinceClear: state.movesSinceClear,
    };
    const result = placePiece(state, 0, 3, 4)!;
    expect(result.state).toMatchObject({ combo: 1, bestCombo: 4 });
  });

  it("caps missed-move counter at three", () => {
    const state = { ...fixture(), movesSinceClear: 3 };
    expect(placePiece(state, 0, 0, 0)!.state.movesSinceClear).toBe(3);
  });

  it("accepts deeply frozen input, allocating changed board and tray", () => {
    const state = cross();
    const before = clone(state);
    freeze(state);
    const result = placePiece(state, 0, 3, 4)!;
    expect(state).toEqual(before);
    expect(result.state).not.toBe(state);
    expect(result.state.board).not.toBe(state.board);
    expect(result.state.tray).not.toBe(state.tray);
    result.state.board.forEach((row, index) =>
      expect(row).not.toBe(state.board[index]),
    );
  });

  it.each([-1, 3, 0.5, NaN])("rejects invalid tray index %s", (index) => {
    expect(placePiece(fixture(), index, 0, 0)).toBeNull();
  });

  it("rejects used slots, collisions, and moves after game over without mutation", () => {
    const state = fixture();
    state.tray[0] = null;
    state.board[0]![0] = 1;
    const before = clone(state);
    expect(placePiece(state, 0, 1, 1)).toBeNull();
    expect(placePiece(state, 1, 0, 0)).toBeNull();
    expect(placePiece({ ...state, over: true }, 1, 1, 1)).toBeNull();
    expect(state).toEqual(before);
  });
});

describe("deterministic dealing and game over", () => {
  it("redeals only when every slot is consumed, without adapting to history", () => {
    const first = fixture();
    const second = fixture();
    Object.assign(second, {
      score: 900,
      combo: 5,
      bestCombo: 5,
      moves: 20,
      lines: 40,
    });
    second.board[7]![7] = 1;
    let a = first;
    let b = second;
    for (const index of [2, 0, 1]) {
      a = placePiece(a, index, 0, index)!.state;
      b = placePiece(b, index, 4, index)!.state;
      expect(a.tray).toEqual(b.tray);
      expect(a.rng).toBe(b.rng);
      expect(a.round).toBe(index === 1 ? 2 : 1);
      if (index !== 1) expect(a.rng).toBe(first.rng);
    }
    expect(a.tray.every(Boolean)).toBe(true);
    expect(a.rng).not.toBe(first.rng);
    expect(a.tray.map((p) => p!.id)).toEqual(["2-0", "2-1", "2-2"]);
  });

  it("replays legal placements and round generation identically over many moves", () => {
    let state = newGame(99);
    let replay = newGame(99);
    for (let move = 0; move < 100 && !state.over; move++) {
      let played = false;
      for (let slot = 0; slot < 3 && !played; slot++) {
        for (let row = 0; row < 8 && !played; row++) {
          for (let col = 0; col < 8 && !played; col++) {
            const result = placePiece(state, slot, row, col);
            if (!result) continue;
            const other = placePiece(replay, slot, row, col)!;
            expect(result).toEqual(other);
            state = result.state;
            replay = other.state;
            expect(validateGameState(state)).toBe(true);
            played = true;
          }
        }
      }
      expect(played).toBe(true);
    }
    expect(state.moves).toBeGreaterThan(3);
  });

  it("ends immediately when the remaining pieces cannot fit, even with empty cells", () => {
    const state = fixture(
      Array.from({ length: 8 }, (_, row) =>
        Array.from({ length: 8 }, (_, col) => ((row + col) % 2 ? 0 : 1)),
      ),
    );
    state.tray = [mono(), { ...mono("b"), shape: [[1, 1]] }, null];
    const result = placePiece(state, 0, 0, 1)!;
    expect(result.state.over).toBe(true);
    expect(result.lineCount).toBe(0);
    expect(validateGameState(result.state)).toBe(true);
  });

  it("checks the newly dealt tray, not the empty consumed tray", () => {
    const state = fixture();
    state.tray = [null, mono(), null];
    const result = placePiece(state, 1, 0, 0)!;
    expect(result.state.round).toBe(2);
    expect(result.state.over).toBe(false);
  });
});

describe("persisted state validation", () => {
  it("accepts JSON round trips without modifying their contents", () => {
    const state = clone(newGame(123));
    const before = clone(state);
    expect(validateGameState(state)).toBe(true);
    expect(state).toEqual(before);
  });

  it.each([null, undefined, 1, "state", [], {}, { board: [] }])(
    "rejects nonstates: %j",
    (value) => {
      expect(validateGameState(value)).toBe(false);
    },
  );

  it.each([
    ["score", -1],
    ["score", Infinity],
    ["score", 1e12 + 1],
    ["score", 1.5],
    ["moves", 1e9 + 1],
    ["lines", -1],
    ["round", 0],
    ["round", 1e9 + 1],
    ["combo", -1],
    ["bestCombo", NaN],
    ["movesSinceClear", 4],
    ["seed", -1],
    ["seed", 4294967296],
    ["rng", 1.2],
    ["rng", 4294967296],
    ["over", "false"],
  ])("rejects invalid %s = %s", (key, value) => {
    expect(validateGameState({ ...newGame(1), [key]: value })).toBe(false);
  });

  it("rejects contradictory combo or game-over state", () => {
    expect(validateGameState({ ...newGame(1), combo: 2, bestCombo: 1 })).toBe(
      false,
    );
    expect(
      validateGameState({
        ...newGame(1),
        combo: 1,
        bestCombo: 1,
        movesSinceClear: 3,
      }),
    ).toBe(false);
    expect(validateGameState({ ...newGame(1), over: true })).toBe(false);
  });

  it("bounds board dimensions and cell values, including sparse arrays", () => {
    for (const board of [
      [],
      Array(8),
      [...empty(), Array(8).fill(0)],
      empty().map(() => []),
      empty().map(() => Array(8)),
      empty().map(() => Array(8).fill(8)),
      empty().map(() => Array(8).fill(-1)),
      empty().map(() => Array(8).fill(0.5)),
    ]) {
      expect(validateGameState({ ...newGame(1), board })).toBe(false);
    }
  });

  it("rejects malformed or unbounded tray entries and shape matrices", () => {
    const invalidPieces = [
      undefined,
      {},
      { ...mono(), id: "" },
      { ...mono(), id: "a".repeat(129) },
      { ...mono(), color: 0 },
      { ...mono(), color: 8 },
      { ...mono(), color: 1.5 },
      ...[
        [],
        [[]],
        [[0]],
        [[2]],
        [[1], [1, 1]],
        Array(2),
        [Array(2)],
        [
          [0, 0],
          [1, 1],
        ],
        [
          [0, 1],
          [0, 1],
        ],
        Array.from({ length: 6 }, () => [1]),
        [Array(6).fill(1)],
      ].map((shape) => ({ ...mono(), shape })),
    ];
    for (const piece of invalidPieces) {
      expect(
        validateGameState({ ...newGame(1), tray: [piece, null, null] }),
      ).toBe(false);
    }
    for (const tray of [
      [],
      Array(3),
      [null, null, null],
      [mono(), mono(), null],
      [mono()],
    ]) {
      expect(validateGameState({ ...newGame(1), tray })).toBe(false);
    }
  });
});
