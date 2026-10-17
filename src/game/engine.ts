export type Cell = number;
export type Board = Cell[][];
export type Piece = { id: string; shape: number[][]; color: number };
/** 3 deals plain weighted trays; 4 deals reward-seeking trays. Both stay playable. */
export type RulesVersion = 3 | 4;
export const RULES_VERSION: RulesVersion = 4;
export const RULES_VERSIONS: readonly RulesVersion[] = [3, 4];
export type GameState = {
  rulesVersion: RulesVersion;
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

/** Rules 4 adds the diagonals and the big corner; rules 3 keeps `SHAPES` frozen. */
export const SHAPES_V4: number[][][] = [
  ...SHAPES,
  ...rotations([
    [1, 0],
    [0, 1],
  ]),
  ...rotations([
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ]),
  ...rotations([
    [1, 0, 0],
    [1, 0, 0],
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
 * Retained unchanged so games started under rules 3 replay and continue exactly.
 * Six deterministic, work-bounded attempts precede a constructive fallback.
 * No score/history targeting, wall-clock cutoff, or whole-game survival claim.
 * In the fallback three simulated placements form a witness, even through clears.
 * A stable board has an empty cell; any legal placement leaves a stable nonfull
 * board after clearing, so the mono guarantees the next step always exists.
 * The same seed AND moves replay identically, not a board-independent sequence.
 */
function dealV3(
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
  return finishTray(shapes, rng, round);
}

/** Hide the construction order without changing its guaranteed existence. */
function finishTray(
  shapes: number[][][],
  rng: number,
  round: number,
): { rng: number; tray: Piece[] } {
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

// V4 dealer boards are eight 8-bit row masks: bit c of rows[r] is cell (r, c).
// Values, weights and draws stay integral or exact IEEE arithmetic, so browsers
// and the server deal identically; never use transcendental Math functions here.
type Rows = number[];
type DealShape = {
  shape: number[][];
  rows: number[];
  height: number;
  width: number;
  cells: number;
  family: number;
  weight: number;
  hard: number;
  rare: boolean;
};
type Placement = { shape: DealShape; row: number; col: number };
type Option = Placement & { value: number; lines: number; fits: number };
/** plan: look one slot ahead for set-ups; feed: chase reward; hard: awkward
 * pieces that clear nothing yet; cold: plain draw. */
type Slot = "plan" | "feed" | "hard" | "cold";

const FULL_ROW = (1 << BOARD_SIZE) - 1;
const POPCOUNT = Uint8Array.from({ length: FULL_ROW + 1 }, (_, value) => {
  let count = 0;
  for (; value; value &= value - 1) count++;
  return count;
});

/** Tuned with seeded bot simulations; see the engine tests for the invariants. */
const DEAL = {
  // A clear of n lines is worth 60n + 90n², so multi-line clears dominate.
  line: 60,
  lineSquared: 90,
  allClear: 900,
  contact: 3,
  hole: 25,
  // Feed slots choose among options within `spread` of the best.
  spread: 180,
  repeatShape: 140,
  repeatFamily: 50,
  lookahead: 8,
  // Draw weights by cell count: cold favours large chunks over fragments,
  // hard favours bulky and awkward shapes.
  coldWeights: [0, 1, 2, 3, 5, 6, 10, 0, 0, 10],
  hardWeights: [0, 1, 1, 2, 6, 6, 8, 0, 0, 8],
  // Hard slots favour shapes with fewer than `tight` legal placements.
  tight: 24,
  // Diagonals, whose cells only touch at corners, are rare: a small draw
  // weight, a value penalty in feed slots and no part in sweeps. The big
  // corner has four orientations, so each is drawn less to keep it in line.
  rareWeight: 1,
  rarePenalty: 120,
  cornerWeight: 4,
  // Tension rises with board fill from `calm` to `crowded` cells.
  calm: 10,
  crowded: 36,
  // Boards this sparse may get a tray that can empty them.
  sweepFill: 22,
  sweepBeam: 6,
  // Odds in permille (the rest deal mixed trays) and per-cell value, eased
  // linearly from round 1 to `ramp`, then to `endgame`, then held. Calm
  // boards get set-up jackpots and hard trays; crowded ones get relief.
  ramp: 40,
  endgame: 200,
  early: {
    sweep: 950,
    jackpotCalm: 200,
    jackpotCrowded: 0,
    reliefCalm: 50,
    reliefCrowded: 500,
    hardCalm: 450,
    hardCrowded: 300,
    cell: 30,
  },
  mid: {
    sweep: 800,
    jackpotCalm: 150,
    jackpotCrowded: 0,
    reliefCalm: 30,
    reliefCrowded: 350,
    hardCalm: 600,
    hardCrowded: 450,
    cell: 34,
  },
  late: {
    sweep: 600,
    jackpotCalm: 80,
    jackpotCrowded: 0,
    reliefCalm: 20,
    reliefCrowded: 200,
    hardCalm: 650,
    hardCrowded: 550,
    cell: 38,
  },
};
type Stage = typeof DEAL.early;

/** Whether every cell joins the others through edges, not just corners. */
function connected(shape: number[][]): boolean {
  const cells = shape.flatMap((cells, r) =>
    cells.flatMap((cell, c) => (cell ? [[r, c] as const] : [])),
  );
  const reached = new Set([0]);
  for (const from of reached)
    cells.forEach(([r, c], to) => {
      const [fr, fc] = cells[from]!;
      if (Math.abs(r - fr) + Math.abs(c - fc) === 1) reached.add(to);
    });
  return reached.size === cells.length;
}

const familyKey = (shape: number[][]) =>
  rotations(shape)
    .map((item) => JSON.stringify(item))
    .sort()[0]!;
const BIG_CORNER = familyKey([
  [1, 0, 0],
  [1, 0, 0],
  [1, 1, 1],
]);
const familyIds = new Map<string, number>();
const DEAL_SHAPES: DealShape[] = SHAPES_V4.map((shape) => {
  const family = familyKey(shape);
  if (!familyIds.has(family)) familyIds.set(family, familyIds.size);
  const cells = shape.flat().filter(Boolean).length;
  const rare = !connected(shape);
  const corner = family === BIG_CORNER;
  return {
    shape,
    rows: shape.map((cells) =>
      cells.reduce((mask, cell, col) => (cell ? mask | (1 << col) : mask), 0),
    ),
    height: shape.length,
    width: shape[0]!.length,
    cells,
    family: familyIds.get(family)!,
    weight: rare
      ? DEAL.rareWeight
      : corner
        ? DEAL.cornerWeight
        : DEAL.coldWeights[cells]!,
    hard: rare
      ? DEAL.rareWeight
      : corner
        ? DEAL.cornerWeight
        : DEAL.hardWeights[cells]!,
    rare,
  };
});

function boardRows(board: Board): Rows {
  return board.map((cells) =>
    cells.reduce((mask, cell, col) => (cell ? mask | (1 << col) : mask), 0),
  );
}

function filled(board: Rows): number {
  return board.reduce((sum, cells) => sum + POPCOUNT[cells]!, 0);
}

function fitsRows(board: Rows, shape: DealShape, row: number, col: number) {
  for (let r = 0; r < shape.height; r++)
    if (board[row + r]! & (shape.rows[r]! << col)) return false;
  return true;
}

/** Writes the placed, simultaneously cleared board into `out`; returns lines. */
function settle(
  board: Rows,
  shape: DealShape,
  row: number,
  col: number,
  out: Rows,
): number {
  let columns = FULL_ROW;
  for (let r = 0; r < BOARD_SIZE; r++) {
    const offset = r - row;
    out[r] =
      offset >= 0 && offset < shape.height
        ? board[r]! | (shape.rows[offset]! << col)
        : board[r]!;
    columns &= out[r]!;
  }
  let lines = POPCOUNT[columns]!;
  for (let r = 0; r < BOARD_SIZE; r++) {
    if (out[r] === FULL_ROW) {
      lines++;
      out[r] = 0;
    } else out[r]! &= ~columns;
  }
  return lines;
}

/** Piece edges against walls or filled cells: snug fits feel deliberate. */
function contact(board: Rows, shape: DealShape, row: number, col: number) {
  let edges = 0;
  for (let r = 0; r < shape.height; r++) {
    const at = row + r;
    const mask = shape.rows[r]! << col;
    const cells = board[at]!;
    edges +=
      POPCOUNT[mask & (((cells << 1) | 1) & FULL_ROW)]! +
      POPCOUNT[mask & ((cells >> 1) | (1 << (BOARD_SIZE - 1)))]! +
      POPCOUNT[mask & (at ? board[at - 1]! : FULL_ROW)]! +
      POPCOUNT[mask & (at < BOARD_SIZE - 1 ? board[at + 1]! : FULL_ROW)]!;
  }
  return edges;
}

/** Enclosed single cells, which only a mono can fill. */
function holes(board: Rows): number {
  let count = 0;
  for (let r = 0; r < BOARD_SIZE; r++) {
    const cells = board[r]!;
    count +=
      POPCOUNT[
        ~cells &
          ((cells << 1) | 1) &
          ((cells >> 1) | (1 << (BOARD_SIZE - 1))) &
          (r ? board[r - 1]! : FULL_ROW) &
          (r < BOARD_SIZE - 1 ? board[r + 1]! : FULL_ROW) &
          FULL_ROW
      ]!;
  }
  return count;
}

/** Each fitting shape with its most rewarding placement, in catalogue order. */
function rankOptions(board: Rows, cellValue: number): Option[] {
  const out: Rows = Array<number>(BOARD_SIZE).fill(0);
  const options: Option[] = [];
  for (const shape of DEAL_SHAPES) {
    let best: Option | null = null;
    let fits = 0;
    for (let row = 0; row <= BOARD_SIZE - shape.height; row++) {
      for (let col = 0; col <= BOARD_SIZE - shape.width; col++) {
        if (!fitsRows(board, shape, row, col)) continue;
        fits++;
        const lines = settle(board, shape, row, col, out);
        const value =
          lines * DEAL.line +
          lines * lines * DEAL.lineSquared +
          shape.cells * cellValue +
          contact(board, shape, row, col) * DEAL.contact -
          holes(out) * DEAL.hole +
          (out.every((cells) => !cells) ? DEAL.allClear : 0);
        if (!best || value > best.value)
          best = { shape, value, lines, fits: 0, row, col };
      }
    }
    if (best) options.push({ ...best, fits });
  }
  return options;
}

/** Integer-weighted choice; `value` is a uniform draw in [0, 1). */
function pick<T>(items: T[], weights: number[], value: number): T {
  let remaining = Math.floor(
    value * weights.reduce((sum, weight) => sum + weight, 0),
  );
  for (let i = 0; i < items.length; i++) {
    remaining -= weights[i]!;
    if (remaining < 0) return items[i]!;
  }
  return items[items.length - 1]!;
}

/** Favour the most rewarding shapes; repeat within a tray only reluctantly. */
function feedOption(options: Option[], dealt: DealShape[], value: number) {
  const scored = options.map(
    (option) =>
      option.value -
      (option.shape.rare ? DEAL.rarePenalty : 0) -
      dealt.reduce(
        (penalty, shape) =>
          penalty +
          (shape === option.shape
            ? DEAL.repeatShape
            : shape.family === option.shape.family
              ? DEAL.repeatFamily
              : 0),
        0,
      ),
  );
  const floor = Math.max(...scored) - DEAL.spread;
  return pick(
    options,
    scored.map((score) => (score > floor ? (score - floor) ** 2 : 0)),
    value,
  );
}

/** Bulky shapes with few places to go that clear nothing yet: they fit, but
 * only with thought. */
function hardOption(options: Option[], value: number) {
  const quiet = options.filter((option) => !option.lines);
  const pool = quiet.length ? quiet : options;
  return pick(
    pool,
    pool.map(
      (option) =>
        option.shape.hard *
        (DEAL.tight - Math.min(option.fits, DEAL.tight - 1)),
    ),
    value,
  );
}

/** The top options by value plus their best follow-up: set-up, then payoff. */
function planOption(board: Rows, options: Option[], cellValue: number) {
  const next: Rows = Array<number>(BOARD_SIZE).fill(0);
  let chosen = options[0]!;
  let best = -Infinity;
  // Array sort is stable, so ties keep catalogue order on every engine.
  for (const option of [...options]
    .sort((a, b) => b.value - a.value)
    .slice(0, DEAL.lookahead)) {
    settle(board, option.shape, option.row, option.col, next);
    let follow = 0;
    for (const candidate of rankOptions(next, cellValue))
      if (candidate.shape !== option.shape)
        follow = Math.max(follow, candidate.value);
    if (option.value + follow > best) {
      best = option.value + follow;
      chosen = option;
    }
  }
  return chosen;
}

/** Empty cells still needed to clear every filled cell by rows alone or by
 * columns alone: a cheap estimate of the distance to an empty board. */
function coverCost(board: Rows): number {
  let rows = 0;
  let used = 0;
  for (const cells of board) {
    if (cells) rows += BOARD_SIZE - POPCOUNT[cells]!;
    used |= cells;
  }
  let columns = 0;
  for (let col = 0; col < BOARD_SIZE; col++) {
    if (!(used & (1 << col))) continue;
    for (const cells of board) if (!(cells & (1 << col))) columns++;
  }
  return Math.min(rows, columns);
}

/** Up to three placements that empty the board, found by a narrow beam that
 * keeps the boards closest to empty. */
function sweepPlan(board: Rows): Placement[] | null {
  type Node = { board: Rows; plan: Placement[]; cost: number };
  let beam: Node[] = [{ board, plan: [], cost: 0 }];
  const out: Rows = Array<number>(BOARD_SIZE).fill(0);
  for (let depth = 0; depth < 3; depth++) {
    const next: Node[] = [];
    for (const node of beam) {
      for (const shape of DEAL_SHAPES) {
        if (shape.rare) continue;
        for (let row = 0; row <= BOARD_SIZE - shape.height; row++) {
          for (let col = 0; col <= BOARD_SIZE - shape.width; col++) {
            if (!fitsRows(node.board, shape, row, col)) continue;
            settle(node.board, shape, row, col, out);
            const plan = [...node.plan, { shape, row, col }];
            if (out.every((cells) => !cells)) return plan;
            const cost = coverCost(out);
            if (
              next.length === DEAL.sweepBeam &&
              cost >= next[next.length - 1]!.cost
            )
              continue;
            let at = next.length;
            while (at && next[at - 1]!.cost > cost) at--;
            next.splice(at, 0, { board: [...out], plan, cost });
            if (next.length > DEAL.sweepBeam) next.pop();
          }
        }
      }
    }
    beam = next;
  }
  return null;
}

/** Piecewise-linear schedule from round 1 to `ramp` to `endgame`. */
function stage(round: number): Stage {
  const [from, to, step, span] =
    round <= DEAL.ramp
      ? [DEAL.early, DEAL.mid, round - 1, DEAL.ramp - 1]
      : [
          DEAL.mid,
          DEAL.late,
          Math.min(round, DEAL.endgame) - DEAL.ramp,
          DEAL.endgame - DEAL.ramp,
        ];
  const result = { ...from };
  for (const key of Object.keys(from) as (keyof Stage)[])
    result[key] += Math.trunc(((to[key] - from[key]) * step) / span);
  return result;
}

/** Mood odds for this board: relief rises as it fills; the rest fade. */
function moods(at: Stage, fill: number) {
  const span = DEAL.crowded - DEAL.calm;
  const tension = Math.min(Math.max(fill - DEAL.calm, 0), span);
  const ease = (calm: number, crowded: number) =>
    calm + Math.trunc(((crowded - calm) * tension) / span);
  return {
    jackpot: ease(at.jackpotCalm, at.jackpotCrowded),
    relief: ease(at.reliefCalm, at.reliefCrowded),
    hard: ease(at.hardCalm, at.hardCrowded),
  };
}

/** V4 builds every tray constructively, so its solver witness always exists:
 * each slot is chosen among legal placements on the board its predecessors
 * leave, and a cleared board always keeps an empty cell, so the next slot has
 * at least a mono. Inputs are only the board, RNG cursor and round, so
 * (seed, moves) replays exactly. Bounded work: at most 32 catalogue scans.
 */
function dealV4(
  board: Board,
  rng: number,
  round: number,
): { rng: number; tray: Piece[] } {
  const at = stage(round);
  let working = boardRows(board);
  const fill = filled(working);
  const odds = moods(at, fill);
  const sweepDraw = random(rng);
  rng = sweepDraw.rng;
  const sweep =
    fill && fill <= DEAL.sweepFill && sweepDraw.value * 1000 < at.sweep
      ? sweepPlan(working)
      : null;

  let slots: Slot[];
  if (sweep) slots = ["feed", "feed", "feed"].slice(sweep.length) as Slot[];
  else {
    const moodDraw = random(rng);
    rng = moodDraw.rng;
    let mood = Math.floor(moodDraw.value * 1000);
    if ((mood -= odds.jackpot) < 0) slots = ["plan", "plan", "feed"];
    else if ((mood -= odds.relief) < 0) slots = ["feed", "feed", "feed"];
    else if ((mood -= odds.hard) < 0) slots = ["hard", "hard", "cold"];
    else slots = ["feed", "cold", "cold"];
  }

  const dealt: DealShape[] = [];
  const out: Rows = Array<number>(BOARD_SIZE).fill(0);
  for (const placement of sweep ?? []) {
    settle(working, placement.shape, placement.row, placement.col, out);
    dealt.push(placement.shape);
    working = [...out];
  }
  for (const slot of slots) {
    const options = rankOptions(working, at.cell);
    // Unreachable on engine-produced (simultaneously cleared) boards.
    if (!options.length) throw new Error("Cannot deal on a full board");
    let option: Option;
    if (slot === "plan") option = planOption(working, options, at.cell);
    else {
      const slotDraw = random(rng);
      rng = slotDraw.rng;
      option =
        slot === "feed"
          ? feedOption(options, dealt, slotDraw.value)
          : slot === "hard"
            ? hardOption(options, slotDraw.value)
            : pick(
                options,
                options.map((option) => option.shape.weight),
                slotDraw.value,
              );
    }
    settle(working, option.shape, option.row, option.col, out);
    dealt.push(option.shape);
    working = [...out];
  }
  return finishTray(
    dealt.map((shape) => shape.shape),
    rng,
    round,
  );
}

const DEALERS = { 3: dealV3, 4: dealV4 } as const;

export function newGame(
  seed: number,
  rulesVersion: RulesVersion = RULES_VERSION,
): GameState {
  const normalizedSeed = seed >>> 0;
  const board = Array.from({ length: BOARD_SIZE }, () =>
    Array<number>(BOARD_SIZE).fill(0),
  );
  const first = DEALERS[rulesVersion](board, normalizedSeed, 1);
  return {
    rulesVersion,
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
    const next = DEALERS[state.rulesVersion](board, rng, round);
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
  if (!RULES_VERSIONS.includes(state.rulesVersion as RulesVersion))
    return false;
  // Finite Daily saves used different boards and must not resume as Classic.
  if ("goal" in state) return false;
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
