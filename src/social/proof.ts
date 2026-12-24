import { sameRun, validSeed, type BaseRun, type Game } from "../games/game";
import { emptyRecords, validRecords, type Records } from "../games/records";
import type { RunProof, SaveSnapshot } from "../social-types";
import { dailySeed, gameKey, read } from "../storage";
import { clientId } from "./id";
export const SOCIAL_PREFIX = "slop:social:v1:";
export type OwnedProof = {
  owner: string;
  mode: string;
  seed: number;
  proof: RunProof;
  /** Local-only expiry hint. Never included in cloud snapshots or exports. */
  expiresAt?: number;
};
export function readSocial<T>(key: string): T | null {
  try {
    return JSON.parse(
      localStorage.getItem(SOCIAL_PREFIX + key) ?? "null",
    ) as T | null;
  } catch {
    return null;
  }
}
export function writeSocial(key: string, value: unknown): boolean {
  try {
    if (value === null) localStorage.removeItem(SOCIAL_PREFIX + key);
    else localStorage.setItem(SOCIAL_PREFIX + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
export const MAX_LOCAL_ARCHIVES = 5;
export function socialKeys(prefix: string): string[] {
  try {
    return Array.from({ length: localStorage.length }, (_, index) =>
      localStorage.key(index),
    ).filter((key): key is string => !!key?.startsWith(SOCIAL_PREFIX + prefix));
  } catch {
    return [];
  }
}
function dailyDate(seed: number): number {
  const day = String(seed);
  if (!/^\d{8}$/.test(day)) return NaN;
  const date = Date.parse(
    `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T00:00:00Z`,
  );
  return Number.isFinite(date) && dailySeed(new Date(date)) === seed
    ? date
    : NaN;
}
export function proofExpired(value: OwnedProof, now = Date.now()): boolean {
  if (value.expiresAt !== undefined)
    return !Number.isFinite(value.expiresAt) || value.expiresAt <= now;
  // Legacy Daily proofs have no expiry hint; a run cannot outlive seven days
  // after its issued day. Legacy Classic is retained only for its stored board.
  return (
    value.mode === "daily" &&
    (!Number.isFinite(dailyDate(value.seed)) ||
      dailyDate(value.seed) + 8 * 86400000 <= now)
  );
}
export type LocalArchive<R extends BaseRun = BaseRun> = {
  savedAt: number;
  snapshot: SaveSnapshot<R>;
};
export type StoredSession = { mode: string; seed: number };

/** Everything this device keeps for one game, plus the checks on reading it
 * back. Keys are relative to the game: see gameKey for the physical names. */
export function gameStore<R extends BaseRun>(game: Game<R>) {
  type Snapshot = SaveSnapshot<R>;
  type Archive = LocalArchive<R>;
  const scope = SOCIAL_PREFIX + gameKey(game.id, "");
  const readKey = <T>(key: string) => readSocial<T>(gameKey(game.id, key));
  const writeKey = (key: string, value: unknown) =>
    writeSocial(gameKey(game.id, key), value);
  /** This game's keys below a prefix, ready for read and write. */
  const keys = (prefix: string) =>
    socialKeys(gameKey(game.id, prefix)).map((key) => key.slice(scope.length));

  const validSession = (value: unknown): value is StoredSession => {
    const session = value as StoredSession | null;
    return (
      typeof session === "object" &&
      session !== null &&
      Object.hasOwn(game.meta.modes, session.mode) &&
      validSeed(session.seed)
    );
  };
  const loadSession = () =>
    read<StoredSession | null>(
      gameKey(game.id, "session"),
      null,
      (value): value is StoredSession => validSession(value),
    );
  /** A slot starts with its mode: `classic`, `daily:20261016`. */
  const loadGame = (slot: string) =>
    read<R | null>(gameKey(game.id, `game:${slot}`), null, (v): v is R =>
      game.validRun(v, slot.split(":")[0]!),
    );
  const loadStats = () =>
    read<Records>(
      gameKey(game.id, "stats"),
      emptyRecords(game.meta),
      (value): value is Records => validRecords(game.meta, value),
    );

  const snapshotOf = (
    mode: string,
    run: R,
    checkpoint?: SaveSnapshot["checkpoint"],
  ): Snapshot => ({
    ...(game.legacy
      ? { version: 1 as const }
      : { version: 2 as const, gameId: game.id }),
    mode,
    game: run,
    ...(checkpoint ? { checkpoint } : {}),
  });
  /** Blast saves from before checkpoints carry their whole move log. */
  function validProof(run: R, proof: unknown): proof is RunProof {
    if (!game.legacy || !proof || typeof proof !== "object") return false;
    const candidate = proof as RunProof;
    if (
      typeof candidate.runId !== "string" ||
      !candidate.runId ||
      candidate.runId.length > 128 ||
      !game.legacy.validateLog(candidate.moves) ||
      candidate.moves.length !== run.moves
    )
      return false;
    let replayed: R | null = game.newRun("classic", run.seed, run.rulesVersion);
    for (const move of candidate.moves) {
      replayed = game.play(replayed, move);
      if (!replayed) return false;
    }
    return sameRun(run, replayed);
  }
  function loadProof(mode: string, run: R): OwnedProof | null {
    const value = readKey<OwnedProof>(`proof:${mode}:${run.seed}`);
    return value &&
      typeof value.owner === "string" &&
      value.owner.length > 0 &&
      value.mode === mode &&
      value.seed === run.seed &&
      !proofExpired(value) &&
      game.isRanked(mode) &&
      validProof(run, value.proof)
      ? value
      : null;
  }
  /** Resume an owed Daily submission across UTC midnight, but leave ordinary
   * unranked Daily rollover unchanged. Ownership is checked when session loads.
   */
  function initialDailySeed(savedSeed?: number, today = dailySeed()): number {
    if (savedSeed !== undefined && savedSeed <= today) {
      const saved = loadGame(`daily:${savedSeed}`);
      if (saved && loadProof("daily", saved)) return savedSeed;
      // Metadata is only a rollover hint here; MoveJournal performs full replay
      // validation when the hook resumes it. Keep this module independent of the
      // journal (which imports the snapshot/archive guards above).
      const link = readKey<{
        owner?: unknown;
        journalId?: unknown;
        game?: R;
      }>(`automation:local:daily:${savedSeed}`);
      if (
        saved &&
        typeof link?.owner === "string" &&
        link.owner &&
        typeof link.journalId === "string" &&
        link.game &&
        sameRun(link.game, saved)
      ) {
        const journal = readKey<{
          owner?: unknown;
          mode?: unknown;
          seed?: unknown;
          eligible?: unknown;
          state?: R;
          pending?: unknown;
          checkpoint?: { completed?: boolean; state?: R };
        }>(`journal:${link.journalId}`);
        const binding = readKey<{
          owner?: unknown;
          pending?: { snapshot?: Snapshot } | null;
        }>(`automation:binding:${link.owner}:daily`);
        const pendingTerminalSave =
          binding?.owner === link.owner &&
          binding.pending?.snapshot?.mode === "daily" &&
          binding.pending.snapshot.game &&
          sameRun(binding.pending.snapshot.game, saved);
        if (
          journal?.owner === link.owner &&
          journal.mode === "daily" &&
          journal.seed === savedSeed &&
          journal.eligible === true &&
          journal.state &&
          sameRun(journal.state, saved) &&
          (!saved.over ||
            !!journal.pending ||
            pendingTerminalSave ||
            journal.checkpoint?.completed !== true ||
            !journal.checkpoint.state ||
            !sameRun(journal.checkpoint.state, saved))
        )
          return savedSeed;
      }
    }
    return today;
  }
  function validateSnapshot(value: unknown): value is Snapshot {
    if (!value || typeof value !== "object") return false;
    const snapshot = value as Snapshot;
    return (
      snapshot.version === (game.legacy ? 1 : 2) &&
      (!!game.legacy || snapshot.gameId === game.id) &&
      Object.hasOwn(game.meta.modes, snapshot.mode) &&
      game.validRun(snapshot.game, snapshot.mode) &&
      (!snapshot.checkpoint ||
        (game.isRanked(snapshot.mode) &&
          typeof snapshot.checkpoint.runId === "string" &&
          snapshot.checkpoint.runId.length > 0 &&
          snapshot.checkpoint.runId.length <= 128 &&
          Number.isSafeInteger(snapshot.checkpoint.revision) &&
          snapshot.checkpoint.revision >= 0 &&
          snapshot.checkpoint.moves === snapshot.game.moves)) &&
      (!snapshot.proof ||
        (game.isRanked(snapshot.mode) &&
          validProof(snapshot.game, snapshot.proof)))
    );
  }
  function archiveEntries(): { key: string; archive: Archive }[] {
    const entries: { key: string; archive: Archive }[] = [];
    for (const name of keys("archive:")) {
      const key = scope + name;
      try {
        const value = JSON.parse(
          localStorage.getItem(key) ?? "null",
        ) as Archive | null;
        if (
          value &&
          Number.isFinite(value.savedAt) &&
          value.snapshot &&
          Object.hasOwn(game.meta.modes, value.snapshot.mode) &&
          game.validRun(value.snapshot.game, value.snapshot.mode)
        ) {
          entries.push({
            key,
            archive: {
              savedAt: value.savedAt,
              snapshot: snapshotOf(value.snapshot.mode, value.snapshot.game),
            },
          });
        } else localStorage.removeItem(key);
      } catch {
        localStorage.removeItem(key);
      }
    }
    return entries.sort((a, b) => b.archive.savedAt - a.archive.savedAt);
  }
  function archiveLocal(snapshot: Snapshot, preserve?: Archive): Archive {
    // Archives are unranked recovery copies. Never duplicate a potentially huge log.
    const archive: Archive = {
      savedAt: Date.now(),
      snapshot: snapshotOf(snapshot.mode, snapshot.game),
    };
    try {
      const isPinned = (entry: { archive: Archive }) =>
        !!preserve &&
        entry.archive.savedAt === preserve.savedAt &&
        entry.archive.snapshot.mode === preserve.snapshot.mode &&
        sameRun(entry.archive.snapshot.game, preserve.snapshot.game);
      const previous = archiveEntries();
      // A second losing slot must not evict the active board we just preserved.
      previous.sort(
        (a, b) =>
          Number(isPinned(b)) - Number(isPinned(a)) ||
          b.archive.savedAt - a.archive.savedAt,
      );
      // Free the reserved fifth slot BEFORE writing, including legacy overflow.
      for (const entry of previous.splice(MAX_LOCAL_ARCHIVES - 1))
        localStorage.removeItem(entry.key);
      // Migrate remaining legacy archives without keeping their embedded proofs.
      for (const entry of previous) {
        if (
          localStorage.getItem(entry.key) !== JSON.stringify(entry.archive) &&
          !writeKey(entry.key.slice(scope.length), entry.archive)
        ) {
          if (isPinned(entry))
            throw new Error("Couldn't retain current recovery copy");
          localStorage.removeItem(entry.key);
        }
      }
      const key = `archive:${archive.savedAt}:${clientId()}`;
      while (!writeKey(key, archive)) {
        const index = previous.map(isPinned).lastIndexOf(false);
        if (index < 0) throw new Error("Storage full");
        const [oldest] = previous.splice(index, 1);
        localStorage.removeItem(oldest.key);
      }
      return archive;
    } catch {
      // Callers must archive successfully before adopting/replacing any board.
      throw new Error(
        "Couldn't preserve a local copy. Export your saves before replacing this game.",
      );
    }
  }
  function recentArchives(): Archive[] {
    try {
      return archiveEntries()
        .slice(0, MAX_LOCAL_ARCHIVES)
        .map(({ archive }) => archive);
    } catch {
      return [];
    }
  }
  return {
    game,
    readKey,
    writeKey,
    keys,
    validSession,
    loadSession,
    loadGame,
    loadStats,
    snapshotOf,
    validProof,
    loadProof,
    initialDailySeed,
    validateSnapshot,
    archiveLocal,
    recentArchives,
  };
}
export type GameStore<R extends BaseRun = BaseRun> = ReturnType<
  typeof gameStore<R>
>;
