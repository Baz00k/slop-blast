import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newGame } from "./game/engine";
import {
  challengeRules,
  challengeSeed,
  dailySeed,
  loadGame,
  loadSettings,
  loadStats,
  save,
  STORAGE_PREFIX,
} from "./storage";

describe("local persistence", () => {
  let values: Map<string, string>;
  beforeEach(() => {
    values = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("round-trips a valid run", () => {
    const game = newGame(711);
    expect(save("game:classic", game)).toBe(true);
    expect(values.has(`${STORAGE_PREFIX}game:classic`)).toBe(true);
    expect(loadGame("classic")).toEqual(game);
  });

  it("does not load or migrate legacy saves or preferences", () => {
    values.set("slop:game:classic", JSON.stringify(newGame(711)));
    values.set(
      "slop:settings",
      JSON.stringify({ theme: "bloom", sound: true, haptics: false }),
    );
    values.set("slop:alpha2:game:classic", JSON.stringify(newGame(711)));
    expect(loadGame("classic")).toBeNull();
    expect(loadSettings()).toEqual({
      theme: "classic",
      sound: false,
      haptics: true,
    });
    expect(values.size).toBe(3);
  });

  it("discards malformed, broken and incompatible saves", () => {
    for (const raw of [
      "{",
      "null",
      "[]",
      '{"score":999}',
      JSON.stringify({ ...newGame(1), board: [[1]] }),
    ]) {
      values.set("slop:alpha3:game:classic", raw);
      expect(loadGame("classic")).toBeNull();
    }
  });

  it("handles blocked or exhausted browser storage gracefully", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("Blocked");
      },
      setItem: () => {
        throw new Error("Quota exceeded");
      },
    });
    expect(save("game:classic", newGame(1))).toBe(false);
    expect(loadGame("classic")).toBeNull();
    expect(loadSettings()).toEqual({
      theme: "classic",
      sound: false,
      haptics: true,
    });
    expect(loadStats()).toEqual({ best: 0, games: 0, lines: 0, combo: 0 });
  });

  it("accepts only known themes and boolean preferences", () => {
    save("settings", { theme: "bloom", sound: true, haptics: false });
    expect(loadSettings()).toEqual({
      theme: "bloom",
      sound: true,
      haptics: false,
    });
    save("settings", { theme: "unknown", sound: "yes", haptics: null });
    expect(loadSettings().theme).toBe("classic");
  });

  it("rejects invalid score records", () => {
    for (const best of [-1, 1.5, "100", null, Number.MAX_SAFE_INTEGER + 1]) {
      save("stats", { best, games: 0, lines: 0, combo: 0 });
      expect(loadStats().best).toBe(0);
    }
    save("stats", { best: 1234, games: 8, lines: 90, combo: 3 });
    expect(loadStats()).toEqual({ best: 1234, games: 8, lines: 90, combo: 3 });
  });
});

describe("challenge identity", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses midnight UTC regardless of a player's timezone", () => {
    expect(dailySeed(new Date("2026-10-16T01:00:00+05:00"))).toBe(20261015);
    expect(dailySeed(new Date("2026-10-15T23:59:59Z"))).toBe(20261015);
    expect(dailySeed(new Date("2026-10-16T00:00:00Z"))).toBe(20261016);
  });

  it("accepts only positive uint32 challenge seeds", () => {
    for (const [search, expected] of [
      ["?seed=711", 711],
      ["?seed=4294967295", 4294967295],
      ["", null],
      ["?seed=0", null],
      ["?seed=-1", null],
      ["?seed=1.5", null],
      ["?seed=NaN", null],
      ["?seed=4294967296", null],
    ] as const) {
      vi.stubGlobal("location", { search });
      expect(challengeSeed()).toBe(expected);
    }
  });

  it("reads older rules from challenge links and defaults to the current rules", () => {
    for (const [search, expected] of [
      ["?seed=711&rules=3", 3],
      ["?seed=711&rules=4", 4],
      ["?seed=711", 4],
      ["?seed=711&rules=5", 4],
    ] as const) {
      vi.stubGlobal("location", { search });
      expect(challengeRules()).toBe(expected);
    }
  });
});
