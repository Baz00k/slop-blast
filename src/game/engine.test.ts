import { describe, expect, it } from "vitest";
import {
  RULES_VERSION,
  RULES_VERSIONS,
  SHAPES,
  SHAPES_V4,
  canPlace,
  hasMoves,
  newGame,
  placePiece,
  previewLines,
  solveTray,
  validateGameState,
  type Board,
  type GameState,
  type Piece,
  type RulesVersion,
} from "./engine";

const mono = (id = "test"): Piece => ({ id, color: 4, shape: [[1]] });
const empty = (): Board =>
  Array.from({ length: 8 }, () => Array<number>(8).fill(0));
const fixture = (
  board = empty(),
  rulesVersion: RulesVersion = RULES_VERSION,
): GameState => ({
  ...newGame(42, rulesVersion),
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
      rulesVersion: 4,
    });
    expect(validateGameState(state)).toBe(true);
  });

  it("contains unique normalized fixed orientations and the expected families", () => {
    expect(new Set(SHAPES_V4.map((shape) => JSON.stringify(shape))).size).toBe(
      SHAPES_V4.length,
    );
    for (const shape of SHAPES_V4) {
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
    // Rules 4 adds two diagonals and the big corner; rules 3 stays frozen.
    expect(SHAPES_V4.slice(0, SHAPES.length)).toEqual(SHAPES);
    expect(SHAPES_V4).toHaveLength(SHAPES.length + 8);
    expect(SHAPES_V4).toContainEqual([
      [0, 1],
      [1, 0],
    ]);
    expect(SHAPES_V4).toContainEqual([
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]);
    expect(SHAPES_V4).toContainEqual([
      [1, 1, 1],
      [0, 0, 1],
      [0, 0, 1],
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
  it("only refills after every slot is consumed and ignores score history", () => {
    const first = fixture();
    const second = fixture();
    Object.assign(second, {
      score: 900,
      combo: 5,
      bestCombo: 5,
      moves: 20,
      lines: 40,
    });
    let a = first;
    let b = second;
    for (const index of [2, 0, 1]) {
      a = placePiece(a, index, 0, index)!.state;
      b = placePiece(b, index, 0, index)!.state;
      expect(a.tray).toEqual(b.tray);
      expect(a.rng).toBe(b.rng);
      expect(a.round).toBe(index === 1 ? 2 : 1);
      if (index !== 1) expect(a.rng).toBe(first.rng);
    }
    expect(a.tray.every(Boolean)).toBe(true);
    expect(a.rng).not.toBe(first.rng);
    expect(a.tray.map((p) => p!.id)).toEqual(["2-0", "2-1", "2-2"]);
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

/** Refill onto a requested stable, nonempty board using the normal public move. */
function refill(
  board: Board,
  seed: number,
  rulesVersion: RulesVersion = RULES_VERSION,
  round = 1,
): GameState {
  const state = { ...fixture(clone(board), rulesVersion), round };
  const row = board.findIndex((cells) => cells.some(Boolean));
  const col = board[row]!.findIndex(Boolean);
  state.board[row]![col] = 0;
  state.tray = [{ ...mono(), color: board[row]![col]! || 1 }, null, null];
  state.rng = seed >>> 0;
  return placePiece(state, 0, row, col)!.state;
}

function verifyWitness(state: GameState): void {
  const before = clone(state);
  const witness = solveTray(state.board, state.tray);
  expect(witness).not.toBeNull();
  expect(witness).toHaveLength(state.tray.filter(Boolean).length);
  expect(new Set(witness!.map((move) => move.index)).size).toBe(
    witness!.length,
  );
  let replay = state;
  for (const move of witness!) {
    expect(
      canPlace(replay.board, replay.tray[move.index]!, move.row, move.col),
    ).toBe(true);
    const result = placePiece(replay, move.index, move.row, move.col);
    expect(result).not.toBeNull();
    replay = result!.state;
  }
  expect(state).toEqual(before);
}

describe("fair dealing and exact tray proofs", () => {
  it("rules 3 samples the weighted full catalogue without the legal-placement small-piece bias", () => {
    const counts = new Map<string, number>();
    let totalCells = 0;
    for (let seed = 0; seed < 1200; seed++) {
      for (const piece of newGame(seed, 3).tray) {
        const key = JSON.stringify(piece!.shape);
        counts.set(key, (counts.get(key) ?? 0) + 1);
        totalCells += piece!.shape.flat().filter(Boolean).length;
      }
    }
    expect(counts.size).toBe(SHAPES.length);
    expect(totalCells / 3600).toBeGreaterThan(4);
    expect(
      counts.get(JSON.stringify(Array.from({ length: 3 }, () => [1, 1, 1])))!,
    ).toBeGreaterThan(100);
    expect(counts.get("[[1]]")!).toBeLessThan(60);
  });
  it("finds a non-slot-order witness requiring simultaneous intersecting clears", () => {
    const board = Array.from({ length: 8 }, (_, r) =>
      Array.from({ length: 8 }, (_, c) => (r === c ? 0 : 1)),
    );
    const state = fixture(board);
    state.tray = [
      { ...mono("horizontal"), shape: [[1, 1, 1, 1, 1]] },
      { ...mono("vertical"), shape: [[1], [1], [1], [1], [1]] },
      mono("clear"),
    ];
    expect(hasMoves(board, state.tray.slice(0, 2))).toBe(false);
    const witness = solveTray(board, state.tray)!;
    expect(witness[0]!.index).toBe(2);
    const first = witness[0]!;
    expect(
      placePiece(state, first.index, first.row, first.col)!.lineCount,
    ).toBe(2);
    verifyWitness(state);
  });

  it("returns null for individually legal but jointly impossible pieces, handles holes and used slots", () => {
    const large = {
      ...mono(),
      shape: Array.from({ length: 5 }, () => Array<number>(5).fill(1)),
    };
    expect(canPlace(empty(), large, 0, 0)).toBe(true);
    // One 5x5 square leaves no room for another and cannot clear a line.
    expect(
      solveTray(empty(), [large, { ...large, id: "other" }, null]),
    ).toBeNull();
    const board = Array.from({ length: 8 }, (_, r) =>
      Array.from({ length: 8 }, (_, c) => (r + c) % 2),
    );
    const impossible = { ...mono(), shape: [[1, 1]] };
    expect(solveTray(board, [impossible, null, mono("b")])).toBeNull();
    expect(solveTray(empty(), [null, null, null])).toEqual([]);
    const hole = {
      ...mono(),
      shape: [
        [1, 0],
        [1, 1],
      ],
    };
    const state = fixture();
    state.board[0]![1] = 3;
    state.tray = [null, hole, mono("last")];
    verifyWitness(state);
  });

  it.each(RULES_VERSIONS)(
    "rules %s guarantees all three pieces across randomized densities and adversarial stable boards",
    (rulesVersion) => {
      let cursor = 0x12345678;
      const next = () => {
        cursor = (Math.imul(cursor, 1664525) + 1013904223) >>> 0;
        return cursor / 4294967296;
      };
      for (let sample = 0; sample < 600; sample++) {
        const density = (sample % 10) / 10;
        const board = Array.from({ length: 8 }, (_, r) =>
          Array.from({ length: 8 }, (_, c) =>
            r === c ? 0 : next() < density ? 1 + Math.floor(next() * 7) : 0,
          ),
        );
        board[0]![1] = 1;
        const state = refill(board, cursor, rulesVersion);
        expect(state.board).toEqual(board);
        expect(state.over).toBe(false);
        expect(validateGameState(state)).toBe(true);
        verifyWitness(state);
      }
      for (let seed = 0; seed < 60; seed++) {
        verifyWitness(newGame(seed, rulesVersion));
        for (const board of [
          Array.from({ length: 8 }, (_, r) =>
            Array.from({ length: 8 }, (_, c) => +(r !== c)),
          ),
          Array.from({ length: 8 }, (_, r) =>
            Array.from({ length: 8 }, (_, c) => (r + c) % 2),
          ),
        ])
          verifyWitness(refill(board, seed, rulesVersion));
      }
    },
  );

  it("ignores score/history/colors when dealing, but can vary with board occupancy", () => {
    const board = Array.from({ length: 8 }, (_, r) =>
      Array.from({ length: 8 }, (_, c) => +(r !== c)),
    );
    const state = fixture(board);
    state.board[0]![1] = 0;
    state.tray = [mono(), null, null];
    const changed = clone(state);
    Object.assign(changed, {
      score: 99999,
      moves: 99,
      lines: 123,
      combo: 7,
      bestCombo: 9,
    });
    changed.board = changed.board.map((row) =>
      row.map((cell) => (cell ? 7 : 0)),
    );
    freeze(state);
    const a = placePiece(state, 0, 0, 1)!.state;
    const b = placePiece(changed, 0, 0, 1)!.state;
    expect(a.tray).toEqual(b.tray);
    expect(a.rng).toBe(b.rng);
    const sparse = empty();
    sparse[0]![1] = 1;
    expect(refill(board, 42).tray).not.toEqual(refill(sparse, 42).tray);
  });

  it("keeps 300 successive witnessed rounds alive without false terminal refills", () => {
    let state = newGame(875);
    for (let round = 1; round <= 300; round++) {
      expect(state.round).toBe(round);
      expect(state.over).toBe(false);
      const witness = solveTray(state.board, state.tray)!;
      expect(witness).toHaveLength(3);
      for (const { index, row, col } of witness)
        state = placePiece(state, index, row, col)!.state;
    }
  });

  it("benchmarks bounded constructive refills and exact adversarial solves", () => {
    const board = Array.from({ length: 8 }, (_, r) =>
      Array.from({ length: 8 }, (_, c) => +(r !== c)),
    );
    const started = performance.now();
    for (let seed = 0; seed < 1000; seed++) {
      const state = refill(board, seed);
      if (!solveTray(state.board, state.tray)) throw new Error("Unfair tray");
    }
    const elapsed = performance.now() - started;
    console.info(
      `Fair engine: 1000 dense-board refills + exact solves in ${elapsed.toFixed(1)}ms`,
    );
    // Generous CI regression ceiling, not a device-specific latency promise.
    expect(elapsed).toBeLessThan(5000);
  });

  it("reports common-board refill p95 with a conservative 6x CPU cost estimate", () => {
    const durations: number[] = [];
    for (let sample = 0; sample < 1000; sample++) {
      const board = Array.from({ length: 8 }, (_, r) =>
        Array.from({ length: 8 }, (_, c) =>
          r === c
            ? 0
            : +((r * 17 + c * 31 + sample * 13) % 100 < (sample % 5) * 18),
        ),
      );
      board[0]![1] = 1;
      const started = performance.now();
      refill(board, sample);
      if (sample >= 100) durations.push(performance.now() - started);
    }
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.floor(durations.length * 0.95)]!;
    console.info(
      `Refill p95 ${p95.toFixed(3)}ms; 6x cost estimate ${(p95 * 6).toFixed(3)}ms (not browser CPU throttling)`,
    );
    // Broad CI ceiling; report the 16ms device target rather than making flaky promises.
    expect(p95).toBeLessThan(16);
  });

  // Ranked runs replay from (seed, rules version, moves): any change to a
  // version's dealing must ship as a new rules version, never edit these.
  it.each([
    [3, 0, "d1217885"],
    [3, 42, "8198910b"],
    [3, 0xffffffff, "ac4134c5"],
    [4, 0, "e5b07c49"],
    [4, 42, "aec40661"],
    [4, 0xffffffff, "7a4a7beb"],
  ] as const)(
    "rules %s seed %s replays its golden witnessed game",
    (rulesVersion, seed, expected) => {
      let state = newGame(seed, rulesVersion);
      let hash = 0x811c9dc5;
      const mix = (text: string) => {
        for (let i = 0; i < text.length; i++)
          hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
      };
      for (let round = 0; round < 60 && !state.over; round++) {
        mix(JSON.stringify(state.tray));
        for (const { index, row, col } of solveTray(state.board, state.tray)!)
          state = placePiece(state, index, row, col)!.state;
      }
      mix(String(state.score));
      expect(hash.toString(16).padStart(8, "0")).toBe(expected);
    },
  );
});

/** Rows filled from column 3 rightwards: a 3-wide piece completes them all. */
function primed(rows: number[]): Board {
  return empty().map((cells, r) =>
    cells.map((_, c) => +(rows.includes(r) && c >= 3)),
  );
}

/** The most lines, and whether an all clear, any single tray piece offers now. */
function bestOffer(state: GameState): { lines: number; allClear: boolean } {
  let lines = 0;
  let allClear = false;
  for (const piece of state.tray)
    for (let row = 0; row < 8; row++)
      for (let col = 0; col < 8; col++) {
        if (!canPlace(state.board, piece!, row, col)) continue;
        const { rows, cols } = previewLines(state.board, piece!, row, col);
        lines = Math.max(lines, rows.length + cols.length);
        allClear ||= state.board.every((cells, r) =>
          cells.every(
            (cell, c) =>
              rows.includes(r) ||
              cols.includes(c) ||
              (!cell && !piece!.shape[r - row]?.[c - col]),
          ),
        );
      }
  return { lines, allClear };
}

function rate(
  board: Board,
  rulesVersion: RulesVersion,
  hit: (offer: { lines: number; allClear: boolean }) => boolean,
  round = 1,
): number {
  let hits = 0;
  for (let seed = 0; seed < 200; seed++)
    if (hit(bestOffer(refill(board, seed, rulesVersion, round)))) hits++;
  return hits / 200;
}

describe("rewarding v4 trays", () => {
  it("offers the multi-line clears and all clears a board sets up, easing off in long games and sometimes withholding relief", () => {
    const multi = (offer: { lines: number }) => offer.lines >= 2;
    const allClear = (offer: { allClear: boolean }) => offer.allClear;
    const early = rate(primed([6, 7]), 4, multi);
    const late = rate(primed([6, 7]), 4, multi, 400);
    expect(early).toBeGreaterThan(0.9);
    expect(late).toBeGreaterThan(0.6);
    expect(late).toBeLessThan(early);
    expect(rate(primed([6, 7]), 3, multi)).toBeLessThan(0.4);
    expect(rate(primed([7]), 4, allClear)).toBeGreaterThan(0.6);
    expect(rate(primed([7]), 3, allClear)).toBeLessThan(0.15);
    const dry = (offer: { lines: number }) => !offer.lines;
    expect(rate(primed([0, 1, 2, 3, 4, 5]), 4, dry)).toBeGreaterThan(0.05);
  });

  it("deals larger chunks than rules 3 across its whole catalogue, keeping diagonals rare", () => {
    const deal = (rulesVersion: RulesVersion) => {
      let cells = 0;
      let diagonals = 0;
      const shapes = new Set<string>();
      for (let seed = 0; seed < 1000; seed++)
        for (const piece of newGame(seed, rulesVersion).tray) {
          const shape = piece!.shape;
          const count = shape.flat().filter(Boolean).length;
          cells += count;
          if (
            shape.length > 1 &&
            count === shape.length &&
            count === shape[0]!.length
          )
            diagonals++;
          shapes.add(JSON.stringify(shape));
        }
      return { cells: cells / 3000, diagonals: diagonals / 3000, shapes };
    };
    const v4 = deal(4);
    const v3 = deal(3);
    expect(v4.cells).toBeGreaterThan(v3.cells + 0.4);
    expect(v4.shapes.size).toBe(SHAPES_V4.length);
    expect(v4.diagonals).toBeGreaterThan(0);
    expect(v4.diagonals).toBeLessThan(0.03);
    expect(v3.shapes).toEqual(
      new Set(SHAPES.map((shape) => JSON.stringify(shape))),
    );
  });
});

describe("persisted state validation", () => {
  it.each([undefined, null, {}, { lines: 2, moves: 3 }])(
    "rejects obsolete finite Daily goal properties: %j",
    (goal) => {
      const state = { ...newGame(123), goal };
      expect(validateGameState(state)).toBe(false);
      expect(state).toEqual({ ...newGame(123), goal });
    },
  );

  it.each([undefined, 1, 2])(
    "rejects obsolete rules version %s without migrating",
    (rulesVersion) => {
      const state = clone({ ...newGame(123), rulesVersion });
      const before = clone(state);
      expect(validateGameState(state)).toBe(false);
      expect(state).toEqual(before);
    },
  );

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
    ["rulesVersion", 0],
    ["rulesVersion", 5],
    ["rulesVersion", null],
    ["rulesVersion", "2"],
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
