import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  archiveBackup,
  archiveLocal,
  initialDailySeed,
  loadProof,
  parseBackup,
  recentArchives,
  validProof,
  validateSnapshot,
} from "../games/testing/blast";
import { sameRun } from "../games/game";
import { newGame, placePiece, type GameState } from "../games/blast/engine";
import type { SaveSnapshot } from "../games/testing/blast";

import { STORAGE_PREFIX } from "../storage";
import { witnessed } from "./automation-test-support";
import {
  SOCIAL_PREFIX,
  MAX_LOCAL_ARCHIVES,
  writeSocial,
  type OwnedProof,
} from "./proof";

class MemoryStorage {
  values = new Map<string, string>();
  get length() {
    return this.values.size;
  }
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }
}
beforeEach(() => {
  vi.stubGlobal("localStorage", new MemoryStorage());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function firstMove() {
  const before = newGame(123);
  for (let index = 0; index < 3; index++)
    for (let row = 0; row < 8; row++)
      for (let col = 0; col < 8; col++) {
        const result = placePiece(before, index, row, col);
        if (result)
          return { before, after: result.state, move: { index, row, col } };
      }
  throw new Error("No legal first move");
}
const owned = (seed = 123): OwnedProof => ({
  owner: "account-a",
  mode: "classic",
  seed,
  proof: { runId: "run-a", moves: [] },
});

const persistLegacy = (value: OwnedProof) =>
  writeSocial(`proof:${value.mode}:${value.seed}`, value);
// Old snapshot fixtures are retained solely to test migration/recovery reads.
const legacySnapshot = (
  mode: SaveSnapshot["mode"],
  game: GameState,
  value: OwnedProof | null,
  owner: string,
): SaveSnapshot => ({
  version: 1,
  mode,
  game,
  ...(value?.owner === owner ? { proof: value.proof } : {}),
});

describe("legacy proof read compatibility", () => {
  it("restores a valid old log only after replaying its exact board, score, and RNG", () => {
    const { after, move } = firstMove();
    const value = { ...owned(), proof: { runId: "run-a", moves: [move] } };
    persistLegacy(value);
    expect(loadProof("classic", after)).toEqual(value);
    expect(loadProof("daily", after)).toBeNull();
    expect(loadProof("classic", { ...after, score: 999 })).toBeNull();
    expect(loadProof("classic", { ...after, rng: 9 })).toBeNull();
    expect(sameRun(after, structuredClone(after))).toBe(true);
  });
  it("verifies a log under the rules its game was dealt with", () => {
    const steps = witnessed(123, 9, 3);
    const game = steps.at(-1)!.after;
    const proof = { runId: "run-a", moves: steps.map((step) => step.move) };
    expect(game).toMatchObject({ rulesVersion: 3, round: 4 });
    expect(validProof(game, proof)).toBe(true);
    expect(validProof({ ...game, rulesVersion: 4 }, proof)).toBe(false);
  });
  it("keeps ordinary saves playable without promoting damaged legacy or challenge logs", () => {
    const game = newGame(123);
    expect(
      validProof(game, { runId: "run", moves: [{ index: 0, row: 0 }] }),
    ).toBe(false);
    expect(
      validateSnapshot({
        version: 1,
        mode: "challenge",
        game,
        proof: owned().proof,
      }),
    ).toBe(false);
    expect(validateSnapshot({ version: 1, mode: "classic", game })).toBe(true);
  });
  it("validates checkpoint references independently from legacy whole-run logs", () => {
    const snapshot = {
      version: 1,
      mode: "classic",
      game: newGame(123),
      checkpoint: { runId: "run", revision: 1, moves: 0 },
    };
    expect(validateSnapshot(snapshot)).toBe(true);
    expect(validateSnapshot({ ...snapshot, mode: "challenge" })).toBe(false);
    expect(
      validateSnapshot({
        ...snapshot,
        checkpoint: { ...snapshot.checkpoint, moves: 1 },
      }),
    ).toBe(false);
    expect(
      validateSnapshot({
        ...snapshot,
        checkpoint: { ...snapshot.checkpoint, revision: -1 },
      }),
    ).toBe(false);
  });
});

describe("recoverable local archives", () => {
  it("exports through the existing backup importer and omits proof/prefs/records", () => {
    const archive = archiveLocal(
      legacySnapshot("classic", newGame(123), owned(), "account-a"),
    );
    const backup = parseBackup(archiveBackup(archive));
    expect(Object.keys(backup.entries).sort()).toEqual([
      `${STORAGE_PREFIX}game:classic`,
      `${STORAGE_PREFIX}session`,
    ]);
    expect(JSON.parse(backup.entries[`${STORAGE_PREFIX}game:classic`])).toEqual(
      newGame(123),
    );
    expect(JSON.parse(backup.entries[`${STORAGE_PREFIX}session`])).toEqual({
      mode: "classic",
      seed: 123,
    });
    expect(archiveBackup(archive)).not.toContain("run-a");
    expect(recentArchives()).toEqual([archive]);
  });
  it("keeps archives outside legacy backup namespaces and exposes newest five after reload", () => {
    for (let index = 0; index < 7; index++) {
      vi.spyOn(Date, "now").mockReturnValue(1000 + index);
      archiveLocal({
        version: 1,
        mode: "daily",
        game: newGame(20261016 + index),
      });
    }
    expect(recentArchives().map((copy) => copy.savedAt)).toEqual([
      1006, 1005, 1004, 1003, 1002,
    ]);
    expect(
      [...(localStorage as unknown as MemoryStorage).values.keys()].every(
        (key) => !key.startsWith(STORAGE_PREFIX),
      ),
    ).toBe(true);
    expect(
      Object.keys(parseBackup(archiveBackup(recentArchives()[0])).entries),
    ).toContain(`${STORAGE_PREFIX}game:daily:20261022`);
    vi.restoreAllMocks();
  });
  it("refuses replacement when storage cannot preserve the losing game", () => {
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    expect(() =>
      archiveLocal({ version: 1, mode: "classic", game: newGame(1) }),
    ).toThrow("Export your saves");
  });
});

describe("bounded social storage and UTC Daily recovery", () => {
  it("migrates thirty legacy proof-bearing archives to at most five unranked recovery copies on write", () => {
    for (let index = 0; index < 30; index++)
      localStorage.setItem(
        `${SOCIAL_PREFIX}archive:${index}`,
        JSON.stringify({
          savedAt: index,
          snapshot: legacySnapshot(
            "classic",
            newGame(index),
            owned(index),
            "account-a",
          ),
        }),
      );
    archiveLocal(legacySnapshot("classic", newGame(123), owned(), "account-a"));
    const values = [
      ...(localStorage as unknown as MemoryStorage).values.values(),
    ];
    expect(values).toHaveLength(MAX_LOCAL_ARCHIVES);
    expect(values.every((value) => !value.includes('"proof"'))).toBe(true);
    for (const archive of recentArchives())
      expect(() => parseBackup(archiveBackup(archive))).not.toThrow();
  });
  it("reclaims old archives under quota pressure without touching the current ordinary board", () => {
    localStorage.setItem(
      `${STORAGE_PREFIX}game:classic`,
      JSON.stringify(newGame(1)),
    );
    archiveLocal({ version: 1, mode: "classic", game: newGame(2) });
    const original = localStorage.setItem.bind(localStorage);
    vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (key.startsWith(`${SOCIAL_PREFIX}archive:`) && localStorage.length > 1)
        throw new Error("Quota");
      original(key, value);
    });
    const archive = archiveLocal({
      version: 1,
      mode: "classic",
      game: newGame(3),
    });
    expect(archive.snapshot.game.seed).toBe(3);
    expect(
      JSON.parse(localStorage.getItem(`${STORAGE_PREFIX}game:classic`)!),
    ).toEqual(newGame(1));
    expect(recentArchives()).toHaveLength(1);
  });
  it("resumes yesterday's valid ranked Daily only; ordinary Daily still rolls forward", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-17T00:01:00Z"));
    const game = newGame(20261016);
    localStorage.setItem(
      `${STORAGE_PREFIX}game:daily:${game.seed}`,
      JSON.stringify(game),
    );
    expect(initialDailySeed(game.seed, 20261017)).toBe(20261017);
    persistLegacy({
      ...owned(game.seed),
      mode: "daily",
      expiresAt: Date.now() + 86400000,
    });
    expect(initialDailySeed(game.seed, 20261017)).toBe(20261016);
    persistLegacy({
      ...owned(game.seed),
      mode: "daily",
      expiresAt: Date.now() - 1,
    });
    expect(initialDailySeed(game.seed, 20261017)).toBe(20261017);
  });
});

describe("multi-slot archive replacement under quota", () => {
  it("does not evict the current recovery copy to make room for the second losing slot", () => {
    const active = archiveLocal({
      version: 1,
      mode: "daily",
      game: newGame(20261016),
    });
    const original = localStorage.setItem.bind(localStorage);
    vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (JSON.parse(value).snapshot?.game.seed === 99)
        throw new Error("Quota");
      original(key, value);
    });
    expect(() =>
      archiveLocal({ version: 1, mode: "classic", game: newGame(99) }, active),
    ).toThrow("Export your saves");
    expect(recentArchives()).toContainEqual(active);
  });
});
