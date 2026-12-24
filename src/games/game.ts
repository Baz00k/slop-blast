import type { GameCore, GameId, GameMeta, LegacyCore } from "./contract";

/** The fields sync, saves, records and verification read from any run. */
export type BaseRun = {
  rulesVersion: number;
  seed: number;
  /** Counted by the platform, one per applied move. */
  moves: number;
  score: number;
  over: boolean;
};
/** A stored run. Blast's own state predates this and is stored bare. */
export type Run<State = unknown> = BaseRun & {
  stats: Record<string, number>;
  state: State;
};

export const DEFAULT_GAME: GameId = "blast";
export const MAX_PROGRESS_MOVES = 128;
const RUN_FIELDS = "moves,over,rulesVersion,score,seed,state,stats";

const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
export const validSeed = (value: unknown): value is number =>
  count(value) && value <= 0xffffffff;

/** Key order never matters: stored and parsed copies may differ in it. */
export function sameRun(a: BaseRun, b: BaseRun): boolean {
  const left = a as unknown as Record<string, unknown>;
  const right = b as unknown as Record<string, unknown>;
  return [...Object.keys(left), ...Object.keys(right)].every(
    (key) => JSON.stringify(left[key]) === JSON.stringify(right[key]),
  );
}

/** One game as the rest of the app uses it: its core behind stored runs. */
export type Game<R extends BaseRun = BaseRun> = {
  id: GameId;
  meta: GameMeta;
  rules: GameMeta["rules"];
  replayable: boolean;
  maxMovesPerBatch: number;
  legacy?: LegacyCore;
  validateSettings?: (value: unknown) => boolean;
  newRun(mode: string, seed: number, rules?: number): R;
  validRun(value: unknown, mode: string): value is R;
  validMove(value: unknown): boolean;
  /** The next run, or null for an illegal move or a finished game. */
  play(run: R, move: unknown): R | null;
  /** Snapshot-only games compute their own next state. */
  update(run: R, state: unknown): R;
  stateOf(run: R): unknown;
  statsOf(run: R): Record<string, number>;
  /** Includes retired modes, whose finished games still count. */
  isRanked(mode: string): boolean;
  isRetired(mode: string): boolean;
  isSeeded(mode: string): boolean;
  /** The save slot, and the storage suffix, of a run. */
  slot(mode: string, seed: number): string;
};

export const isSeeded = (meta: GameMeta, mode: string) =>
  !!meta.seededModes?.includes(mode);
export const defaultMode = (meta: GameMeta) => Object.keys(meta.modes)[0]!;

/** Binds a game's core to its metadata. Everything a game author would
 * otherwise repeat (identity, move counts, results, game over) happens here. */
export function defineGame<State, Move, R extends BaseRun = Run<State>>(
  meta: GameMeta,
  core: GameCore<State, Move>,
): Game<R> {
  const { rules } = meta;
  const { replay, legacy } = core;
  const pack = (
    state: State,
    run: Pick<BaseRun, "rulesVersion" | "seed" | "moves">,
  ) =>
    (legacy
      ? state
      : {
          rulesVersion: run.rulesVersion,
          seed: run.seed,
          moves: run.moves,
          over: core.isOver(state),
          ...core.result(state),
          state,
        }) as unknown as R;
  const stateOf = (run: R) =>
    (legacy ? run : (run as unknown as Run<State>).state) as State;
  const seeded = (mode: string) => isSeeded(meta, mode);
  const isRetired = (mode: string) => !!legacy?.retiredModes.includes(mode);
  return {
    id: meta.id,
    meta,
    rules,
    replayable: !!replay,
    maxMovesPerBatch: replay?.maxMovesPerBatch ?? MAX_PROGRESS_MOVES,
    legacy,
    validateSettings: core.validateSettings,
    newRun: (mode, seed, version = rules.current) =>
      pack(core.newGame({ mode, seed, rules: version }), {
        rulesVersion: version,
        seed,
        moves: 0,
      }),
    validRun(value, mode): value is R {
      if (!value || typeof value !== "object") return false;
      const run = value as Run<State>;
      if (!rules.supported.includes(run.rulesVersion)) return false;
      const info = { mode, seed: run.seed, rules: run.rulesVersion };
      if (legacy) return core.validateState(value, info);
      return (
        Object.keys(run).sort().join() === RUN_FIELDS &&
        validSeed(run.seed) &&
        count(run.moves) &&
        core.validateState(run.state, info) &&
        // Score, stats and game over follow from the state; never trust them.
        sameRun(run, pack(run.state, run) as unknown as BaseRun)
      );
    },
    validMove: (value) => !!replay?.validateMove(value),
    play(run, move) {
      if (run.over || !replay?.validateMove(move)) return null;
      const next = replay.applyMove(stateOf(run), move);
      return next && pack(next, { ...run, moves: run.moves + 1 });
    },
    update: (run, state) =>
      pack(state as State, { ...run, moves: run.moves + 1 }),
    stateOf,
    statsOf: (run) => core.result(stateOf(run)).stats,
    isRanked: (mode) =>
      !!replay && (meta.rankedModes.includes(mode) || isRetired(mode)),
    isRetired,
    isSeeded: seeded,
    slot: (mode, seed) => (seeded(mode) ? `${mode}:${seed}` : mode),
  };
}
