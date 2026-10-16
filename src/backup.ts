import { validateGameState } from "./game/engine";
import { validAppearance } from "./skins";
import { STORAGE_PREFIX, validSettings, validStats } from "./storage";

type Backup = {
  format: "slop-blast-backup";
  version: 2;
  exportedAt?: string;
  entries: Record<string, string>;
};
const MAX_BYTES = 2_000_000;
function validValue(key: string, value: unknown): boolean {
  if (!key.startsWith(STORAGE_PREFIX)) return false;
  key = key.slice(STORAGE_PREFIX.length);
  if (/^game:(classic|daily:\d{1,10}|challenge:\d{1,10})$/.test(key))
    return validateGameState(value);
  if (key === "appearance") return validAppearance(value);
  if (key === "settings") return validSettings(value);
  if (key === "stats") return validStats(value);
  if (key === "session") {
    return (
      typeof value === "object" &&
      value !== null &&
      "mode" in value &&
      (value.mode === "classic" ||
        value.mode === "daily" ||
        value.mode === "challenge") &&
      "seed" in value &&
      typeof value.seed === "number" &&
      Number.isInteger(value.seed) &&
      value.seed >= 0 &&
      value.seed <= 0xffffffff
    );
  }
  return false;
}
export function parseBackup(text: string): Backup {
  if (text.length > MAX_BYTES) throw new Error("Backup is too large.");
  const backup: unknown = JSON.parse(text);
  if (
    typeof backup !== "object" ||
    backup === null ||
    !("format" in backup) ||
    backup.format !== "slop-blast-backup" ||
    !("version" in backup) ||
    backup.version !== 2 ||
    !("entries" in backup) ||
    !backup.entries ||
    typeof backup.entries !== "object" ||
    Array.isArray(backup.entries) ||
    ("exportedAt" in backup && typeof backup.exportedAt !== "string")
  )
    throw new Error("Not a supported Slop Blast backup.");
  const entries = Object.entries(backup.entries);
  if (!entries.length || entries.length > 2000)
    throw new Error("Invalid backup size.");
  const validated: Record<string, string> = {};
  for (const [key, raw] of entries) {
    if (typeof raw !== "string" || !validValue(key, JSON.parse(raw)))
      throw new Error("Backup contains invalid game data.");
    Object.defineProperty(validated, key, { value: raw, enumerable: true });
  }
  return {
    format: "slop-blast-backup",
    version: 2,
    entries: validated,
    ...("exportedAt" in backup && typeof backup.exportedAt === "string"
      ? { exportedAt: backup.exportedAt }
      : {}),
  };
}
export function exportBackup(): string {
  const entries: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(STORAGE_PREFIX)) continue;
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
      version: 2,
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
