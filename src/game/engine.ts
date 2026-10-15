export type Cell = number;
export type Board = Cell[][];
export type Piece = { id: string; shape: number[][]; color: number };
export type GameState = {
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

function deal(rng: number, round: number): { rng: number; tray: Piece[] } {
  const tray: Piece[] = [];
  for (let slot = 0; slot < 3; slot++) {
    const shapeDraw = random(rng);
    const colorDraw = random(shapeDraw.rng);
    rng = colorDraw.rng;
    tray.push({
      id: `${round}-${slot}`,
      shape: SHAPES[Math.floor(shapeDraw.value * SHAPES.length)]!.map((row) => [
        ...row,
      ]),
      color: 1 + Math.floor(colorDraw.value * 7),
    });
  }
  return { rng, tray };
}

export function newGame(seed: number): GameState {
  const normalizedSeed = seed >>> 0;
  const first = deal(normalizedSeed, 1);
  return {
    board: Array.from({ length: BOARD_SIZE }, () =>
      Array<number>(BOARD_SIZE).fill(0),
    ),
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
  if (tray.every((item) => item === null)) {
    round++;
    const next = deal(rng, round);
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
    over: !hasMoves(board, tray),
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
    state.tray.every((piece) => piece === null)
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
    !hasMoves(state.board as Board, state.tray as (Piece | null)[])
  );
}
