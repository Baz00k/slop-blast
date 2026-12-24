import type { GameId } from "./games/contract";
import { DEFAULT_GAME } from "./games/game";
export const STORAGE_PREFIX = "slop:alpha3:";

export type Theme = "classic" | "bloom" | "mono";
export type Settings = { theme: Theme; sound: boolean; haptics: boolean };
/** Every browser key that belongs to a game is built here. Blast keeps the
 * bare names it had when it was alone; any other game gets its own namespace. */
export const gameKey = (id: GameId, key: string) =>
  id === DEFAULT_GAME ? key : `${id}:${key}`;

export function validSettings(value: unknown): value is Settings {
  return (
    typeof value === "object" &&
    value !== null &&
    "theme" in value &&
    (value.theme === "classic" ||
      value.theme === "bloom" ||
      value.theme === "mono") &&
    "sound" in value &&
    typeof value.sound === "boolean" &&
    "haptics" in value &&
    typeof value.haptics === "boolean"
  );
}

export function read<T>(
  key: string,
  fallback: T,
  valid: (v: unknown) => v is T,
): T {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(`${STORAGE_PREFIX}${key}`) ?? "null",
    );
    return valid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}
export function save(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
export function loadSettings(): Settings {
  return read(
    "settings",
    { theme: "classic", sound: false, haptics: true },
    validSettings,
  );
}
export function dailySeed(date = new Date()): number {
  return Number(date.toISOString().slice(0, 10).replaceAll("-", ""));
}
export function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] || 1;
}
