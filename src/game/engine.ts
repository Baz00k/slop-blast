export type Cell = number;
export type Board = Cell[][];
export type Piece = { id: string; shape: number[][]; color: number };
export type GameState = {
  rulesVersion: 3;
  /** Finite puzzle objective, measured from the puzzle's zeroed counters. */
  goal?: { lines: number; moves: number };
  board: Board;
  tray: (Piece | null)[];
  score: number;
  bestCombo: number;
  combo: number;
  movesSinceClear: number;
  moves: number;
  lines: number;
  seed: number;
  rng: number;
  round: number;
  over: boolean;
};
export type PlacementResult = {
  state: GameState;
  cleared: [number, number][];
  lineCount: number;
  points: number;
  allClear: boolean;
};

export const BOARD_SIZE = 8;

function rotations(shape: number[][]): number[][][] {
  const result: number[][][] = [];
  let current = shape;
  for (let i = 0; i < 4; i++) {
    if (
      !result.some((item) => JSON.stringify(item) === JSON.stringify(current))
    ) {
      result.push(current);
    }
    current = current[0]!.map((_, col) =>
      current.map((row) => row[col]!).reverse(),
    );
  }
  return result;
}

/** Fixed orientations, with no empty border rows or columns. */
export const SHAPES: number[][][] = [
  [[1]],
  ...[2, 3, 4, 5].flatMap((length) => [
    [Array<number>(length).fill(1)],
    Array.from({ length }, () => [1]),
  ]),
  [
    [1, 1],
    [1, 1],
  ],
  [
    [1, 1, 1],
    [1, 1, 1],
    [1, 1, 1],
  ],
  ...rotations([
    [1, 0],
    [1, 1],
  ]),
  ...rotations([
    [1, 0],
    [1, 0],
    [1, 1],
  ]),
  ...rotations([
    [0, 1],
    [0, 1],
    [1, 1],
  ]),
  ...rotations([
    [1, 1, 1],
    [0, 1, 0],
  ]),
  ...rotations([
    [0, 1, 1],
    [1, 1, 0],
  ]),
  ...rotations([
    [1, 1, 0],
    [0, 1, 1],
  ]),
  ...rotations([
    [1, 1, 1],
    [1, 1, 1],
  ]),
];

// Mulberry32: both the seed and the serializable PRNG cursor are uint32s.
function random(rng: number): { rng: number; value: number } {
  const next = (rng + 0x6d2b79f5) >>> 0;
  let value = next;
  value = Math.imul(value ^ (value >>> 15), value | 1);
  value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
  return { rng: next, value: ((value ^ (value >>> 14)) >>> 0) / 4294967296 };
}

// Two uint32 words avoid BigInt allocations in the bounded three-piece search.
type Bits = { low: number; high: number };
type MaskPlacement = Bits & { row: number; col: number };
export type TrayPlacement = { index: number; row: number; col: number };

function boardBits(board: Board): Bits {
  let low = 0;
  let high = 0;
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      if (!board[r]![c]) continue;
      const bit = r * BOARD_SIZE + c;
      if (bit < 32) low |= 1 << bit;
      else high |= 1 << (bit - 32);
    }
  }
  return { low, high };
}

function shapePlacements(shape: number[][]): MaskPlacement[] {
  const placements: MaskPlacement[] = [];
  for (let row = 0; row <= BOARD_SIZE - shape.length; row++) {
    for (let col = 0; col <= BOARD_SIZE - shape[0]!.length; col++) {
      let low = 0;
      let high = 0;
      shape.forEach((cells, r) =>
        cells.forEach((cell, c) => {
          if (!cell) return;
          const bit = (row + r) * BOARD_SIZE + col + c;
          if (bit < 32) low |= 1 << bit;
          else high |= 1 << (bit - 32);
        }),
      );
      placements.push({ low, high, row, col });
    }
  }
  return placements;
}

const CATALOGUE_PLACEMENTS = SHAPES.map(shapePlacements);
const LINE_MASKS: Bits[] = Array.from({ length: 16 }, (_, index) =>
  boardBits(
    Array.from({ length: 8 }, (_, r) =>
      Array.from(
        { length: 8 },
        (_, c) => +(index < 8 ? r === index : c === index - 8),
      ),
    ),
  ),
);

function fits(board: Bits, placement: Bits): boolean {
  return !(board.low & placement.low) && !(board.high & placement.high);
}

function placeAndClear(board: Bits, placement: Bits): Bits {
  const low = board.low | placement.low;
  const high = board.high | placement.high;
  let clearLow = 0;
  let clearHigh = 0;
  // Detect every full line before removing any, including intersecting lines.
  for (const line of LINE_MASKS) {
    if ((low & line.low) === line.low && (high & line.high) === line.high) {
      clearLow |= line.low;
      clearHigh |= line.high;
    }
  }
  return { low: low & ~clearLow, high: high & ~clearHigh };
}

/** Exact proof search for at most three fixed-orientation pieces; null slots are used. */
export function solveTray(
  board: Board,
  tray: (Piece | null)[],
): TrayPlacement[] | null {
  return searchTray(boardBits(board), tray, Infinity);
}

/** A budget may reject a candidate, but can never accept an incomplete proof. */
function searchTray(
  initial: Bits,
  tray: (Piece | null)[],
  budget: number,
): TrayPlacement[] | null {
  if (tray.length > 3) return null;
  const placements = tray.map((piece) =>
    piece ? shapePlacements(piece.shape) : [],
  );
  const keys = tray.map((piece) => JSON.stringify(piece?.shape));
  const remaining = tray.reduce(
    (mask, piece, index) => (piece ? mask | (1 << index) : mask),
    0,
  );
  function search(board: Bits, remaining: number): TrayPlacement[] | null {
    if (!remaining) return [];
    const tried = new Set<string>();
    for (let index = 0; index < tray.length; index++) {
      if (!(remaining & (1 << index)) || tried.has(keys[index]!)) continue;
      tried.add(keys[index]!);
      const rest = remaining & ~(1 << index);
      for (const placement of placements[index]!) {
        if (--budget < 0) return null;
        if (!fits(board, placement)) continue;
        const tail = rest ? search(placeAndClear(board, placement), rest) : [];
        if (tail)
          return [{ index, row: placement.row, col: placement.col }, ...tail];
      }
    }
    return null;
  }
  return search(initial, remaining);
}

// Catalogue weights are per fixed orientation, not per available placement.
// Large blocks remain in the proposal distribution even on crowded boards.
const SHAPE_WEIGHTS = SHAPES.map((shape) => {
  const cells = shape.flat().filter(Boolean).length;
  return cells === 1
    ? 0.25
    : cells === 2
      ? 0.5
      : cells === 3
        ? 0.8
        : cells >= 6
          ? 2
          : 1;
});
function weightedIndex(indices: number[], value: number): number {
  let remaining =
    value * indices.reduce((sum, index) => sum + SHAPE_WEIGHTS[index]!, 0);
  for (const index of indices) {
    remaining -= SHAPE_WEIGHTS[index]!;
    if (remaining < 0) return index;
  }
  return indices[indices.length - 1]!;
}
const SHAPE_INDICES = SHAPES.map((_, index) => index);

/** V3 proposes entire weighted triples, accepting only complete solver witnesses.
 * Six deterministic, work-bounded attempts precede a constructive fallback.
 * No score/history targeting, wall-clock cutoff, or whole-game survival claim.
 * In the fallback three simulated placements form a witness, even through clears.
 * A stable board has an empty cell; any legal placement leaves a stable nonfull
 * board after clearing, so the mono guarantees the next step always exists.
 * The same seed AND moves replay identically, not a board-independent sequence.
 */
function fairDeal(
  board: Board,
  rng: number,
  round: number,
): { rng: number; tray: Piece[] } {
  let working = boardBits(board);
  const shapes: number[][][] = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    const proposal = Array.from({ length: 3 }, (_, slot) => {
      const draw = random(rng);
      rng = draw.rng;
      return {
        id: `${round}-${slot}`,
        color: 1,
        shape: SHAPES[weightedIndex(SHAPE_INDICES, draw.value)]!,
      };
    });
    if (searchTray(working, proposal, 1500)) {
      shapes.push(...proposal.map((piece) => piece.shape));
      break;
    }
  }
  for (let slot = shapes.length; slot < 3; slot++) {
    const candidates = CATALOGUE_PLACEMENTS.map((placements, index) => ({
      index,
      placements: placements.filter((placement) => fits(working, placement)),
    })).filter((candidate) => candidate.placements.length);
    // Unreachable on engine-produced (simultaneously cleared) boards.
    if (!candidates.length) throw new Error("Cannot deal on a full board");
    const shapeDraw = random(rng);
    const placementDraw = random(shapeDraw.rng);
    rng = placementDraw.rng;
    const index = weightedIndex(
      candidates.map((candidate) => candidate.index),
      shapeDraw.value,
    );
    const candidate = candidates.find(
      (candidate) => candidate.index === index,
    )!;
    const placement =
      candidate.placements[
        Math.floor(placementDraw.value * candidate.placements.length)
      ]!;
    shapes.push(SHAPES[candidate.index]!);
    working = placeAndClear(working, placement);
  }
  // Hide the construction order without changing its guaranteed existence.
  for (let i = shapes.length - 1; i > 0; i--) {
    const draw = random(rng);
    rng = draw.rng;
    const j = Math.floor(draw.value * (i + 1));
    [shapes[i], shapes[j]] = [shapes[j]!, shapes[i]!];
  }
  const tray = shapes.map((shape, slot) => {
    const draw = random(rng);
    rng = draw.rng;
    return {
      id: `${round}-${slot}`,
      shape: shape.map((row) => [...row]),
      color: 1 + Math.floor(draw.value * 7),
    };
  });
  return { rng, tray };
}

export function newGame(seed: number): GameState {
  const normalizedSeed = seed >>> 0;
  const board = Array.from({ length: BOARD_SIZE }, () =>
    Array<number>(BOARD_SIZE).fill(0),
  );
  const first = fairDeal(board, normalizedSeed, 1);
  return {
    rulesVersion: 3,
    board,
    tray: first.tray,
    score: 0,
    bestCombo: 0,
    combo: 0,
    movesSinceClear: 0,
    moves: 0,
    lines: 0,
    seed: normalizedSeed,
    rng: first.rng,
    round: 1,
    over: false,
  };
}

export function canPlace(
  board: Board,
  piece: Piece,
  row: number,
  col: number,
): boolean {
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0)
    return false;
  const height = piece.shape.length;
  const width = piece.shape[0]?.length ?? 0;
  if (
    !height ||
    !width ||
    row + height > BOARD_SIZE ||
    col + width > BOARD_SIZE
  )
    return false;
  let occupied = false;
  for (let r = 0; r < height; r++) {
    if (piece.shape[r]!.length !== width) return false;
    for (let c = 0; c < width; c++) {
      if (piece.shape[r]![c]) {
        occupied = true;
        if (board[row + r]?.[col + c] !== 0) return false;
      }
    }
  }
  return occupied;
}

export function hasMoves(board: Board, tray: (Piece | null)[]): boolean {
  return tray.some(
    (piece) =>
      piece !== null &&
      board.some((_, row) =>
        Array.from({ length: BOARD_SIZE }, (_, col) =>
          canPlace(board, piece, row, col),
        ).some(Boolean),
      ),
  );
}

function goalReachedOrExhausted(
  state: Pick<GameState, "goal" | "lines" | "moves">,
): boolean {
  return (
    !!state.goal &&
    (state.lines >= state.goal.lines || state.moves >= state.goal.moves)
  );
}

function filledLines(board: Board): { rows: number[]; cols: number[] } {
  const rows: number[] = [];
  const cols: number[] = [];
  for (let i = 0; i < BOARD_SIZE; i++) {
    if (board[i]!.every((cell) => cell !== 0)) rows.push(i);
    if (board.every((row) => row[i] !== 0)) cols.push(i);
  }
  return { rows, cols };
}

function withPiece(
  board: Board,
  piece: Piece,
  row: number,
  col: number,
): Board {
  const copy = board.map((cells) => [...cells]);
  piece.shape.forEach((cells, r) =>
    cells.forEach((cell, c) => {
      if (cell) copy[row + r]![col + c] = piece.color;
    }),
  );
  return copy;
}

/** Invalid placements have no preview; coordinates always refer to the shape's top-left. */
export function previewLines(
  board: Board,
  piece: Piece,
  row: number,
  col: number,
): { rows: number[]; cols: number[] } {
  return canPlace(board, piece, row, col)
    ? filledLines(withPiece(board, piece, row, col))
    : { rows: [], cols: [] };
}

export function placePiece(
  state: GameState,
  trayIndex: number,
  row: number,
  col: number,
): PlacementResult | null {
  if (
    state.over ||
    !Number.isInteger(trayIndex) ||
    trayIndex < 0 ||
    trayIndex >= 3
  )
    return null;
  const piece = state.tray[trayIndex];
  if (!piece || !canPlace(state.board, piece, row, col)) return null;

  const board = withPiece(state.board, piece, row, col);
  const { rows, cols } = filledLines(board);
  const lineCount = rows.length + cols.length;
  const cleared: [number, number][] = [];
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      if (rows.includes(r) || cols.includes(c)) {
        cleared.push([r, c]);
        board[r]![c] = 0;
      }
    }
  }
  const movesSinceClear = lineCount
    ? 0
    : Math.min(3, state.movesSinceClear + 1);
  const combo = lineCount
    ? state.movesSinceClear < 3
      ? state.combo + 1
      : 1
    : movesSinceClear === 3
      ? 0
      : state.combo;
  const allClear = board.every((cells) => cells.every((cell) => cell === 0));
  const cells = piece.shape.reduce(
    (sum, cells) => sum + cells.filter(Boolean).length,
    0,
  );
  const points = cells + 10 * lineCount ** 2 * combo + (allClear ? 100 : 0);
  let tray = state.tray.map((item, index) =>
    index === trayIndex ? null : item,
  );
  let rng = state.rng;
  let round = state.round;
  if (!state.goal && tray.every((item) => item === null)) {
    round++;
    const next = fairDeal(board, rng, round);
    tray = next.tray;
    rng = next.rng;
  }
  const nextState: GameState = {
    ...state,
    board,
    tray,
    rng,
    round,
    score: state.score + points,
    combo,
    bestCombo: Math.max(state.bestCombo, combo),
    movesSinceClear,
    moves: state.moves + 1,
    lines: state.lines + lineCount,
    over:
      goalReachedOrExhausted({
        goal: state.goal,
        lines: state.lines + lineCount,
        moves: state.moves + 1,
      }) || !hasMoves(board, tray),
  };
  return { state: nextState, cleared, lineCount, points, allClear };
}

function integer(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

function validShape(value: unknown): value is number[][] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 5)
    return false;
  const width = Array.isArray(value[0]) ? value[0].length : 0;
  if (width < 1 || width > 5) return false;
  // Array.from also checks sparse array entries, which Array.every alone skips.
  const rows = Array.from(value);
  if (
    !rows.every(
      (row) =>
        Array.isArray(row) &&
        row.length === width &&
        Array.from(row).every((cell) => cell === 0 || cell === 1),
    )
  )
    return false;
  return (
    rows[0].some(Boolean) &&
    rows[rows.length - 1].some(Boolean) &&
    rows.some((row) => row[0] === 1) &&
    rows.some((row) => row[width - 1] === 1)
  );
}

/** Bounded persisted-data guard; rejects malformed/sparse arrays and invalid counters. */
export function validateGameState(value: unknown): value is GameState {
  if (!value || typeof value !== "object") return false;
  const state = value as Record<string, unknown>;
  if (state.rulesVersion !== 3) return false;
  if (state.goal !== undefined) {
    if (!state.goal || typeof state.goal !== "object") return false;
    const goal = state.goal as Record<string, unknown>;
    if (!integer(goal.lines, 1, 16) || !integer(goal.moves, 1, 3)) return false;
    if (!integer(state.moves, 0, goal.moves)) return false;
  }
  if (
    !Array.isArray(state.board) ||
    state.board.length !== BOARD_SIZE ||
    !Array.from(state.board).every(
      (row) =>
        Array.isArray(row) &&
        row.length === BOARD_SIZE &&
        Array.from(row).every((cell) => integer(cell, 0, 7)),
    )
  )
    return false;
  if (!Array.isArray(state.tray) || state.tray.length !== 3) return false;
  if (
    state.goal &&
    (state.round !== 1 ||
      state.tray.filter((piece) => piece === null).length !== state.moves)
  )
    return false;
  const ids = new Set<string>();
  if (
    !Array.from(state.tray).every((piece: unknown) => {
      if (piece === null) return true;
      if (!piece || typeof piece !== "object") return false;
      const p = piece as Record<string, unknown>;
      if (
        typeof p.id !== "string" ||
        p.id.length < 1 ||
        p.id.length > 128 ||
        ids.has(p.id) ||
        !integer(p.color, 1, 7) ||
        !validShape(p.shape)
      )
        return false;
      ids.add(p.id);
      return true;
    }) ||
    (!state.goal && state.tray.every((piece) => piece === null))
  )
    return false;
  if (
    !integer(state.score, 0, 1e12) ||
    !integer(state.moves, 0, 1e9) ||
    !integer(state.lines, 0, 1e9) ||
    !integer(state.round, 1, 1e9) ||
    !integer(state.combo, 0, 1e9) ||
    !integer(state.bestCombo, 0, 1e9) ||
    state.bestCombo < state.combo ||
    !integer(state.movesSinceClear, 0, 3) ||
    (state.movesSinceClear === 3 && state.combo !== 0) ||
    !integer(state.seed, 0, 0xffffffff) ||
    !integer(state.rng, 0, 0xffffffff) ||
    typeof state.over !== "boolean"
  )
    return false;
  return (
    state.over ===
    (goalReachedOrExhausted(value as GameState) ||
      !hasMoves(state.board as Board, state.tray as (Piece | null)[]))
  );
}
