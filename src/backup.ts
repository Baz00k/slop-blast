import type { GameId } from "./games/contract";
import { DEFAULT_GAME, type BaseRun } from "./games/game";
import {
  socialKeys,
  SOCIAL_PREFIX,
  type GameStore,
  type LocalArchive,
} from "./social/proof";
import { validRecords } from "./games/records";
import { gameKey, STORAGE_PREFIX, validSettings } from "./storage";

const FORMAT = "slop-blast-backup";
const MAX_BYTES = 2_000_000;
const MAX_ENTRIES = 2000;
/** Raw values under their full browser keys, whichever version they came in. */
type Backup = {
  format: typeof FORMAT;
  version: 2 | 3;
  exportedAt?: string;
  entries: Record<string, string>;
};
type Section = Record<string, string>;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Exports and restores the given games plus the shared settings. Version 3
 * keeps one section per game; version 2 files hold Blast under its full keys.
 * Sections of games this build does not know are left out, and stored data of
 * such games is never touched. */
export function backups(stores: readonly GameStore<never>[]) {
  const byId = new Map<GameId, GameStore>(
    stores.map((store) => [store.game.id, store as unknown as GameStore]),
  );
  function validValue(store: GameStore, key: string, value: unknown): boolean {
    const { game } = store;
    if (key === "session") return store.validSession(value);
    if (key === "stats") return validRecords(game.meta, value);
    // Blast's preferences had a key of their own before other games existed.
    if (key === (game.legacy ? "appearance" : "settings"))
      return !!game.validateSettings?.(value);
    const [name, mode = "", seed] = key.split(":");
    return (
      name === "game" &&
      Object.hasOwn(game.meta.modes, mode) &&
      key === `game:${game.slot(mode, Number(seed))}` &&
      game.validRun(value, mode)
    );
  }
  function validEntry(key: string, raw: unknown): boolean {
    if (typeof raw !== "string" || !key.startsWith(STORAGE_PREFIX))
      return false;
    const value: unknown = JSON.parse(raw);
    const name = key.slice(STORAGE_PREFIX.length);
    if (name === "settings") return validSettings(value);
    for (const store of byId.values()) {
      const scope = gameKey(store.game.id, "");
      if (
        name.startsWith(scope) &&
        validValue(store, name.slice(scope.length), value)
      )
        return true;
    }
    return false;
  }

  /** Blast's retired modes. Older backups hold their games under bare keys. */
  function retiredEntry(key: string, raw: unknown): boolean {
    const legacy = byId.get(DEFAULT_GAME)?.game;
    if (!legacy || typeof raw !== "string" || !key.startsWith(STORAGE_PREFIX))
      return false;
    const [name, mode = ""] = key.slice(STORAGE_PREFIX.length).split(":");
    if (name === "game") return legacy.isRetired(mode);
    if (name !== "session") return false;
    const session: unknown = JSON.parse(raw);
    return (
      record(session) &&
      typeof session.mode === "string" &&
      legacy.isRetired(session.mode)
    );
  }

  function parseBackup(text: string): Backup {
    if (text.length > MAX_BYTES) throw new Error("Backup is too large.");
    const backup: unknown = JSON.parse(text);
    if (
      !record(backup) ||
      backup.format !== FORMAT ||
      ("exportedAt" in backup && typeof backup.exportedAt !== "string") ||
      !(backup.version === 2
        ? record(backup.entries)
        : backup.version === 3 &&
          record(backup.games) &&
          Object.values(backup.games).every(record))
    )
      throw new Error("Not a supported Slop Arcade backup.");
    const found: [string, unknown][] =
      backup.version === 2
        ? Object.entries(backup.entries as object)
        : [
            ...("settings" in backup
              ? [
                  [`${STORAGE_PREFIX}settings`, backup.settings] as [
                    string,
                    unknown,
                  ],
                ]
              : []),
            ...Object.entries(backup.games as Record<string, Section>)
              .filter(([id]) => byId.has(id))
              .flatMap(([id, section]) =>
                Object.entries(section).map(([key, raw]): [string, unknown] => [
                  STORAGE_PREFIX + gameKey(id, key),
                  raw,
                ]),
              ),
          ];
    if (!found.length || found.length > MAX_ENTRIES)
      throw new Error("Invalid backup size.");
    const entries: Record<string, string> = {};
    for (const [key, raw] of found) {
      if (retiredEntry(key, raw)) continue;
      if (!validEntry(key, raw))
        throw new Error("Backup contains invalid game data.");
      Object.defineProperty(entries, key, { value: raw, enumerable: true });
    }
    if (!Object.keys(entries).length)
      throw new Error(
        "This backup only holds games that are no longer offered.",
      );
    return {
      format: FORMAT,
      version: backup.version as 2 | 3,
      entries,
      ...(typeof backup.exportedAt === "string"
        ? { exportedAt: backup.exportedAt }
        : {}),
    };
  }
  function serialize(
    exportedAt: Date,
    games: Record<GameId, Section>,
    settings?: string,
  ): string {
    const text = JSON.stringify(
      {
        format: FORMAT,
        version: 3,
        exportedAt: exportedAt.toISOString(),
        ...(settings ? { settings } : {}),
        games,
      },
      null,
      2,
    );
    // Never offer a download that our own importer cannot read.
    parseBackup(text);
    return text;
  }
  function exportBackup(): string {
    let settings: string | undefined;
    const games: Record<GameId, Section> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      const raw = key && localStorage.getItem(key);
      if (!key || !raw) continue;
      try {
        if (!validEntry(key, raw)) continue;
      } catch {
        continue; // Skip old corrupt entries.
      }
      const name = key.slice(STORAGE_PREFIX.length);
      if (name === "settings") {
        settings = raw;
        continue;
      }
      const id =
        [...byId.keys()].find((id) => name.startsWith(`${id}:`)) ??
        [...byId.keys()].find((id) => gameKey(id, "") === "")!;
      (games[id] ??= {})[name.slice(gameKey(id, "").length)] = raw;
    }
    return serialize(new Date(), games, settings);
  }
  /** Recovery copies export through the same importer. Ranking authority is
   * deliberately left out. */
  function archiveBackup<R extends BaseRun>(
    store: GameStore<R>,
    archive: LocalArchive<R>,
  ): string {
    const { mode, game } = archive.snapshot;
    return serialize(new Date(archive.savedAt), {
      [store.game.id]: {
        [`game:${store.game.slot(mode, game.seed)}`]: JSON.stringify(game),
        session: JSON.stringify({ mode, seed: game.seed }),
      },
    });
  }
  /** Ownership links and account bindings of the restored slots. Without them a
   * restored board is an ordinary guest game, never someone's ranked run. */
  function authorityKeys(keys: string[]): string[] {
    const owned: string[] = [];
    for (const { game } of byId.values()) {
      const prefix = STORAGE_PREFIX + gameKey(game.id, "game:");
      for (const key of keys) {
        if (!key.startsWith(prefix)) continue;
        const slot = key.slice(prefix.length);
        owned.push(
          SOCIAL_PREFIX + gameKey(game.id, `automation:local:${slot}`),
          ...socialKeys(gameKey(game.id, "automation:binding:")).filter(
            (binding) => binding.endsWith(`:${slot.split(":")[0]}`),
          ),
        );
      }
    }
    return [...new Set(owned)];
  }
  /** Validate first and roll back any partial writes if browser storage is
   * full. Mark this tab's coordinator stale before calling and reload after:
   * other tabs stop by themselves once they see the restored keys change. */
  function restoreBackup(text: string): void {
    const { entries } = parseBackup(text);
    const authority = authorityKeys(Object.keys(entries));
    const previous = Object.fromEntries(
      [...Object.keys(entries), ...authority].map((key) => [
        key,
        localStorage.getItem(key),
      ]),
    );
    const written: string[] = [];
    try {
      for (const [key, value] of Object.entries(entries)) {
        localStorage.setItem(key, value);
        written.push(key);
      }
      for (const key of authority)
        if (previous[key] !== null) localStorage.removeItem(key);
    } catch (error) {
      // Undo later expansions before restoring earlier, larger values.
      for (const key of written.reverse()) {
        const value = previous[key];
        try {
          if (value === null) localStorage.removeItem(key);
          else localStorage.setItem(key, value);
        } catch {
          /* Storage may remain unavailable. */
        }
      }
      throw error;
    }
  }
  return { parseBackup, exportBackup, archiveBackup, restoreBackup };
}
