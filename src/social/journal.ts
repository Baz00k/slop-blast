import { sameRun, type BaseRun } from "../games/game";
import type { PlayCheckpoint, SaveSnapshot } from "../social-types";
import { clientId } from "./id";
import type { GameStore } from "./proof";

export type JournalMeta<R extends BaseRun = BaseRun> = {
  id: string;
  owner: string | null;
  mode: string;
  seed: number;
  checkpoint: PlayCheckpoint<R> | null;
  end: number;
  state: R;
  eligible: boolean;
  ended: boolean;
  pending: {
    runId: string;
    revision: number;
    mutationId: string;
    moves: unknown[];
  } | null;
};
export function applyMoves<R extends BaseRun>(
  game: GameStore<R>["game"],
  base: R,
  moves: unknown[],
): R {
  let state = base;
  for (const move of moves) {
    const next = game.play(state, move);
    if (!next) throw new Error("Invalid move journal");
    state = next;
  }
  return state;
}
export function validCheckpoint<R extends BaseRun>(
  game: GameStore<R>["game"],
  value: PlayCheckpoint<R>,
  mode: string,
  seed: number,
): boolean {
  return (
    !!value &&
    typeof value.runId === "string" &&
    typeof value.clientRunId === "string" &&
    value.mode === mode &&
    value.seed === seed &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 0 &&
    game.validRun(value.state, mode) &&
    value.state.seed === seed &&
    value.completed === value.state.over
  );
}
/** A segment is at most one request. Only the last segment is rewritten on a move.
 * Metadata is committed last; acknowledged segments are removed only afterwards.
 * No counter or history-length limit is imposed on play. */
export class MoveJournal<R extends BaseRun = BaseRun> {
  constructor(
    readonly store: GameStore<R>,
    public meta: JournalMeta<R>,
  ) {}
  private get game() {
    return this.store.game;
  }
  private get size() {
    return this.game.maxMovesPerBatch;
  }
  get start() {
    return this.meta.checkpoint?.state.moves ?? 0;
  }
  get remaining() {
    return this.meta.end - this.start;
  }
  key(index: number) {
    return `journal:${this.meta.id}:segment:${index}`;
  }
  persist(): boolean {
    if (!this.store.writeKey(`journal:${this.meta.id}`, this.meta)) {
      this.meta.eligible = false;
      return false;
    }
    return true;
  }
  /** Compare metadata only: reads never truncate or rewrite a foreign tail. */
  matchesDisk(): boolean {
    return (
      JSON.stringify(this.store.readKey(`journal:${this.meta.id}`)) ===
      JSON.stringify(this.meta)
    );
  }
  read(offset: number, count: number): unknown[] {
    const moves: unknown[] = [];
    while (moves.length < count) {
      const absolute = offset + moves.length;
      const segment = this.store.readKey<unknown[]>(
        this.key(Math.floor(absolute / this.size)),
      );
      if (!Array.isArray(segment))
        throw new Error("Move history is unavailable");
      const slice = segment.slice(
        absolute % this.size,
        Math.min(this.size, (absolute % this.size) + count - moves.length),
      );
      if (!slice.length) throw new Error("Move history is unavailable");
      for (const move of slice) {
        if (!this.game.validMove(move)) throw new Error("Invalid move journal");
        moves.push(move);
      }
    }
    return moves;
  }
  /** The first board of this journal's game, under the rules it started with. */
  private origin(): R {
    const { mode, seed, state } = this.meta;
    return this.game.newRun(mode, seed, state.rulesVersion);
  }
  /** Prove that a saved board is an ancestor of this journal's current tail.
   * Matching a move count/seed alone is not enough to retain an account link. */
  contains(state: R): boolean {
    if (
      !this.meta.eligible ||
      state.seed !== this.meta.seed ||
      state.moves < this.start ||
      state.moves > this.meta.end
    )
      return false;
    try {
      let cursor = this.meta.checkpoint?.state ?? this.origin();
      while (cursor.moves < state.moves)
        cursor = applyMoves(
          this.game,
          cursor,
          this.read(
            cursor.moves,
            Math.min(this.size, state.moves - cursor.moves),
          ),
        );
      return sameRun(cursor, state);
    } catch {
      return false;
    }
  }
  append(before: R, after: R, move: unknown): boolean {
    if (!this.meta.eligible) return false;
    try {
      if (
        !sameRun(before, this.meta.state) ||
        !sameRun(applyMoves(this.game, before, [move]), after)
      )
        throw new Error("Move history changed");
      const index = Math.floor(before.moves / this.size);
      const segment =
        before.moves % this.size
          ? this.store.readKey<unknown[]>(this.key(index))
          : [];
      // A resumed checkpoint may start partway through a segment: earlier entries
      // are unused, never replayed or sent. Preserve absolute indexing.
      const next = segment ?? Array<unknown>(before.moves % this.size);
      next[before.moves % this.size] = move;
      if (!this.store.writeKey(this.key(index), next))
        throw new Error("Storage full");
      this.meta.end = after.moves;
      this.meta.state = after;
      this.meta.ended = after.over;
      return this.persist();
    } catch {
      this.meta.eligible = false;
      this.persist();
      return false;
    }
  }
  packet() {
    if (this.meta.pending) return this.meta.pending;
    const checkpoint = this.meta.checkpoint;
    if (!checkpoint || !this.remaining || !this.meta.eligible) return null;
    this.meta.pending = {
      runId: checkpoint.runId,
      revision: checkpoint.revision,
      mutationId: clientId(),
      moves: this.read(this.start, Math.min(this.remaining, this.size)),
    };
    if (!this.persist()) return null;
    return this.meta.pending;
  }
  acknowledge(checkpoint: PlayCheckpoint<R>): void {
    if (
      !validCheckpoint(this.game, checkpoint, this.meta.mode, this.meta.seed) ||
      checkpoint.clientRunId !== this.meta.id ||
      (this.meta.checkpoint &&
        (checkpoint.runId !== this.meta.checkpoint.runId ||
          checkpoint.revision < this.meta.checkpoint.revision ||
          (checkpoint.revision === this.meta.checkpoint.revision &&
            !sameRun(checkpoint.state, this.meta.checkpoint.state)))) ||
      checkpoint.state.moves < this.start ||
      checkpoint.state.moves > this.meta.end
    )
      throw new Error("Invalid game acknowledgement");
    const expected = applyMoves(
      this.game,
      this.meta.checkpoint?.state ?? this.origin(),
      this.read(this.start, checkpoint.state.moves - this.start),
    );
    if (!sameRun(expected, checkpoint.state))
      throw new Error("Another copy of this game changed");
    const previous = this.start;
    this.meta.checkpoint = checkpoint;
    this.meta.pending = null;
    if (!this.persist()) return;
    for (
      let index = Math.floor(previous / this.size);
      index < Math.floor(this.start / this.size);
      index++
    )
      this.store.writeKey(this.key(index), null);
    if (!this.remaining && this.start % this.size)
      this.store.writeKey(this.key(Math.floor(this.start / this.size)), null);
  }
  restart(): void {
    if (this.start !== 0) throw new Error("History has already been compacted");
    const previousId = this.meta.id;
    const segments = [];
    for (let index = 0; index < Math.ceil(this.meta.end / this.size); index++)
      segments.push(this.store.readKey<unknown[]>(this.key(index)));
    const id = clientId();
    for (let index = 0; index < segments.length; index++) {
      if (
        !segments[index] ||
        !this.store.writeKey(`journal:${id}:segment:${index}`, segments[index])
      )
        throw new Error("Couldn't preserve move history");
    }
    this.meta = { ...this.meta, id, checkpoint: null, pending: null };
    if (!this.persist()) throw new Error("Couldn't preserve move history");
    this.store.writeKey(`journal:${previousId}`, null);
    for (let index = 0; index < segments.length; index++)
      this.store.writeKey(`journal:${previousId}:segment:${index}`, null);
  }
  discard() {
    // Enumerate rather than trusting damaged counters or an interrupted trim.
    const own = `journal:${this.meta.id}`;
    for (const key of this.store.keys(own))
      if (key === own || key.startsWith(`${own}:segment:`))
        this.store.writeKey(key, null);
  }
  snapshot(): SaveSnapshot<R> | null {
    if (
      !this.meta.eligible ||
      !this.meta.checkpoint ||
      this.remaining ||
      !sameRun(this.meta.checkpoint.state, this.meta.state)
    )
      return null;
    return this.store.snapshotOf(this.meta.mode, this.meta.state, {
      runId: this.meta.checkpoint.runId,
      revision: this.meta.checkpoint.revision,
      moves: this.meta.end,
    });
  }
}

/** Creates and reads back one game's journals. */
export function journals<R extends BaseRun>(store: GameStore<R>) {
  const { game } = store;
  const size = game.maxMovesPerBatch;
  function fresh(mode: string, state: R): MoveJournal<R> | null {
    if (
      !game.isRanked(mode) ||
      !sameRun(state, game.newRun(mode, state.seed, state.rulesVersion))
    )
      return null;
    const journal = new MoveJournal<R>(store, {
      id: clientId(),
      owner: null,
      mode,
      seed: state.seed,
      checkpoint: null,
      end: 0,
      state,
      eligible: true,
      ended: false,
      pending: null,
    });
    journal.persist();
    return journal;
  }
  function fromCheckpoint(
    owner: string,
    checkpoint: PlayCheckpoint<R>,
  ): MoveJournal<R> {
    const journal = new MoveJournal<R>(store, {
      id: checkpoint.clientRunId,
      owner,
      mode: checkpoint.mode,
      seed: checkpoint.seed,
      checkpoint,
      end: checkpoint.state.moves,
      state: checkpoint.state,
      eligible: true,
      ended: checkpoint.completed,
      pending: null,
    });
    journal.persist();
    return journal;
  }
  function load(id: string, state?: R): MoveJournal<R> | null {
    const meta = store.readKey<JournalMeta<R>>(`journal:${id}`);
    if (
      !meta ||
      meta.id !== id ||
      (meta.owner !== null &&
        (typeof meta.owner !== "string" || !meta.owner)) ||
      typeof meta.eligible !== "boolean" ||
      typeof meta.ended !== "boolean" ||
      !game.isRanked(meta.mode) ||
      !game.validRun(meta.state, meta.mode) ||
      meta.state.seed !== meta.seed ||
      !Number.isSafeInteger(meta.end) ||
      meta.end !== meta.state.moves ||
      (state && (state.seed !== meta.seed || state.moves > meta.end))
    )
      return null;
    const journal = new MoveJournal<R>(store, meta);
    try {
      const base = meta.checkpoint;
      if (
        base &&
        (!validCheckpoint(game, base, meta.mode, meta.seed) ||
          base.clientRunId !== id)
      )
        return null;
      let cursor =
        base?.state ??
        game.newRun(meta.mode, meta.seed, meta.state.rulesVersion);
      while (cursor.moves < meta.end)
        cursor = applyMoves(
          game,
          cursor,
          journal.read(cursor.moves, Math.min(size, meta.end - cursor.moves)),
        );
      if (!sameRun(cursor, meta.state)) return null;
      if (state && !sameRun(meta.state, state)) {
        if (
          state.moves < journal.start ||
          (meta.pending &&
            journal.start + meta.pending.moves.length > state.moves)
        )
          return null;
        let persisted =
          meta.checkpoint?.state ??
          game.newRun(meta.mode, meta.seed, meta.state.rulesVersion);
        while (persisted.moves < state.moves)
          persisted = applyMoves(
            game,
            persisted,
            journal.read(
              persisted.moves,
              Math.min(size, state.moves - persisted.moves),
            ),
          );
        if (!sameRun(persisted, state)) return null;
        const previousEnd = meta.end;
        meta.end = state.moves;
        meta.state = state;
        meta.ended = state.over;
        if (!journal.persist()) return null;
        const last = Math.floor(state.moves / size);
        if (state.moves % size) {
          const segment = store.readKey<unknown[]>(journal.key(last));
          if (segment)
            store.writeKey(
              journal.key(last),
              segment.slice(0, state.moves % size),
            );
        }
        for (
          let index = last + (state.moves % size ? 1 : 0);
          index <= Math.floor(previousEnd / size);
          index++
        )
          store.writeKey(journal.key(index), null);
      }
      if (
        meta.pending &&
        (meta.pending.runId !== base?.runId ||
          meta.pending.revision !== base.revision ||
          JSON.stringify(meta.pending.moves) !==
            JSON.stringify(
              journal.read(base.state.moves, meta.pending.moves.length),
            ))
      )
        return null;
      return journal;
    } catch {
      return null;
    }
  }
  return { fresh, load, fromCheckpoint };
}
