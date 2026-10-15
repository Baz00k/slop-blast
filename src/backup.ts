import { validateGameState } from "./game/engine";
import { validAppearance } from "./skins";
import type { Settings, Stats } from "./storage";

type Backup = {
  format: "slop-blast-backup";
  version: 1;
  exportedAt: string;
  entries: Record<string, string>;
};
const MAX_BYTES = 2_000_000;
function validValue(key: string, value: unknown): boolean {
  if (key.startsWith("slop:game:")) return validateGameState(value);
  if (key === "slop:appearance") return validAppearance(value);
  if (key === "slop:settings") {
    const s = value as Settings | null;
    return (
      !!s &&
      ["classic", "bloom", "mono"].includes(s.theme) &&
      typeof s.sound === "boolean" &&
      typeof s.haptics === "boolean"
    );
  }
  if (key === "slop:stats") {
    const s = value as Stats | null;
    return (
      !!s &&
      [s.best, s.combo, s.games, s.lines].every(
        (v) => Number.isSafeInteger(v) && v >= 0,
      )
    );
  }
  if (key === "slop:session") {
    const s = value as { mode: string; seed: number } | null;
    return (
      !!s &&
      ["classic", "daily", "challenge"].includes(s.mode) &&
      Number.isInteger(s.seed) &&
      s.seed >= 0 &&
      s.seed <= 0xffffffff
    );
  }
  return false;
}
export function parseBackup(text: string): Backup {
  if (text.length > MAX_BYTES) throw new Error("Backup is too large.");
  const backup = JSON.parse(text) as Backup;
  if (
    !backup ||
    backup.format !== "slop-blast-backup" ||
    backup.version !== 1 ||
    !backup.entries ||
    typeof backup.entries !== "object" ||
    Array.isArray(backup.entries)
  )
    throw new Error("Not a supported Slop Blast backup.");
  const entries = Object.entries(backup.entries);
  if (!entries.length || entries.length > 2000)
    throw new Error("Invalid backup size.");
  for (const [key, raw] of entries) {
    if (
      !/^slop:(game:(classic|daily:\d{1,10}|challenge:\d{1,10})|settings|stats|session|appearance)$/.test(
        key,
      ) ||
      typeof raw !== "string" ||
      !validValue(key, JSON.parse(raw))
    )
      throw new Error("Backup contains invalid game data.");
  }
  return backup;
}
export function exportBackup(): string {
  const entries: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith("slop:")) continue;
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    try {
      if (validValue(key, JSON.parse(raw))) entries[key] = raw;
    } catch {
      /* Skip old corrupt entries. */
    }
  }
  const text = JSON.stringify(
    {
      format: "slop-blast-backup",
      version: 1,
      exportedAt: new Date().toISOString(),
      entries,
    },
    null,
    2,
  );
  // Never offer a download that our own importer cannot read.
  parseBackup(text);
  return text;
}
/** Validate first and roll back any partial writes if browser storage is full. */
export function restoreBackup(text: string): void {
  const backup = parseBackup(text);
  const previous = Object.fromEntries(
    Object.keys(backup.entries).map((key) => [key, localStorage.getItem(key)]),
  );
  const written: string[] = [];
  try {
    for (const [key, value] of Object.entries(backup.entries)) {
      localStorage.setItem(key, value);
      written.push(key);
    }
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
