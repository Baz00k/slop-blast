import {
  newGame,
  type Board,
  type GameState,
  type TrayPlacement,
} from "./engine";

export type DailyPuzzle = {
  game: GameState;
  targetLines: number;
  maxMoves: number;
  id: string;
  /** Ordered, executable proof of the objective, not merely tray solvability. */
  solution: TrayPlacement[];
};

export function puzzleStatus(game: GameState): {
  won: boolean;
  failed: boolean;
  movesLeft: number;
  linesLeft: number;
} {
  if (!game.goal)
    return { won: false, failed: false, movesLeft: 0, linesLeft: 0 };
  const won = game.lines >= game.goal.lines;
  return {
    won,
    failed: !won && game.over,
    movesLeft: Math.max(0, game.goal.moves - game.moves),
    linesLeft: Math.max(0, game.goal.lines - game.lines),
  };
}

type Template = {
  board: Board;
  shapes: number[][][];
  solution: TrayPlacement[];
  lines: number;
};
function template(index: number): Template {
  const board = Array.from({ length: 8 }, () => Array<number>(8).fill(0));
  if (index === 0) {
    // Three narrow, separated channels; each piece must complete a row.
    const shapes = [[[1, 1, 1]], [[1, 1]], [[1, 1, 1, 1]]];
    const solution = [
      { index: 0, row: 1, col: 2 },
      { index: 1, row: 4, col: 5 },
      { index: 2, row: 6, col: 1 },
    ];
    for (const move of solution) {
      board[move.row]!.fill(1);
      for (let c = 0; c < shapes[move.index]![0]!.length; c++)
        board[move.row]![move.col + c] = 0;
    }
    return { board, shapes, solution, lines: 3 };
  }
  if (index === 1) {
    // Assemble the horizontal arms before the keystone. Playing the mono first
    // clears the column prematurely and forfeits the two-line objective.
    for (let r = 0; r < 8; r++) if (r !== 3) board[r]![3] = 1;
    return {
      board,
      shapes: [[[1, 1, 1]], [[1, 1, 1, 1]], [[1]]],
      solution: [
        { index: 0, row: 3, col: 0 },
        { index: 1, row: 3, col: 4 },
        { index: 2, row: 3, col: 3 },
      ],
      lines: 2,
    };
  }
  // A packed three-row mask with a 3x3 cavity. The asymmetric L, square,
  // and keystone tile the cavity; simultaneous clears respect all shape holes.
  for (let r = 2; r < 5; r++) {
    board[r]!.fill(1);
    for (let c = 2; c < 5; c++) board[r]![c] = 0;
  }
  return {
    board,
    shapes: [
      [
        [1, 0],
        [1, 0],
        [1, 1],
      ],
      [
        [1, 1],
        [1, 1],
      ],
      [[1]],
    ],
    solution: [
      { index: 0, row: 2, col: 2 },
      { index: 1, row: 2, col: 3 },
      { index: 2, row: 4, col: 4 },
    ],
    lines: 3,
  };
}

/** Finite authored puzzles, selected and transformed deterministically by day seed.
 * The caller supplies its UTC-date seed; no clock or global randomness is read.
 */
export function createDailyPuzzle(seed: number): DailyPuzzle {
  const normalized = seed >>> 0;
  const variant = template(normalized % 3);
  const turns = Math.floor(normalized / 3) % 4;
  const mirror = Math.floor(normalized / 12) % 2 === 1;
  const transform = (r: number, c: number): [number, number] => {
    if (mirror) c = 7 - c;
    for (let turn = 0; turn < turns; turn++) [r, c] = [c, 7 - r];
    return [r, c];
  };
  const board = Array.from({ length: 8 }, () => Array<number>(8).fill(0));
  variant.board.forEach((row, r) =>
    row.forEach((cell, c) => {
      const [tr, tc] = transform(r, c);
      board[tr]![tc] = cell ? 1 + (normalized % 7) : 0;
    }),
  );
  const solution: TrayPlacement[] = [];
  const tray = variant.shapes.map((shape, index) => {
    const move = variant.solution[index]!;
    const cells: [number, number][] = [];
    shape.forEach((row, r) =>
      row.forEach((cell, c) => {
        if (cell) cells.push(transform(move.row + r, move.col + c));
      }),
    );
    const row = Math.min(...cells.map(([r]) => r));
    const col = Math.min(...cells.map(([, c]) => c));
    const transformed = Array.from(
      { length: Math.max(...cells.map(([r]) => r)) - row + 1 },
      () =>
        Array<number>(Math.max(...cells.map(([, c]) => c)) - col + 1).fill(0),
    );
    for (const [r, c] of cells) transformed[r - row]![c - col] = 1;
    solution.push({ index, row, col });
    return {
      id: `daily-${normalized}-${index}`,
      shape: transformed,
      color: 1 + ((normalized + index + 2) % 7),
    };
  });
  const game: GameState = {
    ...newGame(normalized),
    board,
    tray,
    goal: { lines: variant.lines, moves: 3 },
  };
  return {
    game,
    targetLines: variant.lines,
    maxMoves: 3,
    id: `daily-v3-${normalized}`,
    solution,
  };
}
