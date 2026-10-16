import { validateGameState, type GameState } from "./game/engine";
export const STORAGE_PREFIX = "slop:alpha3:";

export type Theme = "classic" | "bloom" | "mono";
export type Settings = { theme: Theme; sound: boolean; haptics: boolean };
export type Stats = {
  best: number;
  games: number;
  lines: number;
  combo: number;
};
export const defaultStats: Stats = { best: 0, games: 0, lines: 0, combo: 0 };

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
export function loadGame(key: string): GameState | null {
  return read<GameState | null>(`game:${key}`, null, (v): v is GameState =>
    validateGameState(v),
  );
}
export function loadSettings(): Settings {
  return read(
    "settings",
    { theme: "classic", sound: false, haptics: true },
    (v): v is Settings => {
      const s = v as Settings | null;
      return (
        !!s &&
        ["classic", "bloom", "mono"].includes(s.theme) &&
        typeof s.sound === "boolean" &&
        typeof s.haptics === "boolean"
      );
    },
  );
}
export function loadStats(): Stats {
  return read("stats", defaultStats, (v): v is Stats => {
    if (!v || typeof v !== "object") return false;
    return ["best", "games", "lines", "combo"].every(
      (k) =>
        Number.isSafeInteger((v as Record<string, unknown>)[k]) &&
        Number((v as Record<string, unknown>)[k]) >= 0,
    );
  });
}
export function dailySeed(date = new Date()): number {
  return Number(date.toISOString().slice(0, 10).replaceAll("-", ""));
}
export function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] || 1;
}
export function challengeSeed(): number | null {
  const value = new URLSearchParams(location.search).get("seed");
  return value &&
    /^\d{1,10}$/.test(value) &&
    Number(value) > 0 &&
    Number(value) <= 0xffffffff
    ? Number(value)
    : null;
}
