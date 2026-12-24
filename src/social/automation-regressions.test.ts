import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MoveJournal,
  applyMoves,
  recentArchives,
  store,
} from "../games/testing/blast";
import { newGame, type GameState } from "../games/blast/engine";
import { STORAGE_PREFIX, save } from "../storage";
import type { CloudSave, SaveSnapshot } from "../games/testing/blast";
import {
  GameAutomation,
  MAX_JOURNAL_OUTBOX,
  type AutomationTransport,
} from "./automation";
import {
  MemoryStorage,
  TestServer,
  progressRequest,
  terminal,
  witnessed,
  type SaveRequest,
} from "./automation-test-support";
import { SocialError } from "./client";

import { readSocial, SOCIAL_PREFIX, writeSocial } from "./proof";

beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function setup(
  server = new TestServer(),
  mode: SaveSnapshot["mode"] = "classic",
  seed = 99,
  call: AutomationTransport = server.call,
) {
  const replace = vi.fn();
  const c = new GameAutomation(store, mode, newGame(seed), {
    call,
    replace,
    changed: () => {},
    online: () => true,
  });
  return { c, server, replace };
}
async function settle(c: GameAutomation<GameState>, count = 20) {
  for (let i = 0; i < count && c.needsWork(); i++) await c.retrySync();
}
const journalKeys = () =>
  [...(localStorage as unknown as MemoryStorage).values.keys()].filter((k) =>
    k.startsWith(`${SOCIAL_PREFIX}journal:`),
  );
const keysFor = (id: string) =>
  journalKeys().filter(
    (k) =>
      k === `${SOCIAL_PREFIX}journal:${id}` ||
      k.startsWith(`${SOCIAL_PREFIX}journal:${id}:segment:`),
  );
const outbox = () => readSocial<string[]>("automation:outbox")!;
function ownedTerminal(
  seed: number,
  owner = "a",
  mode: "classic" | "seeded" | "daily" = "classic",
) {
  const j = MoveJournal.fresh(mode, newGame(seed))!;
  j.meta.owner = owner;
  for (const s of terminal(seed)) j.append(s.before, s.after, s.move);
  j.persist();
  return j;
}

describe("requested game seeds", () => {
  it.each([
    ["seeded", 20261015, 20261016],
    ["challenge", 711, 912],
  ] as const)(
    "archives an older %s cloud board and CAS-saves the requested seed",
    async (mode, previous, requested) => {
      const server = new TestServer();
      server.setCloud({ version: 1, mode, game: newGame(previous) });
      const { c, replace } = setup(server, mode, requested);
      c.setOwner("a");
      await settle(c);
      expect(c.game.seed).toBe(requested);
      expect(replace).not.toHaveBeenCalled();
      expect(c.state.conflict).toBeNull();
      expect(server.cloud(mode).snapshot?.game.seed).toBe(requested);
      expect(server.calls.find((c) => c.method === "PUT")?.body.revision).toBe(
        1,
      );
      expect(
        recentArchives().some((a) => a.snapshot.game.seed === previous),
      ).toBe(true);
    },
  );
  it("still adopts a same-seed cloud board", async () => {
    const server = new TestServer();
    const state = witnessed(20261016, 2).at(-1)!.after;
    server.setCloud({ version: 1, mode: "seeded", game: state });
    const { c, replace } = setup(server, "seeded", 20261016);
    c.setOwner("a");
    await settle(c);
    expect(c.game).toEqual(state);
    expect(replace).toHaveBeenCalled();
  });
});

describe("a retired mode", () => {
  it("still sends finished Daily games, silently, and drops unfinished ones", async () => {
    const server = new TestServer();
    const finished = ownedTerminal(20261015, "a", "daily");
    const open = MoveJournal.fresh("daily", newGame(20261016))!;
    open.meta.owner = "a";
    open.persist();
    writeSocial("automation:outbox", [finished.meta.id, open.meta.id]);
    const { c } = setup(server);
    c.setOwner("a");
    await settle(c);
    expect(server.records.games).toBe(1);
    expect(keysFor(finished.meta.id)).toEqual([]);
    expect(keysFor(open.meta.id)).toEqual([]);
    expect(c.state.rankedFinish).toBeNull();
    expect(c.state.syncState).toBe("saved");
  });
});

describe("definitive play refusals", () => {
  it.each(["RUN_INVALID", "REPLAY_INVALID", "MUTATION_REUSED", "RUN_LIMIT"])(
    "downgrades %s at start once, then continues ordinary cloud saving",
    async (code) => {
      const server = new TestServer();
      let attempts = 0;
      const call: AutomationTransport = async (path, method, body) => {
        if (path === "play/start") {
          attempts++;
          throw new SocialError("Rejected", 409, code);
        }
        return server.call(path, method, body);
      };
      const { c } = setup(server, "classic", 99, call);
      c.setOwner("a");
      await settle(c);
      for (const s of witnessed(99, 3)) c.recordMove(s.before, s.after, s.move);
      await settle(c);
      expect(attempts).toBe(1);
      expect(c.journal?.meta.eligible).toBe(false);
      expect(
        readSocial<{ eligible: boolean }>(`journal:${c.journal!.meta.id}`)
          ?.eligible,
      ).toBe(false);
      expect(c.state.syncState).toBe("saved");
      expect(server.cloud().snapshot).toMatchObject({ game: { moves: 3 } });
      expect(server.cloud().snapshot?.checkpoint).toBeUndefined();
    },
  );
  it("drops a permanently rejected old game's disk keys and drains later games", async () => {
    const server = new TestServer();
    const old = ownedTerminal(42);
    const later = ownedTerminal(43, "a", "seeded");
    writeSocial("automation:outbox", [old.meta.id, later.meta.id]);
    const call: AutomationTransport = async (path, method, body) => {
      if (
        path === "play/progress" &&
        progressRequest(body).runId === old.meta.id
      )
        throw new SocialError("No", 400, "REPLAY_INVALID");
      return server.call(path, method, body);
    };
    const { c } = setup(server, "classic", 99, call);
    c.setOwner("a");
    await settle(c);
    expect(keysFor(old.meta.id)).toEqual([]);
    expect(keysFor(later.meta.id)).toEqual([]);
    expect(server.records.games).toBe(1);
    expect(server.cloud().snapshot?.game.seed).toBe(99);
    expect(c.state.syncState).toBe("saved");
  });
  it.each([
    [503, "RUN_NOT_READY"],
    [429, "REPLAY_BUSY"],
  ] as const)(
    "keeps the exact pending identity and retry deadline for %s %s",
    async (status, code) => {
      const server = new TestServer();
      let reject = true;
      const packets: unknown[] = [];
      const call: AutomationTransport = async (path, method, body) => {
        if (path === "play/progress") {
          packets.push(structuredClone(body));
          if (reject) throw new SocialError("Wait", status, code, 20_000);
        }
        return server.call(path, method, body);
      };
      const { c } = setup(server, "classic", 99, call);
      c.setOwner("a");
      await settle(c);
      const s = witnessed(99, 1)[0]!;
      c.recordMove(s.before, s.after, s.move);
      await c.retrySync();
      expect(c.journal?.meta.eligible).toBe(true);
      expect(c.journal?.meta.pending).not.toBeNull();
      expect(c.nextDelay()).toBeGreaterThan(19_000);
      await c.flush();
      expect(packets).toHaveLength(1);
      reject = false;
      await settle(c);
      expect(packets).toHaveLength(2);
      expect(packets[1]).toEqual(packets[0]);
      expect(server.cloud().snapshot?.game.moves).toBe(1);
    },
  );
  it.each(["lower", "different ID"] as const)(
    "does not restart compacted history after a %s acknowledgement",
    async (kind) => {
      const server = new TestServer();
      let regress = false;
      const call: AutomationTransport = async <T>(
        path: string,
        method?: string,
        body?: unknown,
      ): Promise<T> => {
        if (regress && path === "play/progress") {
          const previous = server.runs.get(`a:${progressRequest(body).runId}`)!;
          const result: typeof previous = {
            ...previous,
            ...(kind === "lower"
              ? { revision: 0, state: newGame(99) }
              : { runId: "new-server-run" }),
          };
          return result as T;
        }
        return server.call(path, method, body);
      };
      const { c } = setup(server, "classic", 99, call);
      c.setOwner("a");
      await settle(c);
      const steps = witnessed(99, 4);
      for (const s of steps.slice(0, 3))
        c.recordMove(s.before, s.after, s.move);
      await settle(c);
      const id = c.journal!.meta.id;
      expect(c.journal?.start).toBe(3);
      regress = true;
      const s = steps[3]!;
      c.recordMove(s.before, s.after, s.move);
      await settle(c);
      expect(c.journal?.meta.id).toBe(id);
      expect(c.journal?.meta.eligible).toBe(false);
      expect(server.calls.filter((c) => c.path === "play/start")).toHaveLength(
        1,
      );
      expect(server.cloud().snapshot?.game.moves).toBe(4);
      expect(server.cloud().snapshot?.checkpoint).toBeUndefined();
    },
  );
  it("falls back to an ordinary board when reload finds an expired compacted checkpoint", async () => {
    const first = setup();
    first.c.setOwner("a");
    await settle(first.c);
    const s = witnessed(99, 1)[0]!;
    first.c.recordMove(s.before, s.after, s.move);
    await settle(first.c);
    first.server.runs.clear();
    first.c.dispose();
    const reloaded = new GameAutomation(store, "classic", s.after, {
      call: first.server.call,
      replace: vi.fn(),
      changed: () => {},
      online: () => true,
    });
    reloaded.setOwner("a");
    await settle(reloaded);
    expect(reloaded.journal?.meta.eligible).toBe(false);
    expect(first.server.cloud().snapshot?.checkpoint).toBeUndefined();
    const next = witnessed(99, 2)[1]!;
    reloaded.recordMove(next.before, next.after, next.move);
    await settle(reloaded);
    expect(first.server.cloud().snapshot?.game.moves).toBe(2);
    expect(first.server.cloud().snapshot?.checkpoint).toBeUndefined();
  });
});

describe("bounded journal lifecycle", () => {
  it("keeps only the current guest journal after repeated terminal games/new games", () => {
    const { c } = setup(new TestServer(), "classic", 42);
    c.setOwner(null);
    for (let i = 0; i < 20; i++) {
      if (i) c.transition("classic", newGame(42), false);
      for (const s of terminal(42)) c.recordMove(s.before, s.after, s.move);
    }
    c.transition("classic", newGame(99), false);
    expect(journalKeys()).toEqual([
      `${SOCIAL_PREFIX}journal:${c.journal!.meta.id}`,
    ]);
    expect(outbox()).toEqual([c.journal!.meta.id]);
  });
  it("reclaims corrupt indexed metadata and orphan segments without touching ordinary storage", () => {
    save("game:classic", newGame(777));
    writeSocial("journal:broken", { id: "broken", end: 50000 });
    writeSocial("journal:broken:segment:0", [{ index: 0 }]);
    writeSocial("journal:orphan:segment:7000", [1]);
    writeSocial("journal:unindexed", {});
    writeSocial("automation:outbox", ["broken", "missing"]);
    const { c } = setup();
    expect(journalKeys()).toEqual([
      `${SOCIAL_PREFIX}journal:${c.journal!.meta.id}`,
    ]);
    expect(
      JSON.parse(localStorage.getItem(`${STORAGE_PREFIX}game:classic`)!),
    ).toEqual(newGame(777));
  });
  it("cleans an abandoned use-remote journal including its segments", async () => {
    const { c, server } = setup();
    c.setOwner("a");
    await settle(c);
    const s = witnessed(99, 1)[0]!;
    c.recordMove(s.before, s.after, s.move);
    const old = c.journal!.meta.id;
    server.setCloud({ version: 1, mode: "classic", game: newGame(111) });
    // Definitive CAS divergence creates the ordinary chooser before adoptRemote.
    c.state.conflict = {
      local: { version: 1, mode: "classic", game: c.game },
      remote: server.cloud().snapshot!,
    };
    await c.adoptRemote();
    expect(c.game.seed).toBe(111);
    expect(keysFor(old)).toEqual([]);
    expect(outbox()).not.toContain(old);
  });
  it("does not reclaim an in-flight journal on transition, then removes it after settlement", async () => {
    const { c, server } = setup();
    c.setOwner("a");
    await settle(c);
    const s = witnessed(99, 1)[0]!;
    c.recordMove(s.before, s.after, s.move);
    const old = c.journal!.meta.id;
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>((r) => {
      entered = r;
    });
    server.hold = async (path) => {
      if (path !== "play/progress") return;
      entered();
      await new Promise<void>((r) => {
        release = r;
      });
      server.hold = null;
    };
    const flushing = c.retrySync();
    await waiting;
    c.transition("classic", newGame(100), false);
    expect(keysFor(old).length).toBeGreaterThan(0);
    expect(outbox()).toContain(old);
    release();
    await flushing;
    await settle(c);
    expect(keysFor(old)).toEqual([]);
    expect(outbox()).not.toContain(old);
    expect(server.cloud().snapshot?.game.seed).toBe(100);
  });
  it("retains a terminal in-flight packet through New Game and removes all disk keys after ack", async () => {
    const { c, server } = setup(new TestServer(), "classic", 42);
    c.setOwner("a");
    await settle(c);
    for (const s of terminal(42)) c.recordMove(s.before, s.after, s.move);
    const old = c.journal!.meta.id;
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>((r) => {
      entered = r;
    });
    server.hold = async (path) => {
      if (path !== "play/progress") return;
      entered();
      await new Promise<void>((r) => {
        release = r;
      });
      server.hold = null;
    };
    const flushing = c.retrySync();
    await waiting;
    c.transition("classic", newGame(99), false);
    expect(keysFor(old).length).toBeGreaterThan(0);
    release();
    await flushing;
    await settle(c);
    expect(server.records.games).toBe(1);
    expect(keysFor(old)).toEqual([]);
    expect(outbox()).not.toContain(old);
  });
  it("keeps a reload-advanced owned ancestor journal when switching modes before bootstrap", async () => {
    const { c, server } = setup();
    c.setOwner("a");
    await settle(c);
    const steps = witnessed(99, 3);
    c.recordMove(steps[0]!.before, steps[0]!.after, steps[0]!.move);
    await settle(c);
    c.dispose();
    const reloaded = new GameAutomation(store, "classic", steps[0]!.after, {
      call: server.call,
      replace: vi.fn(),
      changed: () => {},
      online: () => true,
    });
    reloaded.setOwner("a");
    for (const s of steps.slice(1))
      reloaded.recordMove(s.before, s.after, s.move);
    const id = reloaded.journal!.meta.id;
    reloaded.transition("seeded", newGame(20261016), true);
    expect(outbox()).toContain(id);
    expect(MoveJournal.load(id)?.meta.state).toEqual(steps[2]!.after);
  });
  it("retains another mode/owner's legitimate unfinished binding without uploading it", async () => {
    const { c, server } = setup();
    c.setOwner("a");
    await settle(c);
    const s = witnessed(99, 1)[0]!;
    c.recordMove(s.before, s.after, s.move);
    const owned = c.journal!.meta.id;
    c.transition("seeded", newGame(20261016), true);
    await settle(c);
    c.setOwner("b");
    server.owner = "b";
    const before = server.calls.length;
    await settle(c);
    expect(keysFor(owned).length).toBeGreaterThan(0);
    expect(outbox()).toContain(owned);
    expect(
      server.calls
        .slice(before)
        .filter((c) => c.path.startsWith("play/") && c.method === "POST")
        .every((c) =>
          c.path === "play/start"
            ? c.body.clientRunId !== owned
            : c.path === "play/progress" && c.body.runId !== owned,
        ),
    ).toBe(true);
    expect(server.cloud("seeded").snapshot?.game.moves).toBe(0);
  });
  it("retains the previous owner's unfinished binding after the same-mode link is replaced on sign-in", async () => {
    const { c, server } = setup();
    c.setOwner("a");
    await settle(c);
    const s = witnessed(99, 1)[0]!;
    c.recordMove(s.before, s.after, s.move);
    const id = c.journal!.meta.id;
    server.owner = "b";
    c.setOwner("b");
    await settle(c);
    expect(outbox()).toContain(id);
    expect(MoveJournal.load(id)?.meta.state).toEqual(s.after);
    expect(MoveJournal.load(id)?.meta.owner).toBe("a");
    expect(server.cloud().snapshot?.game.moves).toBe(0);
  });
  it("caps foreign-owner pending games and archives overflow as ordinary boards", () => {
    const ids: string[] = [];
    for (let i = 0; i < MAX_JOURNAL_OUTBOX + 6; i++)
      ids.push(ownedTerminal(42, "b").meta.id);
    writeSocial("automation:outbox", ids);
    const { c } = setup();
    expect(outbox()).toHaveLength(MAX_JOURNAL_OUTBOX);
    expect(outbox()).toContain(c.journal!.meta.id);
    expect(journalKeys().filter((k) => !k.includes(":segment:"))).toHaveLength(
      MAX_JOURNAL_OUTBOX,
    );
    expect(recentArchives().length).toBeGreaterThan(0);
    expect(
      recentArchives().every(
        (a) => !a.snapshot.checkpoint && !a.snapshot.proof,
      ),
    ).toBe(true);
  });
  it("reclaims orphan history under quota without changing an existing ordinary board", () => {
    save("game:classic", newGame(777));
    writeSocial(
      "journal:orphan:segment:0",
      Array(200).fill({ index: 0, row: 0, col: 0 }),
    );
    const normal = localStorage.getItem(`${STORAGE_PREFIX}game:classic`);
    const original = localStorage.setItem.bind(localStorage);
    vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (localStorage.getItem(`${SOCIAL_PREFIX}journal:orphan:segment:0`))
        throw new Error("Quota");
      original(key, value);
    });
    const { c } = setup();
    expect(keysFor("orphan")).toEqual([]);
    expect(localStorage.getItem(`${STORAGE_PREFIX}game:classic`)).toBe(normal);
    const s = witnessed(99, 1)[0]!;
    expect(() => c.recordMove(s.before, s.after, s.move)).not.toThrow();
    expect(c.game.moves).toBe(1);
  });
});

describe("fork choices and unrelated terminal outbox", () => {
  it("Keep Local downgrades a same-checkpoint fork before retry and asks only once", async () => {
    const { c: first, server } = setup();
    first.setOwner("a");
    await settle(first);
    const cp = [...server.runs.values()][0]!;
    const remote = applyMoves(cp.state, [{ index: 1, row: 0, col: 0 }]);
    const s = witnessed(99, 1)[0]!;
    first.recordMove(s.before, s.after, s.move);
    server.runs.set(`a:${cp.runId}`, { ...cp, revision: 1, state: remote });
    server.setCloud({
      version: 1,
      mode: "classic",
      game: remote,
      checkpoint: { runId: cp.runId, revision: 1, moves: 1 },
    });
    // Persist an ambiguous ordinary CAS and reload through the public API. Its
    // retry must reach SAVE_CONFLICT before progress can expose the fork; the
    // chooser itself must invalidate the still-eligible shared-run journal.
    const bindingKey = "automation:binding:a:classic";
    const binding = readSocial<{
      owner: string;
      writer: string;
      base: CloudSave;
      local: SaveSnapshot;
      pending: SaveRequest | null;
    }>(bindingKey)!;
    const pending: SaveRequest = {
      revision: 0,
      mutationId: crypto.randomUUID(),
      snapshot: { version: 1, mode: "classic", game: s.after },
    };
    expect(writeSocial(bindingKey, { ...binding, pending })).toBe(true);
    first.dispose();
    const c = new GameAutomation(store, "classic", s.after, {
      call: server.call,
      replace: vi.fn(),
      changed: () => {},
      online: () => true,
    });
    c.setOwner("a");
    const beforeRetry = server.calls.length;
    await c.retrySync();
    const retried = server.calls.slice(beforeRetry);
    expect(retried.find((call) => call.method === "PUT")?.body).toEqual(
      pending,
    );
    expect(retried.some((call) => call.path === "play/progress")).toBe(false);
    expect(c.state.conflict).not.toBeNull();
    expect(c.journal?.meta.eligible).toBe(true);
    await c.keepLocal();
    await settle(c);
    expect(c.state.conflict).toBeNull();
    expect(c.journal?.meta.eligible).toBe(false);
    expect(server.cloud().snapshot?.game).toEqual(s.after);
    expect(server.cloud().snapshot?.checkpoint).toBeUndefined();
    expect(c.journal?.snapshot()).toBeNull();
    const count = server.calls.filter((c) => c.path === "play/progress").length;
    await c.retrySync();
    expect(c.state.conflict).toBeNull();
    expect(server.calls.filter((c) => c.path === "play/progress")).toHaveLength(
      count,
    );
  });
  it("drains finished other-mode games while the selected game still needs a conflict choice", async () => {
    const old = ownedTerminal(20261016, "a", "seeded");
    writeSocial("automation:outbox", [old.meta.id]);
    const { c, server } = setup();
    c.setOwner("a");
    const local = { version: 1, mode: "classic", game: c.game } as SaveSnapshot;
    c.state.conflict = { local, remote: { ...local, game: newGame(100) } };
    c.state.syncState = "conflict";
    expect(c.needsWork()).toBe(true);
    await settle(c);
    expect(server.records.games).toBe(1);
    expect(keysFor(old.meta.id)).toEqual([]);
    expect(c.state.syncState).toBe("conflict");
    expect(c.state.conflict).not.toBeNull();
    expect(c.needsWork()).toBe(false);
    expect(server.cloud().snapshot).toBeNull();
  });
});
