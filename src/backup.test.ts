import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportBackup, parseBackup, restoreBackup } from "./backup";
import { newGame } from "./game/engine";
import { skins } from "./skins";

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
    values.set("slop:alpha3:game:classic", JSON.stringify(game));
    values.set(
      "slop:alpha3:stats",
      JSON.stringify({ best: 100, combo: 2, games: 1, lines: 5 }),
    );
    values.set("unrelated", "not exported");
    const backup = exportBackup();
    expect(parseBackup(backup).version).toBe(2);
    expect(parseBackup(backup).entries.unrelated).toBeUndefined();
    values.clear();
    restoreBackup(backup);
    expect(JSON.parse(values.get("slop:alpha3:game:classic")!)).toEqual(game);
    expect(JSON.parse(values.get("slop:alpha3:stats")!).best).toBe(100);
  });
  it("rejects legacy versions and prefixes and excludes them from exports", () => {
    const raw = JSON.stringify(newGame(123));
    values.set("slop:game:classic", raw);
    values.set("slop:alpha2:game:classic", raw);
    values.set("slop:alpha3:game:classic", raw);
    expect(Object.keys(parseBackup(exportBackup()).entries)).toEqual([
      "slop:alpha3:game:classic",
    ]);
    for (const [version, key] of [
      [1, "slop:alpha3:game:classic"],
      [2, "slop:game:classic"],
      [2, "slop:alpha2:game:classic"],
    ] as const) {
      expect(() =>
        restoreBackup(
          JSON.stringify({
            format: "slop-blast-backup",
            version,
            entries: { [key]: raw },
          }),
        ),
      ).toThrow();
    }
  });
  it("round-trips all three themes and eleven skins without changing preferences", () => {
    values.set("slop:alpha3:game:classic", JSON.stringify(newGame(123)));
    for (const theme of ["classic", "bloom", "mono"])
      for (const { id: skin } of skins) {
        const settings = { theme, sound: true, haptics: false };
        const appearance = { skin, autoSkins: false };
        values.set("slop:alpha3:settings", JSON.stringify(settings));
        values.set("slop:alpha3:appearance", JSON.stringify(appearance));
        const text = exportBackup();
        values.clear();
        restoreBackup(text);
        expect(JSON.parse(values.get("slop:alpha3:settings")!)).toEqual(
          settings,
        );
        expect(JSON.parse(values.get("slop:alpha3:appearance")!)).toEqual(
          appearance,
        );
      }
  });
  it("rejects unsupported formats, malformed data and unknown keys before writing", () => {
    for (const text of [
      "{",
      "null",
      "{}",
      JSON.stringify({ format: "slop-blast-backup", version: 2, entries: {} }),
      JSON.stringify({
        format: "slop-blast-backup",
        version: 2,
        entries: { unrelated: "1" },
      }),
      JSON.stringify({
        format: "slop-blast-backup",
        version: 2,
        entries: { "slop:alpha3:game:classic": "{}" },
      }),
    ]) {
      expect(() => restoreBackup(text)).toThrow();
      expect(values.size).toBe(0);
    }
  });
  it("rejects oversized files", () =>
    expect(() => parseBackup(" ".repeat(2_000_001))).toThrow("too large"));
  it("validates backup metadata and treats every entry as unknown input", () => {
    const entries = { "slop:alpha3:game:classic": JSON.stringify(newGame(1)) };
    expect(() =>
      parseBackup(
        JSON.stringify({
          format: "slop-blast-backup",
          version: 2,
          exportedAt: {},
          entries,
        }),
      ),
    ).toThrow("Not a supported");
    for (const value of [null, true, 1, "classic", [], { theme: "classic" }]) {
      expect(() =>
        parseBackup(
          JSON.stringify({
            format: "slop-blast-backup",
            version: 2,
            entries: {
              ...entries,
              "slop:alpha3:settings": JSON.stringify(value),
            },
          }),
        ),
      ).toThrow("invalid game data");
    }
  });
  it("round-trips an empty-board seeded Daily run", () => {
    const game = newGame(20261015);
    expect(game.board.flat().every((cell) => cell === 0)).toBe(true);
    values.set("slop:alpha3:game:daily:20261015", JSON.stringify(game));
    const text = exportBackup();
    values.clear();
    restoreBackup(text);
    expect(JSON.parse(values.get("slop:alpha3:game:daily:20261015")!)).toEqual(
      game,
    );
  });
  it("validates every entry before writing any entry", () => {
    const original = JSON.stringify(newGame(1));
    values.set("slop:alpha3:game:classic", original);
    expect(() =>
      restoreBackup(
        JSON.stringify({
          format: "slop-blast-backup",
          version: 2,
          entries: {
            "slop:alpha3:game:classic": JSON.stringify(newGame(2)),
            "slop:alpha3:settings": JSON.stringify({
              theme: "unknown",
              sound: true,
              haptics: false,
            }),
          },
        }),
      ),
    ).toThrow("invalid game data");
    expect(Object.fromEntries(values)).toEqual({
      "slop:alpha3:game:classic": original,
    });
  });
  it("keeps unrelated browser data unchanged on restore", () => {
    values.set("slop:alpha3:game:classic", JSON.stringify(newGame(1)));
    const text = exportBackup();
    values.set("unrelated", "keep me");
    restoreBackup(text);
    expect(values.get("unrelated")).toBe("keep me");
  });
  it("round-trips more than 200 historical runs and refuses unimportable exports", () => {
    const game = JSON.stringify(newGame(1));
    for (let i = 1; i <= 201; i++)
      values.set(`slop:alpha3:game:challenge:${i}`, game);
    expect(Object.keys(parseBackup(exportBackup()).entries)).toHaveLength(201);
    for (let i = 202; i <= 2001; i++)
      values.set(`slop:alpha3:game:challenge:${i}`, game);
    expect(() => exportBackup()).toThrow("Invalid backup size");
  });
  it("rolls successful writes back in reverse order when quota runs out", () => {
    const original = {
      "slop:alpha3:stats":
        JSON.stringify({ best: 1, combo: 0, games: 0, lines: 0 }) +
        " ".repeat(300),
      "slop:alpha3:appearance": JSON.stringify({
        skin: "gem",
        autoSkins: true,
      }),
    };
    for (const [key, value] of Object.entries(original)) values.set(key, value);
    const quota = [...values.values()].reduce(
      (sum, value) => sum + value.length,
      0,
    );
    const entries = {
      "slop:alpha3:stats": JSON.stringify({
        best: 99,
        combo: 0,
        games: 0,
        lines: 0,
      }),
      "slop:alpha3:appearance":
        JSON.stringify({ skin: "candy", autoSkins: false }) + " ".repeat(200),
      "slop:alpha3:game:classic": JSON.stringify(newGame(123)),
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
        JSON.stringify({ format: "slop-blast-backup", version: 2, entries }),
      ),
    ).toThrow("Quota exceeded");
    expect(Object.fromEntries(values)).toEqual(original);
  });
  it("removes newly introduced keys on a partial restore failure", () => {
    values.set("unrelated", "untouched");
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (key === "slop:alpha3:game:classic")
          throw new Error("Quota exceeded");
        values.set(key, value);
      },
      removeItem: (key: string) => values.delete(key),
    });
    expect(() =>
      restoreBackup(
        JSON.stringify({
          format: "slop-blast-backup",
          version: 2,
          entries: {
            "slop:alpha3:stats": JSON.stringify({
              best: 10,
              games: 0,
              lines: 0,
              combo: 0,
            }),
            "slop:alpha3:game:classic": JSON.stringify(newGame(123)),
          },
        }),
      ),
    ).toThrow("Quota exceeded");
    expect(Object.fromEntries(values)).toEqual({ unrelated: "untouched" });
  });
});
