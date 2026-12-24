/** What a game provides. The guide is docs/adding-a-game.md; the rest of the
 * app reaches games only through the registries next to this file. */

/** A short slug such as `blast`. It is the folder name, and it is stored in
 * every database row, URL and browser key, so it is never renamed. */
export type GameId = string;

/** Everything that identifies a run besides its board. */
export type RunInfo = { mode: string; seed: number; rules: number };

export type GameResult = { score: number; stats: Record<string, number> };

export type StatSpec = {
  /** Records page label. */
  label: string;
  /** How runs add up into records. `none` leaves the stat off that page. */
  records: "max" | "sum" | "none";
  /** Unit shown beside each leaderboard row; omitted stats stay off boards. */
  board?: string;
  icon?: "flame" | "grid";
  /** Shown before the value, such as the × of a combo. */
  prefix?: string;
};

/** Loaded with the app on every visit, so it holds no engine or UI code. */
export type GameMeta = {
  id: GameId;
  title: string;
  /** Every rules version whose saves and scores still count. A change to dealing
   * or scoring ships as a new version, so old runs keep replaying the same. */
  rules: { current: number; supported: readonly number[] };
  /** Mode ids and their labels. The first mode is the default. */
  modes: Readonly<Record<string, string>>;
  /** Modes with leaderboards and account records. Needs replay verification. */
  rankedModes: readonly string[];
  /** `replay`: the server re-derives every score from the player's moves.
   * `none`: games are saved and synced but never ranked. */
  verification: "replay" | "none";
  /** Extra results besides score. Higher scores always rank first. */
  stats: Readonly<Record<string, StatSpec>>;
  /** Guest records normally count finished games only. */
  recordsUpdate?: "per-move";
  /** Desktop headings, one per visit. Defaults to the title. */
  headlines?: readonly string[];
  /** Footnote of the records kept on this device. */
  recordsNote?: string;
  /** Modes whose seed is part of the address: each seed keeps its own save and
   * New game replays it. Other modes keep one save and deal a new seed. */
  seededModes?: readonly string[];
};

/** Lets the server re-derive a game from its moves. */
export type ReplayAdapter<State, Move> = {
  /** Exact shape check of untrusted JSON; legality is applyMove's job. */
  validateMove(value: unknown): value is Move;
  /** The next state, or null for an illegal move. Never mutates its input.
   * Only called while the game is not over. */
  applyMove(state: State, move: Move): State | null;
  /** Server work allowed per request. Also the size of stored journal
   * segments, so it never changes once a game has shipped. Default 128. */
  maxMovesPerBatch?: number;
};

/** Rules without any browser or server dependency. State must be plain JSON. */
export type GameCore<State, Move = never> = {
  /** Same info, same state: all randomness derives from `seed`. */
  newGame(run: RunInfo): State;
  /** Guards saves, backups and the server against damaged or forged JSON. */
  validateState(value: unknown, run: RunInfo): value is State;
  isOver(state: State): boolean;
  result(state: State): GameResult;
  /** Required for ranked modes. */
  replay?: ReplayAdapter<State, Move>;
  /** Guards the game's own preferences, if it keeps any, in backups. */
  validateSettings?: (value: unknown) => boolean;
  /** Blast only: formats that shipped before other games existed. */
  legacy?: LegacyCore;
};

export type LegacyCore = {
  /** The state is stored bare: it already carries every BaseRun field. */
  bareState: true;
  /** Modes no longer offered. Installed apps from before their removal can still
   * save and rank them, and this app sends finished ones it still holds. */
  retiredModes: readonly string[];
  /** Rules meant by a request that names none. */
  unversionedRules: number;
  /** Rejects unknown fields in uploaded states. */
  exactState(value: unknown): boolean;
  /** Whole-game move logs of the pre-checkpoint endpoints and saves. */
  validateLog(value: unknown): value is unknown[];
  maxLogMoves: number;
};
