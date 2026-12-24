import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadGame,
  store,
  exportBackup,
  parseBackup,
  restoreBackup,
} from "./games/testing/blast";

import { backups } from "./backup";
import { pad } from "./games/testing/pad";
import { GameAutomation, watchOtherTabs } from "./social/automation";
import { gameStore } from "./social/proof";
import { newGame } from "./games/blast/engine";
import { skins } from "./games/blast/ui/skins";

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
    expect(parseBackup(backup).version).toBe(3);
    expect(parseBackup(backup).entries.unrelated).toBeUndefined();
    values.clear();
    values.set("unrelated", "keep me");
    restoreBackup(backup);
    expect(JSON.parse(values.get("slop:alpha3:game:classic")!)).toEqual(game);
    expect(JSON.parse(values.get("slop:alpha3:stats")!).best).toBe(100);
    expect(values.get("unrelated")).toBe("keep me");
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
  it("round-trips an empty-board challenge run", () => {
    const game = newGame(711);
    values.set("slop:alpha3:game:challenge:711", JSON.stringify(game));
    const text = exportBackup();
    values.clear();
    restoreBackup(text);
    expect(JSON.parse(values.get("slop:alpha3:game:challenge:711")!)).toEqual(
      game,
    );
  });
  it("restores a backup from before Daily was removed without its Daily games", () => {
    const classic = JSON.stringify(newGame(1));
    const daily = {
      "slop:alpha3:game:daily:20261015": JSON.stringify(newGame(20261015)),
      "slop:alpha3:session": JSON.stringify({ mode: "daily", seed: 20261015 }),
    };
    const file = (entries: Record<string, string>) =>
      JSON.stringify({ format: "slop-blast-backup", version: 2, entries });
    restoreBackup(file({ ...daily, "slop:alpha3:game:classic": classic }));
    expect([...values]).toEqual([["slop:alpha3:game:classic", classic]]);
    expect(() => restoreBackup(file(daily))).toThrow("no longer offered");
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
  it("restores version 2 files as Blast and re-exports them per game", () => {
    const game = JSON.stringify(newGame(7));
    restoreBackup(
      JSON.stringify({
        format: "slop-blast-backup",
        version: 2,
        entries: { "slop:alpha3:game:classic": game },
      }),
    );
    expect(JSON.parse(exportBackup())).toMatchObject({
      version: 3,
      games: { blast: { "game:classic": game } },
    });
  });
  it("keeps one section per game and leaves unknown games alone", () => {
    const stores = backups([store as never, gameStore(pad) as never]);
    const run = pad.update(pad.newRun("free", 5), { taps: 4, done: false });
    const original = {
      "slop:alpha3:game:classic": JSON.stringify(newGame(7)),
      "slop:alpha3:settings": JSON.stringify({
        theme: "bloom",
        sound: true,
        haptics: false,
      }),
      "slop:alpha3:pad:game:free": JSON.stringify(run),
      "slop:alpha3:pad:stats": JSON.stringify({ best: 4, games: 1, taps: 4 }),
    };
    for (const [key, value] of Object.entries(original)) values.set(key, value);
    values.set("slop:alpha3:tetris:game:solo", "{}");
    const text = stores.exportBackup();
    expect(Object.keys(JSON.parse(text).games).sort()).toEqual([
      "blast",
      "pad",
    ]);
    // A build without the game imports the rest of the file.
    expect(Object.keys(parseBackup(text).entries)).not.toContain(
      "slop:alpha3:pad:game:free",
    );
    for (const key of Object.keys(original)) values.delete(key);
    stores.restoreBackup(text);
    expect(Object.fromEntries(values)).toEqual({
      ...original,
      "slop:alpha3:tetris:game:solo": "{}",
    });
  });
  it("never exports ranking authority and drops it from restored slots", () => {
    const social = "slop:social:v1:automation:";
    values.set("slop:alpha3:game:classic", JSON.stringify(newGame(1)));
    values.set(`${social}local:classic`, "{}");
    values.set(`${social}local:daily:20261016`, "{}");
    values.set(`${social}binding:me:classic`, "{}");
    values.set(`${social}binding:me:daily`, "{}");
    const text = exportBackup();
    expect(text).not.toContain("automation");
    restoreBackup(text);
    expect([...values.keys()].sort()).toEqual([
      "slop:alpha3:game:classic",
      `${social}binding:me:daily`,
      `${social}local:daily:20261016`,
    ]);
  });
  it("stops another tab from writing over a restored board", () => {
    const listeners: ((event: Partial<StorageEvent>) => void)[] = [];
    vi.stubGlobal("window", {
      addEventListener: (_: string, listener: () => void) =>
        listeners.push(listener),
      removeEventListener: () => {},
    });
    const tab = new GameAutomation(store, "classic", newGame(1), {
      call: () => Promise.reject(new Error("Offline")),
      replace: () => {},
      changed: () => {},
      online: () => false,
    });
    watchOtherTabs(tab);
    restoreBackup(
      JSON.stringify({
        format: "slop-blast-backup",
        version: 2,
        entries: { "slop:alpha3:game:classic": JSON.stringify(newGame(2)) },
      }),
    );
    expect(tab.canPersistLocal()).toBe(true);
    for (const listener of listeners)
      listener({ key: "slop:alpha3:game:classic" });
    expect(tab.canPersistLocal()).toBe(false);
    expect(loadGame("classic")!.seed).toBe(2);
  });
});
