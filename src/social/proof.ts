import { validateGameState, type GameState } from "../game/engine";
import { validateReplayMoves, verifyReplay } from "../game/replay";
import type { RunProof, SaveSnapshot } from "../social-types";
import { dailySeed, loadGame, STORAGE_PREFIX } from "../storage";
import { clientId } from "./id";
export const SOCIAL_PREFIX = "slop:social:v1:";
export type OwnedProof = {
  owner: string;
  mode: SaveSnapshot["mode"];
  seed: number;
  proof: RunProof;
  /** Local-only expiry hint. Never included in cloud snapshots or exports. */
  expiresAt?: number;
};
export const gameSlot = (mode: SaveSnapshot["mode"], seed: number) =>
  `${mode}:${seed}`;
export const localSlot = (mode: SaveSnapshot["mode"], seed: number) =>
  mode === "classic" ? "classic" : gameSlot(mode, seed);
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
export function sameGame(a: GameState, b: GameState): boolean {
  return (
    (Object.keys(a) as (keyof GameState)[]).every(
      (key) => JSON.stringify(a[key]) === JSON.stringify(b[key]),
    ) &&
    (Object.keys(b) as (keyof GameState)[]).every(
      (key) => JSON.stringify(a[key]) === JSON.stringify(b[key]),
    )
  );
}
export function validProof(game: GameState, proof: unknown): proof is RunProof {
  if (!proof || typeof proof !== "object") return false;
  const candidate = proof as RunProof;
  if (
    typeof candidate.runId !== "string" ||
    !candidate.runId ||
    candidate.runId.length > 128 ||
    !validateReplayMoves(candidate.moves)
  )
    return false;
  if (candidate.moves.length !== game.moves) return false;
  try {
    return sameGame(
      game,
      verifyReplay(game.seed, candidate.moves, {
        requireTerminal: false,
        rulesVersion: game.rulesVersion,
      }),
    );
  } catch {
    return false;
  }
}
export function loadProof(
  mode: SaveSnapshot["mode"],
  game: GameState,
): OwnedProof | null {
  const value = readSocial<OwnedProof>(`proof:${gameSlot(mode, game.seed)}`);
  return value &&
    typeof value.owner === "string" &&
    value.owner.length > 0 &&
    value.mode === mode &&
    value.seed === game.seed &&
    !proofExpired(value) &&
    mode !== "challenge" &&
    validProof(game, value.proof)
    ? value
    : null;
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
/** Resume an owed Daily submission across UTC midnight, but leave ordinary
 * unranked Daily rollover unchanged. Ownership is checked when session loads.
 */
export function initialDailySeed(
  savedSeed?: number,
  today = dailySeed(),
): number {
  if (savedSeed !== undefined && savedSeed <= today) {
    const game = loadGame(localSlot("daily", savedSeed));
    if (game && loadProof("daily", game)) return savedSeed;
    // Metadata is only a rollover hint here; MoveJournal performs full replay
    // validation when the hook resumes it. Keep this module independent of the
    // journal (which imports the snapshot/archive guards above).
    const link = readSocial<{
      owner?: unknown;
      journalId?: unknown;
      game?: GameState;
    }>(`automation:local:daily:${savedSeed}`);
    if (
      game &&
      typeof link?.owner === "string" &&
      link.owner &&
      typeof link.journalId === "string" &&
      link.game &&
      sameGame(link.game, game)
    ) {
      const journal = readSocial<{
        owner?: unknown;
        mode?: unknown;
        seed?: unknown;
        eligible?: unknown;
        state?: GameState;
        pending?: unknown;
        checkpoint?: { completed?: boolean; state?: GameState };
      }>(`journal:${link.journalId}`);
      const binding = readSocial<{
        owner?: unknown;
        pending?: { snapshot?: SaveSnapshot } | null;
      }>(`automation:binding:${link.owner}:daily`);
      const pendingTerminalSave =
        binding?.owner === link.owner &&
        binding.pending?.snapshot?.mode === "daily" &&
        binding.pending.snapshot.game &&
        sameGame(binding.pending.snapshot.game, game);
      if (
        journal?.owner === link.owner &&
        journal.mode === "daily" &&
        journal.seed === savedSeed &&
        journal.eligible === true &&
        journal.state &&
        sameGame(journal.state, game) &&
        (!game.over ||
          !!journal.pending ||
          pendingTerminalSave ||
          journal.checkpoint?.completed !== true ||
          !journal.checkpoint.state ||
          !sameGame(journal.checkpoint.state, game))
      )
        return savedSeed;
    }
  }
  return today;
}
export function validateSnapshot(value: unknown): value is SaveSnapshot {
  if (!value || typeof value !== "object") return false;
  const snapshot = value as SaveSnapshot;
  return (
    snapshot.version === 1 &&
    ["classic", "daily", "challenge"].includes(snapshot.mode) &&
    validateGameState(snapshot.game) &&
    (!snapshot.checkpoint ||
      (snapshot.mode !== "challenge" &&
        typeof snapshot.checkpoint.runId === "string" &&
        snapshot.checkpoint.runId.length > 0 &&
        snapshot.checkpoint.runId.length <= 128 &&
        Number.isSafeInteger(snapshot.checkpoint.revision) &&
        snapshot.checkpoint.revision >= 0 &&
        snapshot.checkpoint.moves === snapshot.game.moves)) &&
    (!snapshot.proof ||
      (snapshot.mode !== "challenge" &&
        validProof(snapshot.game, snapshot.proof)))
  );
}
export type LocalArchive = { savedAt: number; snapshot: SaveSnapshot };
function archiveEntries(): { key: string; archive: LocalArchive }[] {
  const entries: { key: string; archive: LocalArchive }[] = [];
  for (const key of socialKeys("archive:")) {
    try {
      const value = JSON.parse(
        localStorage.getItem(key) ?? "null",
      ) as LocalArchive | null;
      if (
        value &&
        Number.isFinite(value.savedAt) &&
        value.snapshot &&
        validateGameState(value.snapshot.game) &&
        ["classic", "daily", "challenge"].includes(value.snapshot.mode)
      ) {
        entries.push({
          key,
          archive: {
            savedAt: value.savedAt,
            snapshot: {
              version: 1,
              mode: value.snapshot.mode,
              game: value.snapshot.game,
            },
          },
        });
      } else localStorage.removeItem(key);
    } catch {
      localStorage.removeItem(key);
    }
  }
  return entries.sort((a, b) => b.archive.savedAt - a.archive.savedAt);
}
export function archiveLocal(
  snapshot: SaveSnapshot,
  preserve?: LocalArchive,
): LocalArchive {
  // Archives are unranked recovery copies. Never duplicate a potentially huge log.
  const archive: LocalArchive = {
    savedAt: Date.now(),
    snapshot: {
      version: 1,
      mode: snapshot.mode,
      game: snapshot.game,
    },
  };
  try {
    const isPinned = (entry: { archive: LocalArchive }) =>
      !!preserve &&
      entry.archive.savedAt === preserve.savedAt &&
      entry.archive.snapshot.mode === preserve.snapshot.mode &&
      sameGame(entry.archive.snapshot.game, preserve.snapshot.game);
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
        !writeSocial(entry.key.slice(SOCIAL_PREFIX.length), entry.archive)
      ) {
        if (isPinned(entry))
          throw new Error("Couldn't retain current recovery copy");
        localStorage.removeItem(entry.key);
      }
    }
    const key = `archive:${archive.savedAt}:${clientId()}`;
    while (!writeSocial(key, archive)) {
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
/** Archives export through the existing importer; ranking proof is deliberately omitted. */
export function archiveBackup(archive: LocalArchive): string {
  const { mode, game } = archive.snapshot;
  return JSON.stringify(
    {
      format: "slop-blast-backup",
      version: 2,
      exportedAt: new Date(archive.savedAt).toISOString(),
      entries: {
        [`${STORAGE_PREFIX}game:${localSlot(mode, game.seed)}`]:
          JSON.stringify(game),
        [`${STORAGE_PREFIX}session`]: JSON.stringify({ mode, seed: game.seed }),
      },
    },
    null,
    2,
  );
}
export function recentArchives(): LocalArchive[] {
  try {
    return archiveEntries()
      .slice(0, MAX_LOCAL_ARCHIVES)
      .map(({ archive }) => archive);
  } catch {
    return [];
  }
}
export function downloadArchive(archive: LocalArchive) {
  const url = URL.createObjectURL(
    new Blob([archiveBackup(archive)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `slop-blast-game-${new Date(archive.savedAt).toISOString().replaceAll(":", "-")}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
