import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportBackup, parseBackup, restoreBackup } from "./backup";
import { newGame } from "./game/engine";

describe("portable save backups", () => {
  let values: Map<string, string>;
  beforeEach(() => {
    values = new Map();
    vi.stubGlobal("localStorage", {
      get length() {
        return values.size;
      },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  it("exports, validates and restores runs and records", () => {
    const game = newGame(123);
    values.set("slop:game:classic", JSON.stringify(game));
    values.set(
      "slop:stats",
      JSON.stringify({ best: 100, combo: 2, games: 1, lines: 5 }),
    );
    values.set("unrelated", "not exported");
    const backup = exportBackup();
    expect(parseBackup(backup).entries.unrelated).toBeUndefined();
    values.clear();
    restoreBackup(backup);
    expect(JSON.parse(values.get("slop:game:classic")!)).toEqual(game);
    expect(JSON.parse(values.get("slop:stats")!).best).toBe(100);
  });
  it("rejects unsupported formats, malformed data and unknown keys before writing", () => {
    for (const text of [
      "{",
      "null",
      "{}",
      JSON.stringify({ format: "slop-blast-backup", version: 2, entries: {} }),
      JSON.stringify({
        format: "slop-blast-backup",
        version: 1,
        entries: { unrelated: "1" },
      }),
      JSON.stringify({
        format: "slop-blast-backup",
        version: 1,
        entries: { "slop:game:classic": "{}" },
      }),
    ]) {
      expect(() => restoreBackup(text)).toThrow();
      expect(values.size).toBe(0);
    }
  });
  it("rejects oversized files", () =>
    expect(() => parseBackup(" ".repeat(2_000_001))).toThrow("too large"));
  it("keeps unrelated browser data unchanged on restore", () => {
    values.set("slop:game:classic", JSON.stringify(newGame(1)));
    const text = exportBackup();
    values.set("unrelated", "keep me");
    restoreBackup(text);
    expect(values.get("unrelated")).toBe("keep me");
  });
  it("round-trips more than 200 historical runs and refuses unimportable exports", () => {
    const game = JSON.stringify(newGame(1));
    for (let i = 1; i <= 201; i++) values.set(`slop:game:challenge:${i}`, game);
    expect(Object.keys(parseBackup(exportBackup()).entries)).toHaveLength(201);
    for (let i = 202; i <= 2001; i++)
      values.set(`slop:game:challenge:${i}`, game);
    expect(() => exportBackup()).toThrow("Invalid backup size");
  });
  it("rolls successful writes back in reverse order when quota runs out", () => {
    const original = {
      "slop:stats":
        JSON.stringify({ best: 1, combo: 0, games: 0, lines: 0 }) +
        " ".repeat(300),
      "slop:appearance": JSON.stringify({ skin: "gem", autoSkins: true }),
    };
    for (const [key, value] of Object.entries(original)) values.set(key, value);
    const quota = [...values.values()].reduce(
      (sum, value) => sum + value.length,
      0,
    );
    const entries = {
      "slop:stats": JSON.stringify({ best: 99, combo: 0, games: 0, lines: 0 }),
      "slop:appearance":
        JSON.stringify({ skin: "candy", autoSkins: false }) + " ".repeat(200),
      "slop:game:classic": JSON.stringify(newGame(123)),
    };
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        const nextSize =
          [...values.entries()]
            .filter(([k]) => k !== key)
            .reduce((sum, [, v]) => sum + v.length, 0) + value.length;
        if (nextSize > quota) throw new Error("Quota exceeded");
        values.set(key, value);
      },
      removeItem: (key: string) => values.delete(key),
    });
    expect(() =>
      restoreBackup(
        JSON.stringify({ format: "slop-blast-backup", version: 1, entries }),
      ),
    ).toThrow("Quota exceeded");
    expect(Object.fromEntries(values)).toEqual(original);
  });
});
