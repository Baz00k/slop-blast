import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newGame, placePiece } from "../game/engine";
import type { PlayCheckpoint } from "../social-types";
import { GameAutomation, type AutomationTransport } from "./automation";
import { SocialError } from "./client";
import { MemoryStorage, TestServer, terminal } from "./automation-test-support";

const steps = terminal(42);
const final = steps.at(-1)!.after;
beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function setup(call?: AutomationTransport) {
  const server = new TestServer();
  let online = true;
  const changed = vi.fn();
  const c = new GameAutomation("classic", newGame(42), {
    call: call ?? server.call,
    replace: vi.fn(),
    changed,
    online: () => online,
  });
  c.setOwner("a");
  return {
    server,
    c,
    changed,
    setOnline: (value: boolean) => (online = value),
  };
}
const play = (c: GameAutomation) => {
  for (const s of steps) c.recordMove(s.before, s.after, s.move);
};
async function settle(c: GameAutomation) {
  for (let i = 0; i < 20 && c.needsWork(); i++) await c.retrySync();
}
function completed(runId: string): PlayCheckpoint {
  return {
    runId,
    clientRunId: runId,
    mode: "classic",
    seed: 42,
    revision: 1,
    state: final,
    completed: true,
  };
}

describe("authoritative completion handoff", () => {
  it("does not publish local game over; publishes once after the matching completed ack", async () => {
    const { c, server, changed } = setup();
    await settle(c);
    expect(c.state.rankedFinish).toBeNull();
    play(c);
    expect(c.game.over).toBe(true);
    expect(c.state.rankedFinish).toBeNull();
    await settle(c);
    const run = [...server.runs.values()][0]!;
    expect(c.state.rankedFinish).toEqual({
      runId: run.runId,
      owner: "a",
      mode: "classic",
      seed: 42,
      score: final.score,
    });
    const event = c.state.rankedFinish;
    const publications = changed.mock.calls.length;
    await c.retrySync();
    expect(c.state.rankedFinish).toBe(event);
    expect(changed.mock.calls.length).toBeGreaterThan(publications);
    expect(server.records.games).toBe(1);
    expect(
      server.calls.some(({ path }) => path.startsWith("leaderboard")),
    ).toBe(false);
  });

  it("retains the acknowledgement through New Game, but clears it on owner changes", async () => {
    const { c } = setup();
    await settle(c);
    play(c);
    await settle(c);
    const event = c.state.rankedFinish;
    c.transition("classic", newGame(99), false);
    expect(c.state.rankedFinish).toBe(event);
    c.setOwner("a");
    expect(c.state.rankedFinish).toBe(event);
    c.setOwner("b");
    expect(c.state.rankedFinish).toBeNull();
    c.setOwner(null);
    expect(c.state.rankedFinish).toBeNull();
  });

  it("does not announce an already-confirmed terminal game after reload or in a new tab", async () => {
    const { c, server } = setup();
    await settle(c);
    play(c);
    await settle(c);
    expect(c.state.rankedFinish).not.toBeNull();
    c.dispose();
    for (let i = 0; i < 2; i++) {
      const restored = new GameAutomation("classic", final, {
        call: server.call,
        replace: vi.fn(),
        changed: vi.fn(),
        online: () => true,
      });
      restored.setOwner("a");
      await settle(restored);
      expect(restored.game).toEqual(final);
      expect(restored.state.rankedFinish).toBeNull();
      expect(restored.state.syncState).toBe("saved");
      restored.dispose();
    }
    expect(server.records.games).toBe(1);
  });

  it("recovers an unacknowledged terminal response after reload, then stays quiet on later reloads", async () => {
    const { c, server } = setup();
    await settle(c);
    play(c);
    server.failAfterProgress = true;
    await c.retrySync();
    expect(c.state.rankedFinish).toBeNull();
    expect(server.records.games).toBe(1);
    c.dispose();
    const restored = new GameAutomation("classic", final, {
      call: server.call,
      replace: vi.fn(),
      changed: vi.fn(),
      online: () => true,
    });
    restored.setOwner("a");
    await settle(restored);
    expect(restored.state.rankedFinish).toMatchObject({ score: final.score });
    restored.dispose();
    const confirmed = new GameAutomation("classic", final, {
      call: server.call,
      replace: vi.fn(),
      changed: vi.fn(),
      online: () => true,
    });
    confirmed.setOwner("a");
    await settle(confirmed);
    expect(confirmed.state.rankedFinish).toBeNull();
    confirmed.dispose();
  });

  it("can announce a terminal offline outbox after a new game has already started", async () => {
    const { c, setOnline, server } = setup();
    await settle(c);
    const runId = c.journal!.meta.id;
    setOnline(false);
    play(c);
    c.transition("classic", newGame(99), false);
    await c.retrySync();
    expect(c.state.rankedFinish).toBeNull();
    setOnline(true);
    await settle(c);
    expect(c.game.seed).toBe(99);
    expect(c.state.rankedFinish).toMatchObject({ runId, score: final.score });
    expect(server.records.games).toBe(1);
    expect(c.state.syncState).toBe("saved");
  });

  it("recovers a lost terminal progress response using the exact same mutation", async () => {
    const { c, server } = setup();
    await settle(c);
    play(c);
    server.failAfterProgress = true;
    await c.retrySync();
    expect(c.state.rankedFinish).toBeNull();
    expect(server.records.games).toBe(1);
    const packet = c.journal!.meta.pending;
    await settle(c);
    expect(c.state.rankedFinish).toMatchObject({ score: final.score });
    const progress = server.calls.filter(
      ({ path }) => path === "play/progress",
    );
    expect(progress).toHaveLength(2);
    expect(progress[0]!.body).toEqual(packet);
    expect(progress[1]!.body).toEqual(packet);
    expect(server.records.games).toBe(1);
  });

  it("accepts a completed play/start convergence only after its full replay matches", async () => {
    const { c, server } = setup();
    play(c);
    const runId = c.journal!.meta.id;
    server.runs.set(`a:${runId}`, completed(runId));
    expect(c.state.rankedFinish).toBeNull();
    await settle(c);
    expect(c.state.rankedFinish).toMatchObject({ runId, score: final.score });
    expect(c.journal?.meta.eligible).toBe(true);
    expect(
      server.calls.filter(({ path }) => path === "play/progress"),
    ).toHaveLength(0);
  });

  it("recovers a lost start response whose retry converges on our completed replay", async () => {
    const server = new TestServer();
    let lost = false;
    const { c } = setup(
      async <T>(path: string, method?: string, body?: unknown): Promise<T> => {
        if (path === "play/start" && !lost) {
          lost = true;
          const started = await server.call<PlayCheckpoint>(path, method, body);
          // Another same-owner request completed this exact run while the
          // original start response was lost. No local confirmation yet.
          server.runs.set(`a:${started.runId}`, completed(started.runId));
          throw new SocialError("Timeout");
        }
        return server.call(path, method, body);
      },
    );
    play(c);
    await c.retrySync();
    expect(c.state.rankedFinish).toBeNull();
    expect(c.journal?.meta.checkpoint).toBeNull();
    const runId = c.journal!.meta.id;
    await settle(c);
    expect(c.state.rankedFinish).toMatchObject({ runId, score: final.score });
    expect(c.journal?.meta.eligible).toBe(true);
    const starts = server.calls.filter(({ path }) => path === "play/start");
    expect(starts).toHaveLength(2);
    expect(starts[0]!.body).toEqual(starts[1]!.body);
  });

  it("retains the confirmed finish even when the later cloud CAS response is lost", async () => {
    const { c, server } = setup();
    await settle(c);
    play(c);
    server.failAfterSave = true;
    await c.retrySync();
    const event = c.state.rankedFinish;
    expect(event).toMatchObject({ score: final.score });
    expect(c.journal?.meta.eligible).toBe(true);
    await settle(c);
    expect(c.state.rankedFinish).toBe(event);
    expect(server.records.games).toBe(1);
    expect(c.state.syncState).toBe("saved");
  });

  it("accepts completed checkpoint convergence after a lost-response conflict", async () => {
    const server = new TestServer();
    let converged = false;
    const { c } = setup(
      async <T>(path: string, method?: string, body?: unknown): Promise<T> => {
        if (path === "play/progress" && !converged) {
          converged = true;
          await server.call(path, method, body);
          throw new SocialError("Already completed", 409, "RUN_COMPLETED");
        }
        return server.call(path, method, body);
      },
    );
    await settle(c);
    play(c);
    await settle(c);
    expect(c.state.rankedFinish).toMatchObject({ score: final.score });
    expect(c.state.conflict).toBeNull();
    expect(c.journal?.meta.eligible).toBe(true);
    expect(
      server.calls.some(({ path }) => path.startsWith("play/checkpoint?")),
    ).toBe(true);
  });

  it("does not publish a rejected or incomplete run", async () => {
    const server = new TestServer();
    const { c } = setup(
      async <T>(path: string, method?: string, body?: unknown): Promise<T> => {
        if (path === "play/progress")
          throw new SocialError("Rejected", 400, "REPLAY_INVALID");
        return server.call(path, method, body);
      },
    );
    await settle(c);
    expect(c.state.rankedFinish).toBeNull();
    play(c);
    await settle(c);
    expect(c.state.rankedFinish).toBeNull();
    expect(c.journal?.meta.eligible).toBe(false);
    expect(c.state.syncState).toBe("saved");
  });

  it("does not publish an authoritative but divergent completed branch", async () => {
    const server = new TestServer();
    let other = newGame(42);
    while (!other.over) {
      let moved = false;
      for (let index = 2; index >= 0 && !moved; index--)
        for (let row = 7; row >= 0 && !moved; row--)
          for (let col = 7; col >= 0 && !moved; col--) {
            const next = placePiece(other, index, row, col)?.state;
            if (next) {
              other = next;
              moved = true;
            }
          }
      if (!moved) throw new Error("Divergent fixture did not terminate");
    }
    expect(other).not.toEqual(final);
    const { c } = setup(
      async <T>(path: string, method?: string, body?: unknown): Promise<T> => {
        if (path === "play/progress") {
          const packet = body as { runId: string };
          server.runs.set(`a:${packet.runId}`, {
            ...completed(packet.runId),
            state: other,
          });
          throw new SocialError("Changed", 409, "PLAY_CONFLICT");
        }
        return server.call(path, method, body);
      },
    );
    await settle(c);
    play(c);
    await settle(c);
    expect(c.state.rankedFinish).toBeNull();
    expect(c.state.conflict).not.toBeNull();
    expect(c.journal?.meta.eligible).toBe(false);
  });

  it("ignores a completed response that arrives after the account changes", async () => {
    const { c, server } = setup();
    await settle(c);
    play(c);
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    server.hold = async (path) => {
      if (path !== "play/progress") return;
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      server.hold = null;
    };
    const work = c.retrySync();
    await waiting;
    c.setOwner("b");
    release();
    await work;
    expect(c.state.rankedFinish).toBeNull();
  });
});
