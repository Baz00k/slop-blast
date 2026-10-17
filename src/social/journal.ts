import {
  newGame,
  placePiece,
  validateGameState,
  type GameState,
} from "../game/engine";
import { MAX_PROGRESS_MOVES } from "../game/progress";
import type { PlayCheckpoint, ReplayMove, SaveSnapshot } from "../social-types";
import { clientId } from "./id";
import {
  readSocial,
  sameGame,
  socialKeys,
  SOCIAL_PREFIX,
  writeSocial,
} from "./proof";

export type JournalMeta = {
  id: string;
  owner: string | null;
  mode: "classic" | "daily";
  seed: number;
  checkpoint: PlayCheckpoint | null;
  end: number;
  state: GameState;
  eligible: boolean;
  ended: boolean;
  pending: {
    runId: string;
    revision: number;
    mutationId: string;
    moves: ReplayMove[];
  } | null;
};
export function applyMoves(base: GameState, moves: ReplayMove[]): GameState {
  let state = base;
  for (const move of moves) {
    if (
      !move ||
      !Number.isInteger(move.index) ||
      !Number.isInteger(move.row) ||
      !Number.isInteger(move.col)
    )
      throw new Error("Invalid move journal");
    const next = placePiece(state, move.index, move.row, move.col);
    if (!next) throw new Error("Invalid move journal");
    state = next.state;
  }
  return state;
}
export function validCheckpoint(
  value: PlayCheckpoint,
  mode: SaveSnapshot["mode"],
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
    validateGameState(value.state) &&
    value.state.seed === seed &&
    value.completed === value.state.over
  );
}
/** A segment is at most one request. Only the last segment is rewritten on a move.
 * Metadata is committed last; acknowledged segments are removed only afterwards.
 * No counter or history-length limit is imposed on play. */
export class MoveJournal {
  constructor(public meta: JournalMeta) {}
  static fresh(
    mode: SaveSnapshot["mode"],
    state: GameState,
  ): MoveJournal | null {
    if (
      mode === "challenge" ||
      !sameGame(state, newGame(state.seed, state.rulesVersion))
    )
      return null;
    const journal = new MoveJournal({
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
  static fromCheckpoint(
    owner: string,
    checkpoint: PlayCheckpoint,
  ): MoveJournal {
    const journal = new MoveJournal({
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
  static load(id: string, state?: GameState): MoveJournal | null {
    const meta = readSocial<JournalMeta>(`journal:${id}`);
    if (
      !meta ||
      meta.id !== id ||
      (meta.owner !== null &&
        (typeof meta.owner !== "string" || !meta.owner)) ||
      typeof meta.eligible !== "boolean" ||
      typeof meta.ended !== "boolean" ||
      !["classic", "daily"].includes(meta.mode) ||
      !validateGameState(meta.state) ||
      meta.state.seed !== meta.seed ||
      !Number.isSafeInteger(meta.end) ||
      meta.end !== meta.state.moves ||
      (state && (state.seed !== meta.seed || state.moves > meta.end))
    )
      return null;
    const journal = new MoveJournal(meta);
    try {
      const base = meta.checkpoint;
      if (
        base &&
        (!validCheckpoint(base, meta.mode, meta.seed) ||
          base.clientRunId !== id)
      )
        return null;
      let cursor = base?.state ?? newGame(meta.seed, meta.state.rulesVersion);
      while (cursor.moves < meta.end)
        cursor = applyMoves(
          cursor,
          journal.read(
            cursor.moves,
            Math.min(MAX_PROGRESS_MOVES, meta.end - cursor.moves),
          ),
        );
      if (!sameGame(cursor, meta.state)) return null;
      if (state && !sameGame(meta.state, state)) {
        if (
          state.moves < journal.start ||
          (meta.pending &&
            journal.start + meta.pending.moves.length > state.moves)
        )
          return null;
        let persisted =
          meta.checkpoint?.state ?? newGame(meta.seed, meta.state.rulesVersion);
        while (persisted.moves < state.moves)
          persisted = applyMoves(
            persisted,
            journal.read(
              persisted.moves,
              Math.min(MAX_PROGRESS_MOVES, state.moves - persisted.moves),
            ),
          );
        if (!sameGame(persisted, state)) return null;
        const previousEnd = meta.end;
        meta.end = state.moves;
        meta.state = state;
        meta.ended = state.over;
        if (!journal.persist()) return null;
        const last = Math.floor(state.moves / MAX_PROGRESS_MOVES);
        if (state.moves % MAX_PROGRESS_MOVES) {
          const segment = readSocial<ReplayMove[]>(journal.key(last));
          if (segment)
            writeSocial(
              journal.key(last),
              segment.slice(0, state.moves % MAX_PROGRESS_MOVES),
            );
        }
        for (
          let index = last + (state.moves % MAX_PROGRESS_MOVES ? 1 : 0);
          index <= Math.floor(previousEnd / MAX_PROGRESS_MOVES);
          index++
        )
          writeSocial(journal.key(index), null);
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
  get start() {
    return this.meta.checkpoint?.state.moves ?? 0;
  }
  get remaining() {
    return this.meta.end - this.start;
  }
  private key(index: number) {
    return `journal:${this.meta.id}:segment:${index}`;
  }
  persist(): boolean {
    if (!writeSocial(`journal:${this.meta.id}`, this.meta)) {
      this.meta.eligible = false;
      return false;
    }
    return true;
  }
  /** Compare metadata only: reads never truncate or rewrite a foreign tail. */
  matchesDisk(): boolean {
    return (
      JSON.stringify(readSocial(`journal:${this.meta.id}`)) ===
      JSON.stringify(this.meta)
    );
  }
  read(offset: number, count: number): ReplayMove[] {
    const moves: ReplayMove[] = [];
    while (moves.length < count) {
      const absolute = offset + moves.length;
      const segment = readSocial<ReplayMove[]>(
        this.key(Math.floor(absolute / MAX_PROGRESS_MOVES)),
      );
      if (!Array.isArray(segment))
        throw new Error("Move history is unavailable");
      const slice = segment.slice(
        absolute % MAX_PROGRESS_MOVES,
        Math.min(
          MAX_PROGRESS_MOVES,
          (absolute % MAX_PROGRESS_MOVES) + count - moves.length,
        ),
      );
      if (!slice.length) throw new Error("Move history is unavailable");
      for (const move of slice) {
        if (
          !move ||
          !Number.isInteger(move.index) ||
          !Number.isInteger(move.row) ||
          !Number.isInteger(move.col)
        )
          throw new Error("Invalid move journal");
        moves.push(move);
      }
    }
    return moves;
  }
  /** The first board of this journal's game, under the rules it started with. */
  private origin(): GameState {
    return newGame(this.meta.seed, this.meta.state.rulesVersion);
  }
  /** Prove that a saved board is an ancestor of this journal's current tail.
   * Matching a move count/seed alone is not enough to retain an account link. */
  contains(state: GameState): boolean {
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
          cursor,
          this.read(
            cursor.moves,
            Math.min(MAX_PROGRESS_MOVES, state.moves - cursor.moves),
          ),
        );
      return sameGame(cursor, state);
    } catch {
      return false;
    }
  }
  append(before: GameState, after: GameState, move: ReplayMove): boolean {
    if (!this.meta.eligible) return false;
    try {
      if (
        !sameGame(before, this.meta.state) ||
        !sameGame(applyMoves(before, [move]), after)
      )
        throw new Error("Move history changed");
      const index = Math.floor(before.moves / MAX_PROGRESS_MOVES);
      const segment =
        before.moves % MAX_PROGRESS_MOVES
          ? readSocial<ReplayMove[]>(this.key(index))
          : [];
      // A resumed checkpoint may start partway through a segment: earlier entries
      // are unused, never replayed or sent. Preserve absolute indexing.
      const next =
        segment ?? Array<ReplayMove>(before.moves % MAX_PROGRESS_MOVES);
      next[before.moves % MAX_PROGRESS_MOVES] = move;
      if (!writeSocial(this.key(index), next)) throw new Error("Storage full");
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
      moves: this.read(
        this.start,
        Math.min(this.remaining, MAX_PROGRESS_MOVES),
      ),
    };
    if (!this.persist()) return null;
    return this.meta.pending;
  }
  acknowledge(checkpoint: PlayCheckpoint): void {
    if (
      !validCheckpoint(checkpoint, this.meta.mode, this.meta.seed) ||
      checkpoint.clientRunId !== this.meta.id ||
      (this.meta.checkpoint &&
        (checkpoint.runId !== this.meta.checkpoint.runId ||
          checkpoint.revision < this.meta.checkpoint.revision ||
          (checkpoint.revision === this.meta.checkpoint.revision &&
            !sameGame(checkpoint.state, this.meta.checkpoint.state)))) ||
      checkpoint.state.moves < this.start ||
      checkpoint.state.moves > this.meta.end
    )
      throw new Error("Invalid game acknowledgement");
    const expected = applyMoves(
      this.meta.checkpoint?.state ?? this.origin(),
      this.read(this.start, checkpoint.state.moves - this.start),
    );
    if (!sameGame(expected, checkpoint.state))
      throw new Error("Another copy of this game changed");
    const previous = this.start;
    this.meta.checkpoint = checkpoint;
    this.meta.pending = null;
    if (!this.persist()) return;
    for (
      let index = Math.floor(previous / MAX_PROGRESS_MOVES);
      index < Math.floor(this.start / MAX_PROGRESS_MOVES);
      index++
    )
      writeSocial(this.key(index), null);
    if (!this.remaining && this.start % MAX_PROGRESS_MOVES)
      writeSocial(this.key(Math.floor(this.start / MAX_PROGRESS_MOVES)), null);
  }
  restart(): void {
    if (this.start !== 0) throw new Error("History has already been compacted");
    const previousId = this.meta.id;
    const segments = [];
    for (
      let index = 0;
      index < Math.ceil(this.meta.end / MAX_PROGRESS_MOVES);
      index++
    )
      segments.push(readSocial<ReplayMove[]>(this.key(index)));
    const id = clientId();
    for (let index = 0; index < segments.length; index++) {
      if (
        !segments[index] ||
        !writeSocial(`journal:${id}:segment:${index}`, segments[index])
      )
        throw new Error("Couldn't preserve move history");
    }
    this.meta = { ...this.meta, id, checkpoint: null, pending: null };
    if (!this.persist()) throw new Error("Couldn't preserve move history");
    writeSocial(`journal:${previousId}`, null);
    for (let index = 0; index < segments.length; index++)
      writeSocial(`journal:${previousId}:segment:${index}`, null);
  }
  discard() {
    // Enumerate rather than trusting damaged counters or an interrupted trim.
    for (const key of socialKeys(`journal:${this.meta.id}`)) {
      const suffix = key.slice(SOCIAL_PREFIX.length);
      if (
        suffix === `journal:${this.meta.id}` ||
        suffix.startsWith(`journal:${this.meta.id}:segment:`)
      )
        writeSocial(suffix, null);
    }
  }
  snapshot(): SaveSnapshot | null {
    if (
      !this.meta.eligible ||
      !this.meta.checkpoint ||
      this.remaining ||
      !sameGame(this.meta.checkpoint.state, this.meta.state)
    )
      return null;
    return {
      version: 1,
      mode: this.meta.mode,
      game: this.meta.state,
      checkpoint: {
        runId: this.meta.checkpoint.runId,
        revision: this.meta.checkpoint.revision,
        moves: this.meta.end,
      },
    };
  }
}
