import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newGame, placePiece } from "../game/engine";
import { MAX_REPLAY_MOVES } from "../game/replay";
import { parseBackup } from "../backup";
import { STORAGE_PREFIX } from "../storage";
import {
  SOCIAL_PREFIX,
  MAX_LOCAL_ARCHIVES,
  MAX_STORED_PROOFS,
  pruneProofs,
  initialDailySeed,
  submittedScoreNotice,
  appendProof,
  archiveBackup,
  archiveLocal,
  loadProof,
  persistProof,
  recentArchives,
  sameGame,
  snapshotFor,
  validProof,
  validateSnapshot,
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

describe("ranked proof belongs to the exact active game", () => {
  it("records a successful commit and restores only after full replay", () => {
    const { before, after, move } = firstMove();
    const next = appendProof(owned(), "classic", before, after, move)!;
    expect(validProof(after, next.proof)).toBe(true);
    expect(persistProof(next)).toBe(true);
    expect(loadProof("classic", after)).toEqual(next);
    expect(loadProof("daily", after)).toBeNull();
    expect(localStorage.getItem(`${STORAGE_PREFIX}game:classic`)).toBeNull();
  });
  it("does not mutate previous logs or record a different seed/mode/counter", () => {
    const { before, after, move } = firstMove();
    const proof = owned();
    appendProof(proof, "classic", before, after, move);
    expect(proof.proof.moves).toEqual([]);
    expect(appendProof(proof, "daily", before, after, move)).toBeNull();
    expect(
      appendProof(proof, "classic", before, { ...after, seed: 99 }, move),
    ).toBeNull();
    expect(
      appendProof(proof, "classic", before, { ...after, moves: 7 }, move),
    ).toBeNull();
  });
  it("rejects a plausible saved score/board/RNG not reconstructed by the log", () => {
    const { before, after, move } = firstMove();
    const proof = appendProof(owned(), "classic", before, after, move)!;
    persistProof(proof);
    expect(
      loadProof("classic", { ...after, score: after.score + 1 }),
    ).toBeNull();
    expect(
      loadProof("classic", { ...after, rng: (after.rng + 1) >>> 0 }),
    ).toBeNull();
    expect(loadProof("classic", before)).toBeNull();
    expect(sameGame(after, structuredClone(after))).toBe(true);
  });
  it("invalidates rather than truncates at the ranked log limit; game has no new cap", () => {
    const { before, move } = firstMove();
    const proof = owned();
    proof.proof.moves = Array.from({ length: MAX_REPLAY_MOVES }, () => move);
    const game = { ...before, moves: MAX_REPLAY_MOVES };
    expect(
      appendProof(
        proof,
        "classic",
        game,
        { ...game, moves: MAX_REPLAY_MOVES + 1 },
        move,
      ),
    ).toBeNull();
    expect(game.over).toBe(false);
    expect(proof.proof.moves).toHaveLength(MAX_REPLAY_MOVES);
  });
  it("never attaches another account's proof to an ordinary cloud save", () => {
    const game = newGame(123);
    expect(
      snapshotFor("classic", game, owned(), "account-a").proof,
    ).toBeDefined();
    expect(
      snapshotFor("classic", game, owned(), "account-b").proof,
    ).toBeUndefined();
    expect(
      snapshotFor("daily", game, owned(), "account-a").proof,
    ).toBeUndefined();
    expect(snapshotFor("classic", game, null, "account-a")).toEqual({
      version: 1,
      mode: "classic",
      game,
    });
  });
  it("rejects malformed or oversized stored proof and challenge ranked proof", () => {
    const game = newGame(123);
    localStorage.setItem(`${SOCIAL_PREFIX}proof:classic:123`, "null");
    expect(loadProof("classic", game)).toBeNull();
    expect(
      validProof(game, {
        runId: "run",
        moves: Array(MAX_REPLAY_MOVES + 1).fill({ index: 0, row: 0, col: 0 }),
      }),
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
});

describe("recoverable local archives", () => {
  it("exports through the existing backup importer and omits proof/prefs/records", () => {
    const archive = archiveLocal(
      snapshotFor("classic", newGame(123), owned(), "account-a"),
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
          snapshot: snapshotFor(
            "classic",
            newGame(index),
            owned(index),
            "account-a",
          ),
        }),
      );
    archiveLocal(snapshotFor("classic", newGame(123), owned(), "account-a"));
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
  it("bounds many proofs, keeps active Daily plus stored Classic, and drops orphaned/expired logs", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-16T12:00:00Z"));
    for (let seed = 1; seed <= 30; seed++)
      localStorage.setItem(
        `${SOCIAL_PREFIX}proof:classic:${seed}`,
        JSON.stringify(owned(seed)),
      );
    localStorage.setItem(
      `${STORAGE_PREFIX}game:classic`,
      JSON.stringify(newGame(30)),
    );
    for (let day = 1; day <= 16; day++) {
      const seed = 20261000 + day;
      localStorage.setItem(
        `${STORAGE_PREFIX}game:daily:${seed}`,
        JSON.stringify(newGame(seed)),
      );
      localStorage.setItem(
        `${SOCIAL_PREFIX}proof:daily:${seed}`,
        JSON.stringify({ ...owned(seed), mode: "daily" }),
      );
    }
    const active: OwnedProof = {
      ...owned(20261016),
      mode: "daily",
      expiresAt: Date.now() + 86400000,
    };
    persistProof(active);
    const keys = [
      ...(localStorage as unknown as MemoryStorage).values.keys(),
    ].filter((key) => key.startsWith(`${SOCIAL_PREFIX}proof:`));
    expect(keys).toHaveLength(MAX_STORED_PROOFS);
    expect(keys).toContain(`${SOCIAL_PREFIX}proof:classic:30`);
    expect(loadProof("classic", newGame(30))).not.toBeNull();
    expect(loadProof("daily", newGame(active.seed))).toEqual(active);
    expect(keys).not.toContain(`${SOCIAL_PREFIX}proof:daily:20261001`);
    // A new Classic replaces the only Classic slot; the old proof must go.
    persistProof(owned(99));
    expect(localStorage.getItem(`${SOCIAL_PREFIX}proof:classic:30`)).toBeNull();
    pruneProofs();
    expect(localStorage.getItem(`${SOCIAL_PREFIX}proof:classic:99`)).toBeNull();
  });
  it("resumes yesterday's valid ranked Daily only; ordinary Daily still rolls forward", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-17T00:01:00Z"));
    const game = newGame(20261016);
    localStorage.setItem(
      `${STORAGE_PREFIX}game:daily:${game.seed}`,
      JSON.stringify(game),
    );
    expect(initialDailySeed(game.seed, 20261017)).toBe(20261017);
    persistProof({
      ...owned(game.seed),
      mode: "daily",
      expiresAt: Date.now() + 86400000,
    });
    expect(initialDailySeed(game.seed, 20261017)).toBe(20261016);
    persistProof({
      ...owned(game.seed),
      mode: "daily",
      expiresAt: Date.now() - 1,
    });
    expect(initialDailySeed(game.seed, 20261017)).toBe(20261017);
    expect(submittedScoreNotice("daily", game.seed, 100, 20261017)).toContain(
      "2026-10-16 (UTC)",
    );
    expect(submittedScoreNotice("daily", game.seed, 100, 20261017)).toContain(
      "not today's leaderboard",
    );
    expect(submittedScoreNotice("daily", 20261017, 100, 20261017)).toContain(
      "today's Daily leaderboard",
    );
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
