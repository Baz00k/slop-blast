import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newGame } from "../game/engine";
import type { SaveSnapshot } from "../social-types";
import { GameAutomation } from "./automation";
import { applyMoves } from "./journal";
import { recentArchives, sameGame } from "./proof";
import {
  MemoryStorage,
  TestServer,
  terminal,
  witnessed,
} from "./automation-test-support";
const steps = witnessed(99, 260);
beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function setup(
  server = new TestServer(),
  mode: SaveSnapshot["mode"] = "classic",
  state = newGame(99),
) {
  let online = true;
  const replace = vi.fn();
  const coordinator = new GameAutomation(mode, state, {
    call: server.call,
    replace,
    changed: vi.fn(),
    online: () => online,
  });
  return {
    server,
    coordinator,
    replace,
    offline: () => {
      online = false;
    },
    online: () => {
      online = true;
    },
  };
}
async function settle(coordinator: GameAutomation, count = 10) {
  for (let index = 0; index < count && coordinator.needsWork(); index++)
    await coordinator.retrySync();
}
describe("automatic account continuation", () => {
  it("detaches a previous player's owned board on a confirmed signed-out reload before a different account logs in", async () => {
    const first = setup();
    first.coordinator.setOwner("a");
    await first.coordinator.flush();
    first.coordinator.recordMove(
      steps[0]!.before,
      steps[0]!.after,
      steps[0]!.move,
    );
    const next = setup(first.server, "classic", steps[0]!.after);
    next.coordinator.setOwner(null);
    expect(next.coordinator.game.moves).toBe(0);
    first.server.owner = "b";
    next.coordinator.setOwner("b");
    await settle(next.coordinator);
    expect(first.server.cloud().snapshot?.game.moves).toBe(0);
  });

  it("cancels old-owner network work after an actual identity change without mutating the new owner's board", async () => {
    const { server, coordinator } = setup();
    coordinator.setOwner("a");
    await coordinator.flush();
    coordinator.recordMove(steps[0]!.before, steps[0]!.after, steps[0]!.move);
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    server.hold = async (path) => {
      if (path !== "session") return;
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      server.hold = null;
    };
    const previous = coordinator.retrySync();
    await waiting;
    server.owner = "b";
    coordinator.setOwner("b");
    release();
    await previous;
    expect(server.cloud().snapshot).toBeNull();
    expect(coordinator.game.moves).toBe(0);
    await settle(coordinator);
    expect(server.cloud().snapshot?.game.moves).toBe(0);
  });

  it("keeps the same owned run when reload play reaches game over before the initial sync", async () => {
    const done = terminal();
    const first = setup(new TestServer(), "classic", done[0]!.before);
    first.coordinator.setOwner("a");
    await settle(first.coordinator);
    for (const step of done.slice(0, 3))
      first.coordinator.recordMove(step.before, step.after, step.move);
    await settle(first.coordinator);
    const run = [...first.server.runs.values()][0]!;
    expect(run.state.moves).toBe(3);
    first.coordinator.dispose();

    const reloaded = setup(first.server, "classic", done[2]!.after);
    reloaded.coordinator.setOwner("a");
    // Gameplay is available immediately, before the debounced bootstrap reads
    // the persisted binding. These moves must extend, never detach, its run.
    for (const step of done.slice(3))
      reloaded.coordinator.recordMove(step.before, step.after, step.move);
    await settle(reloaded.coordinator);

    const final = done.at(-1)!.after;
    expect(reloaded.coordinator.state.conflict).toBeNull();
    expect(reloaded.replace).not.toHaveBeenCalled();
    expect(reloaded.coordinator.game).toEqual(final);
    expect(first.server.runs.size).toBe(1);
    expect(first.server.runs.get(`a:${run.runId}`)).toMatchObject({
      completed: true,
      state: final,
    });
    expect(first.server.cloud().snapshot).toMatchObject({
      game: final,
      checkpoint: { runId: run.runId, moves: final.moves },
    });
    expect(first.server.records.games).toBe(1);
    expect(reloaded.coordinator.state.records?.games).toBe(1);
  });

  it("reconciles a same-owner reload whose cloud CAS still lags a newer authoritative checkpoint", async () => {
    const first = setup();
    first.coordinator.setOwner("a");
    await first.coordinator.flush();
    const cp = [...first.server.runs.values()][0]!;
    first.server.runs.set(`a:${cp.runId}`, {
      ...cp,
      revision: cp.revision + 1,
      state: steps[0]!.after,
    });
    const second = setup(first.server);
    second.coordinator.setOwner("a");
    await settle(second.coordinator);
    expect(second.coordinator.state.conflict).toBeNull();
    expect(second.coordinator.game.moves).toBe(1);
    expect(first.server.cloud().snapshot?.game.moves).toBe(1);
  });

  it("adopts CHECKPOINT_STALE as newer authoritative progress when there is no local pending tail", async () => {
    const { server, coordinator, replace } = setup();
    let advance = true;
    coordinator.updateOptions({
      changed: vi.fn(),
      online: () => true,
      replace,
      call: async <T>(
        path: string,
        method = "GET",
        body?: unknown,
      ): Promise<T> => {
        if (advance && method === "PUT") {
          advance = false;
          const cp = [...server.runs.values()][0]!;
          server.runs.set(`a:${cp.runId}`, {
            ...cp,
            revision: cp.revision + 1,
            state: steps[0]!.after,
          });
          // Cloud is empty until the initial request succeeds. Leave a stored
          // ancestor to model another device's checkpoint-before-cloud window.
          server.clouds.set("a:classic", {
            revision: 0,
            updatedAt: null,
            snapshot: {
              version: 1,
              mode: "classic",
              game: cp.state,
              checkpoint: { runId: cp.runId, revision: cp.revision, moves: 0 },
            },
          });
        }
        return server.call<T>(path, method, body);
      },
    });
    coordinator.setOwner("a");
    await settle(coordinator);
    expect(coordinator.state.conflict).toBeNull();
    expect(coordinator.game.moves).toBe(1);
    expect(server.cloud().snapshot?.game.moves).toBe(1);
  });

  it("shows actual checkpoint branches for a genuine fork even when the cloud slot is still the shared ancestor", async () => {
    const { server, coordinator } = setup();
    coordinator.setOwner("a");
    await coordinator.flush();
    const cp = [...server.runs.values()][0]!;
    const other = { index: 1, row: 0, col: 0 };
    const remoteState = applyMoves(cp.state, [other]);
    server.runs.set(`a:${cp.runId}`, {
      ...cp,
      revision: 1,
      state: remoteState,
    });
    coordinator.recordMove(steps[0]!.before, steps[0]!.after, steps[0]!.move);
    await coordinator.retrySync();
    expect(coordinator.state.conflict?.remote.game).toEqual(remoteState);
    expect(coordinator.state.conflict?.local.game).toEqual(steps[0]!.after);
    await coordinator.keepLocal();
    expect(server.cloud().snapshot?.checkpoint).toBeUndefined();
    expect(server.cloud().snapshot?.game).toEqual(steps[0]!.after);
  });

  it("resolves a bootstrap-time guest race with Keep This Game, rather than an inert chooser", async () => {
    const { server, coordinator } = setup();
    server.setCloud({ version: 1, mode: "classic", game: newGame(100) });
    let once = true;
    server.hold = async (path) => {
      if (once && path.startsWith("save")) {
        once = false;
        coordinator.recordMove(
          steps[0]!.before,
          steps[0]!.after,
          steps[0]!.move,
        );
      }
    };
    coordinator.setOwner("a");
    await coordinator.flush();
    expect(coordinator.state.conflict).not.toBeNull();
    await coordinator.keepLocal();
    await settle(coordinator);
    expect(server.cloud().snapshot?.game).toEqual(steps[0]!.after);
  });

  it("enrolls guest history, drains bounded batches, then saves only a fully acknowledged checkpoint", async () => {
    const { server, coordinator, offline } = setup();
    offline();
    for (const step of steps)
      coordinator.recordMove(step.before, step.after, step.move);
    coordinator.setOwner("a");
    await coordinator.flush();
    expect(server.calls).toHaveLength(0);
    // Preserve the instance across reconnect, including all guest moves.
    coordinator.updateOptions({
      call: server.call,
      replace: vi.fn(),
      changed: vi.fn(),
      online: () => true,
    });
    await settle(coordinator);
    const packets = server.calls.filter(
      (call) => call.path === "play/progress",
    );
    expect(packets.map((call) => call.body.moves.length)).toEqual([
      128, 128, 4,
    ]);
    const saveCalls = server.calls.filter((call) => call.method === "PUT");
    expect(saveCalls).toHaveLength(1);
    expect(saveCalls[0]!.path).toBe("save?mode=classic");
    expect(server.cloud().snapshot?.checkpoint?.moves).toBe(260);
    expect(coordinator.state.syncState).toBe("saved");
  });
  it("retries an ambiguous progress request with the exact UUID/body after reload", async () => {
    const first = setup();
    first.coordinator.setOwner("a");
    await first.coordinator.flush();
    for (const step of steps.slice(0, 3))
      first.coordinator.recordMove(step.before, step.after, step.move);
    first.server.failAfterProgress = true;
    await first.coordinator.retrySync();
    const original = first.server.calls.filter(
      (call) => call.path === "play/progress",
    )[0]!.body;
    const second = setup(first.server, "classic", steps[2]!.after);
    second.coordinator.setOwner("a");
    await settle(second.coordinator);
    const retries = first.server.calls.filter(
      (call) => call.path === "play/progress",
    );
    expect(retries).toHaveLength(2);
    expect(retries[1]!.body).toEqual(original);
    expect(first.server.cloud().snapshot?.game.moves).toBe(3);
  });
  it("retries an ambiguous cloud CAS before advancing its checkpoint, even with newer local moves", async () => {
    const { server, coordinator } = setup();
    coordinator.setOwner("a");
    await coordinator.flush();
    const first = steps[0]!;
    coordinator.recordMove(first.before, first.after, first.move);
    server.failAfterSave = true;
    await coordinator.retrySync();
    const attempted = server.calls
      .filter((call) => call.method === "PUT")
      .at(-1)!.body;
    const second = steps[1]!;
    coordinator.recordMove(second.before, second.after, second.move);
    await settle(coordinator);
    const all = server.calls.filter((call) => call.method === "PUT");
    expect(all.at(-2)!.body).toEqual(attempted);
    expect(server.cloud().snapshot?.game.moves).toBe(2);
  });
  it("automatically archives a guest and adopts a remote device, including a newer checkpoint than its cloud snapshot", async () => {
    const { server, coordinator, replace } = setup();
    const id = crypto.randomUUID();
    const cp = {
      runId: id,
      clientRunId: id,
      mode: "classic" as const,
      seed: 99,
      revision: 2,
      state: steps[2]!.after,
      completed: false,
    };
    server.runs.set(`a:${id}`, cp);
    server.setCloud({
      version: 1,
      mode: "classic",
      game: steps[0]!.after,
      checkpoint: { runId: id, revision: 1, moves: 1 },
    });
    coordinator.setOwner("a");
    await settle(coordinator);
    expect(replace).toHaveBeenCalledWith(
      expect.objectContaining({ game: cp.state }),
    );
    expect(coordinator.game.moves).toBe(3);
    expect(server.cloud().snapshot?.checkpoint?.revision).toBe(2);
    expect(
      recentArchives().some((entry) => entry.snapshot.game.moves === 0),
    ).toBe(true);
  });
  it("preserves a guest move made during bootstrap instead of replacing it mid-move", async () => {
    const { server, coordinator, replace } = setup();
    server.setCloud({ version: 1, mode: "classic", game: newGame(100) });
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    server.hold = async (path) => {
      if (!path.startsWith("save")) return;
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      server.hold = null;
    };
    coordinator.setOwner("a");
    const work = coordinator.flush();
    await waiting;
    coordinator.recordMove(steps[0]!.before, steps[0]!.after, steps[0]!.move);
    release();
    await work;
    expect(replace).not.toHaveBeenCalled();
    expect(coordinator.state.conflict?.local.game.moves).toBe(1);
    expect(server.calls.filter((call) => call.method === "PUT")).toHaveLength(
      0,
    );
  });
  it("detects genuine same-owner cross-device divergence on reload and keeps both copies", async () => {
    const first = setup();
    first.coordinator.setOwner("a");
    await first.coordinator.flush();
    first.coordinator.recordMove(
      steps[0]!.before,
      steps[0]!.after,
      steps[0]!.move,
    );
    first.server.setCloud({ version: 1, mode: "classic", game: newGame(123) });
    const second = setup(first.server, "classic", steps[0]!.after);
    second.coordinator.setOwner("a");
    await second.coordinator.flush();
    expect(second.coordinator.state.conflict?.local.game.moves).toBe(1);
    expect(second.coordinator.state.conflict?.remote.game.seed).toBe(123);
    expect(recentArchives()).toHaveLength(2);
    await second.coordinator.keepLocal();
    expect(first.server.cloud().snapshot?.game.moves).toBe(1);
  });
  it("does not upload account A's board or outbox to account B, and ignores an in-flight response for A", async () => {
    const { server, coordinator } = setup();
    coordinator.setOwner("a");
    await coordinator.flush();
    coordinator.recordMove(steps[0]!.before, steps[0]!.after, steps[0]!.move);
    coordinator.setOwner(null);
    server.owner = "b";
    coordinator.setOwner("b");
    await settle(coordinator);
    expect(server.cloud().snapshot?.game.moves).toBe(0);
    expect(server.cloud().snapshot?.checkpoint?.runId).not.toBe(
      [...server.runs.keys()].find((key) => key.startsWith("a:"))?.slice(2),
    );
    expect(
      [...server.runs.keys()].filter((key) => key.startsWith("b:")),
    ).toHaveLength(1);
  });
  it("drains and ranks a finished previous game after immediate New Game without a manual submit", async () => {
    const done = terminal();
    const { server, coordinator } = setup(
      new TestServer(),
      "classic",
      done[0]!.before,
    );
    coordinator.setOwner("a");
    await coordinator.flush();
    for (const step of done)
      coordinator.recordMove(step.before, step.after, step.move);
    coordinator.transition("classic", newGame(99), false);
    await settle(coordinator);
    expect(server.records.games).toBe(1);
    expect(coordinator.state.records?.games).toBe(1);
    expect(server.cloud().snapshot?.game.seed).toBe(99);
    expect(server.cloud().snapshot?.game.moves).toBe(0);
  });
  it("resumes legacy positions as ordinary saves without claiming a reconstructed score", async () => {
    const { server, coordinator } = setup(
      new TestServer(),
      "classic",
      steps[2]!.after,
    );
    coordinator.setOwner("a");
    await settle(coordinator);
    expect(server.cloud().snapshot?.game.moves).toBe(3);
    expect(server.cloud().snapshot?.checkpoint).toBeUndefined();
    expect(server.calls.some((call) => call.path === "play/start")).toBe(false);
  });
  it("uses independent mode CAS and keeps another-tab writers from overwriting cloud", async () => {
    const { server, coordinator } = setup();
    coordinator.setOwner("a");
    await coordinator.flush();
    coordinator.transition("daily", newGame(20261016), true);
    await settle(coordinator);
    expect(server.cloud("daily").snapshot?.mode).toBe("daily");
    expect(server.cloud("classic").snapshot?.mode).toBe("classic");
    coordinator.markStale();
    const count = server.calls.length;
    await coordinator.retrySync();
    expect(server.calls).toHaveLength(count);
    expect(coordinator.canPersistLocal()).toBe(false);
  });
});
