import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MoveJournal,
  applyMoves,
  initialDailySeed,
} from "../games/testing/blast";
import { newGame } from "../games/blast/engine";
import type { PlayCheckpoint } from "../games/testing/blast";

import { readSocial, writeSocial, SOCIAL_PREFIX } from "./proof";
import { STORAGE_PREFIX } from "../storage";
import { MemoryStorage, terminal, witnessed } from "./automation-test-support";
const long = witnessed(99, 2307);
beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function initial(journal: MoveJournal): PlayCheckpoint {
  return {
    runId: journal.meta.id,
    clientRunId: journal.meta.id,
    mode: journal.meta.mode,
    seed: journal.meta.seed,
    revision: 0,
    state: newGame(journal.meta.seed),
    completed: false,
  };
}
describe("segmented move journal", () => {
  it("keeps an account-owned automatic Daily across midnight while guest Daily still rolls forward", () => {
    const state = newGame(20261016);
    localStorage.setItem(
      `${STORAGE_PREFIX}game:daily:20261016`,
      JSON.stringify(state),
    );
    const journal = MoveJournal.fresh("daily", state)!;
    writeSocial("automation:local:daily:20261016", {
      owner: null,
      journalId: journal.meta.id,
      game: state,
    });
    expect(initialDailySeed(20261016, 20261017)).toBe(20261017);
    journal.meta.owner = "a";
    journal.persist();
    writeSocial("automation:local:daily:20261016", {
      owner: "a",
      journalId: journal.meta.id,
      game: state,
    });
    expect(initialDailySeed(20261016, 20261017)).toBe(20261016);
    journal.meta.eligible = false;
    journal.persist();
    expect(initialDailySeed(20261016, 20261017)).toBe(20261017);
  });
  it("rolls a finished fully acknowledged Daily to today, but retains an owed terminal acknowledgement", () => {
    const seed = 20261016;
    const steps = terminal(seed);
    const journal = MoveJournal.fresh("daily", newGame(seed))!;
    journal.meta.owner = "a";
    journal.acknowledge(initial(journal));
    for (const step of steps)
      journal.append(step.before, step.after, step.move);
    const game = steps.at(-1)!.after;
    localStorage.setItem(
      `${STORAGE_PREFIX}game:daily:${seed}`,
      JSON.stringify(game),
    );
    writeSocial(`automation:local:daily:${seed}`, {
      owner: "a",
      journalId: journal.meta.id,
      game,
    });
    expect(initialDailySeed(seed, 20261017)).toBe(seed);
    const packet = journal.packet()!;
    expect(initialDailySeed(seed, 20261017)).toBe(seed);
    journal.acknowledge({
      ...initial(journal),
      revision: 1,
      state: game,
      completed: true,
    });
    expect(journal.remaining).toBe(0);
    expect(journal.meta.pending).toBeNull();
    expect(initialDailySeed(seed, 20261017)).toBe(20261017);
    // Ranking can be acknowledged before the terminal cloud CAS. Preserve an
    // ambiguous save's exact identity through rollover until it is settled too.
    writeSocial("automation:binding:a:daily", {
      owner: "a",
      pending: {
        revision: 0,
        mutationId: "terminal-save",
        snapshot: { version: 1, mode: "daily", game },
      },
    });
    expect(initialDailySeed(seed, 20261017)).toBe(seed);
    writeSocial("automation:binding:a:daily", { owner: "a", pending: null });
    expect(initialDailySeed(seed, 20261017)).toBe(20261017);
    // A persisted ambiguous terminal receipt must still be retried. This is
    // deliberately a metadata-only rollover hint; load() validates its packet.
    journal.meta.pending = packet;
    journal.persist();
    expect(initialDailySeed(seed, 20261017)).toBe(seed);
  });
  it("records >2000 guest moves from zero, replays on reload, and compacts acknowledged batches without a total cap", () => {
    const journal = MoveJournal.fresh("classic", newGame(99))!;
    for (const { before, after, move } of long)
      expect(journal.append(before, after, move)).toBe(true);
    expect(journal.meta.end).toBe(2307);
    expect(
      JSON.stringify(readSocial(`journal:${journal.meta.id}`)).length,
    ).toBeLessThan(4000);
    const restored = MoveJournal.load(journal.meta.id, long.at(-1)!.after)!;
    expect(restored).not.toBeNull();
    restored.acknowledge(initial(restored));
    let checkpoint = initial(restored);
    while (restored.remaining) {
      const packet = restored.packet()!;
      expect(packet.moves.length).toBeLessThanOrEqual(128);
      expect(restored.packet()).toBe(packet);
      checkpoint = {
        ...checkpoint,
        revision: checkpoint.revision + 1,
        state: applyMoves(checkpoint.state, packet.moves),
      };
      restored.acknowledge(checkpoint);
    }
    expect(restored.snapshot()?.game.moves).toBe(2307);
    const storage = localStorage as unknown as MemoryStorage;
    expect(
      [...storage.values.keys()].filter((key) => key.includes(":segment:")),
    ).toHaveLength(0);
    const next = witnessed(99, 2308).at(-1)!;
    expect(restored.append(next.before, next.after, next.move)).toBe(true);
    expect(MoveJournal.load(restored.meta.id, next.after)?.remaining).toBe(1);
  }, 30000);
  it("keeps exact persisted pending UUID/body through reload and acknowledgement after more local moves", () => {
    const journal = MoveJournal.fresh("classic", newGame(99))!;
    journal.acknowledge(initial(journal));
    for (const step of long.slice(0, 2))
      journal.append(step.before, step.after, step.move);
    const packet = structuredClone(journal.packet()!);
    const step = long[2]!;
    journal.append(step.before, step.after, step.move);
    const restored = MoveJournal.load(journal.meta.id, step.after)!;
    expect(restored.packet()).toEqual(packet);
    restored.acknowledge({
      ...initial(journal),
      revision: 1,
      state: long[1]!.after,
    });
    expect(restored.remaining).toBe(1);
    expect(restored.packet()?.moves).toEqual([step.move]);
  });
  it("trims a journal write that beat the ordinary board save only after matching the persisted prefix", () => {
    const journal = MoveJournal.fresh("classic", newGame(99))!;
    for (const step of long.slice(0, 3))
      journal.append(step.before, step.after, step.move);
    const restored = MoveJournal.load(journal.meta.id, long[1]!.after)!;
    expect(restored.meta.end).toBe(2);
    expect(
      restored.append(long[2]!.before, long[2]!.after, long[2]!.move),
    ).toBe(true);
    expect(
      MoveJournal.load(journal.meta.id, { ...long[1]!.after, score: 999 }),
    ).toBeNull();
  });
  it("continues a rules 3 game under rules 3 and rejects a rules 4 acknowledgement", () => {
    const steps = witnessed(99, 12, 3);
    const journal = MoveJournal.fresh("classic", newGame(99, 3))!;
    expect(journal).not.toBeNull();
    const start = { ...initial(journal), state: newGame(99, 3) };
    expect(() =>
      journal.acknowledge({ ...start, state: newGame(99, 4) }),
    ).toThrow();
    journal.acknowledge(start);
    for (const step of steps)
      journal.append(step.before, step.after, step.move);
    const last = steps.at(-1)!.after;
    expect(last.rulesVersion).toBe(3);
    const reloaded = MoveJournal.load(journal.meta.id, last)!;
    expect(reloaded.contains(steps[5]!.after)).toBe(true);
    reloaded.acknowledge({ ...start, revision: 1, state: last });
    expect(reloaded.meta.checkpoint!.state).toEqual(last);
  });
  it("proves stored ancestors after reload without accepting a different board or missing history", () => {
    const journal = MoveJournal.fresh("classic", newGame(99))!;
    journal.acknowledge(initial(journal));
    for (const step of long.slice(0, 3))
      journal.append(step.before, step.after, step.move);
    journal.acknowledge({
      ...initial(journal),
      revision: 1,
      state: long[2]!.after,
    });
    for (const step of long.slice(3, 6))
      journal.append(step.before, step.after, step.move);
    const reloaded = MoveJournal.load(journal.meta.id, long[5]!.after)!;
    expect(reloaded.contains(long[2]!.after)).toBe(true);
    expect(reloaded.contains(long[4]!.after)).toBe(true);
    expect(reloaded.contains(long[5]!.after)).toBe(true);
    expect(reloaded.contains(long[1]!.after)).toBe(false);
    expect(reloaded.contains(long[6]!.after)).toBe(false);
    expect(reloaded.contains({ ...long[4]!.after, score: 999 })).toBe(false);
    localStorage.removeItem(
      `${SOCIAL_PREFIX}journal:${journal.meta.id}:segment:0`,
    );
    expect(reloaded.contains(long[4]!.after)).toBe(false);
    expect(reloaded.contains(long[2]!.after)).toBe(true);
  });
  it("never fabricates missing history, trusts a different checkpoint, or makes quota failures block play", () => {
    expect(MoveJournal.fresh("classic", long[0]!.after)).toBeNull();
    const journal = MoveJournal.fresh("classic", newGame(99))!;
    journal.append(long[0]!.before, long[0]!.after, long[0]!.move);
    expect(() =>
      journal.acknowledge({
        ...initial(journal),
        state: { ...long[0]!.after, score: 10000 },
      }),
    ).toThrow();
    localStorage.removeItem(
      `${SOCIAL_PREFIX}journal:${journal.meta.id}:segment:0`,
    );
    expect(MoveJournal.load(journal.meta.id)).toBeNull();
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Quota");
    });
    expect(() =>
      journal.append(long[1]!.before, long[1]!.after, long[1]!.move),
    ).not.toThrow();
    expect(journal.meta.eligible).toBe(false);
    expect(journal.snapshot()).toBeNull();
  });
});
