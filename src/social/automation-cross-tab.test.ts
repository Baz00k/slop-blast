import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoveJournal, recentArchives, store } from "../games/testing/blast";
import { newGame, type GameState } from "../games/blast/engine";
import type { PlayCheckpoint, SaveSnapshot } from "../games/testing/blast";
import {
  GameAutomation,
  MAX_JOURNAL_OUTBOX,
  type AutomationOptions,
  type AutomationTransport,
} from "./automation";
import {
  MemoryStorage,
  TestServer,
  terminal,
  witnessed,
} from "./automation-test-support";
import { SocialError } from "./client";

import { readSocial, SOCIAL_PREFIX, writeSocial } from "./proof";

beforeEach(() => vi.stubGlobal("localStorage", new MemoryStorage()));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const keysFor = (id: string) =>
  [...(localStorage as unknown as MemoryStorage).values.keys()].filter(
    (key) =>
      key === `${SOCIAL_PREFIX}journal:${id}` ||
      key.startsWith(`${SOCIAL_PREFIX}journal:${id}:segment:`),
  );
const outbox = () => readSocial<string[]>("automation:outbox")!;
function tab(
  server: TestServer,
  mode: SaveSnapshot["mode"],
  seed: number,
  overrides: Partial<AutomationOptions> = {},
) {
  return new GameAutomation(store, mode, newGame(seed), {
    call: server.call,
    changed: () => {},
    replace: () => {},
    online: () => true,
    ...overrides,
  });
}
async function settle(c: GameAutomation<GameState>) {
  for (let i = 0; i < 12 && c.needsWork(); i++) await c.retrySync();
}
function play(
  c: GameAutomation<GameState>,
  steps: ReturnType<typeof witnessed>,
) {
  for (const s of steps) c.recordMove(s.before, s.after, s.move);
}
async function queuedTerminal(server: TestServer, seed = 20261016) {
  const journal = MoveJournal.fresh("seeded", newGame(seed))!;
  journal.meta.owner = "a";
  journal.persist();
  journal.acknowledge(
    await server.call<PlayCheckpoint>("play/start", "POST", {
      clientRunId: journal.meta.id,
      mode: "seeded",
      seed,
      rulesVersion: journal.meta.state.rulesVersion,
    }),
  );
  playJournal(journal, terminal(seed));
  writeSocial("automation:outbox", [...outbox(), journal.meta.id]);
  return journal;
}
function playJournal(j: MoveJournal, steps: ReturnType<typeof witnessed>) {
  for (const s of steps) expect(j.append(s.before, s.after, s.move)).toBe(true);
}

describe("shared-storage journal coordination", () => {
  it("refreshes another tab's cached move-3 metadata before pruning its move-8 link, then saves move 12", async () => {
    const server = new TestServer();
    const steps = witnessed(20261016, 12);
    const b = tab(server, "seeded", 20261016);
    b.setOwner("a");
    await settle(b);
    play(b, steps.slice(0, 3));
    await settle(b);
    const a = tab(server, "classic", 7);
    a.setOwner("a");
    await settle(a);
    const classic = structuredClone(server.cloud("classic"));
    await a.flush(true);
    const id = b.journal!.meta.id;
    play(b, steps.slice(3, 8));
    const before = keysFor(id).map((key) => [key, localStorage.getItem(key)]);
    await a.flush(true);
    expect(keysFor(id).map((key) => [key, localStorage.getItem(key)])).toEqual(
      before,
    );
    expect(readSocial(`automation:local:seeded:20261016`)).toMatchObject({
      journalId: id,
      game: { moves: 8 },
    });
    play(b, steps.slice(8));
    await settle(b);
    expect(b.journal?.meta.eligible).toBe(true);
    expect(b.state.syncState).toBe("saved");
    expect(server.runs.get(`a:${id}`)?.state.moves).toBe(12);
    expect(server.cloud("seeded").snapshot).toMatchObject({
      game: { moves: 12 },
      checkpoint: { runId: id, moves: 12 },
    });
    expect(server.cloud("classic")).toEqual(classic);
  });

  it.each(["sequential", "concurrent"] as const)(
    "lets the selected Classic save finish while another live tab owns an offline terminal seeded game (%s reconnect)",
    async (reconnect) => {
      const server = new TestServer();
      let online = true;
      const b = tab(server, "seeded", 20261016, { online: () => online });
      b.setOwner("a");
      await settle(b);
      const a = tab(server, "classic", 7, { online: () => online });
      a.setOwner("a");
      await settle(a);
      const done = terminal(20261016);
      online = false;
      play(b, done);
      const id = b.journal!.meta.id;
      await a.flush(true);
      expect(MoveJournal.load(id)?.meta.state).toEqual(done.at(-1)!.after);
      const classicSteps = witnessed(7, 1);
      play(a, classicSteps);
      online = true;
      await a.flush(true);
      expect(a.state.syncState).toBe("saved");
      expect(server.cloud("classic").snapshot?.game).toEqual(
        classicSteps[0]!.after,
      );
      expect(server.records.games).toBe(0);
      expect(b.journal?.meta.pending).toBeNull();
      const classic = structuredClone(server.cloud("classic"));
      if (reconnect === "concurrent")
        await Promise.all([a.retrySync(), b.retrySync()]);
      else await b.retrySync();
      for (let i = 0; i < 6; i++) {
        await a.retrySync();
        await b.retrySync();
      }
      expect(b.state.conflict).toBeNull();
      expect(b.state.syncState).toBe("saved");
      expect(b.journal?.meta.eligible).toBe(true);
      expect(server.runs.get(`a:${id}`)).toMatchObject({
        completed: true,
        state: done.at(-1)!.after,
      });
      expect(server.cloud("seeded").snapshot).toMatchObject({
        game: done.at(-1)!.after,
        checkpoint: { runId: id, moves: done.length },
      });
      expect(server.records.games).toBe(1);
      expect(b.state.records?.games).toBe(1);
      expect(server.cloud("classic")).toEqual(classic);
    },
  );

  it.each([false, true])(
    "keeps another tab's current guest Classic journal when a seeded game is constructed (terminal=%s)",
    async (finished) => {
      const server = new TestServer();
      const b = tab(server, "classic", 42);
      b.setOwner(null);
      const steps = finished ? terminal(42) : witnessed(42, 4);
      play(b, steps);
      const id = b.journal!.meta.id;
      const before = keysFor(id).map((key) => [key, localStorage.getItem(key)]);
      const a = tab(server, "seeded", 20261016);
      a.setOwner(null);
      await a.flush(true);
      expect(
        keysFor(id).map((key) => [key, localStorage.getItem(key)]),
      ).toEqual(before);
      expect(outbox()).toContain(id);
      expect(MoveJournal.load(id)?.meta.owner).toBeNull();
      b.setOwner("a");
      await settle(b);
      expect(server.cloud().snapshot).toMatchObject({
        game: steps.at(-1)!.after,
        checkpoint: { runId: id },
      });
      expect(server.records.games).toBe(finished ? 1 : 0);
    },
  );

  it.each([null, "a"])(
    "keeps a validated link ancestor when another tab observes the journal write before its link (owner=%s)",
    async (owner) => {
      const server = new TestServer();
      const b = tab(server, "classic", 5);
      b.setOwner(owner);
      await settle(b);
      const steps = witnessed(5, 6);
      play(b, steps.slice(0, 4));
      const linkKey = "automation:local:classic";
      const previousLink = readSocial(linkKey);
      play(b, steps.slice(4, 5));
      // Cross-process observation between append's metadata commit and
      // persistLocal's link write: the existing board is a proven prefix.
      writeSocial(linkKey, previousLink);
      const id = b.journal!.meta.id;
      const before = keysFor(id).map((key) => [key, localStorage.getItem(key)]);
      const a = tab(server, "seeded", 20261016);
      a.setOwner(owner);
      expect(
        keysFor(id).map((key) => [key, localStorage.getItem(key)]),
      ).toEqual(before);
      expect(MoveJournal.load(id)?.meta.state.moves).toBe(5);
      expect(readSocial(linkKey)).toEqual(previousLink);
      play(b, steps.slice(5));
      b.setOwner("a");
      await settle(b);
      expect(b.journal?.meta.eligible).toBe(true);
      expect(b.state.syncState).toBe("saved");
      expect(server.cloud().snapshot?.checkpoint?.moves).toBe(6);
    },
  );

  it("does not upload another account's live terminal journal", async () => {
    const server = new TestServer();
    const b = tab(server, "seeded", 20261016);
    b.setOwner("a");
    await settle(b);
    const done = terminal(20261016);
    play(b, done);
    const id = b.journal!.meta.id;
    server.owner = "b";
    const a = tab(server, "classic", 7);
    a.setOwner("b");
    const start = server.calls.length;
    await settle(a);
    expect(a.state.syncState).toBe("saved");
    expect(server.cloud().snapshot?.game).toEqual(newGame(7));
    expect(server.calls.slice(start).some((c) => c.body?.runId === id)).toBe(
      false,
    );
    expect(MoveJournal.load(id)?.remaining).toBe(done.length);
    expect(MoveJournal.load(id)?.meta.owner).toBe("a");
    expect(server.records.games).toBe(0);
  });

  it("a second coordinator's constructor protects a packet already in flight", async () => {
    const server = new TestServer();
    const b = tab(server, "seeded", 20261016);
    b.setOwner("a");
    await settle(b);
    play(b, witnessed(20261016, 1));
    let entered!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => (entered = resolve));
    server.hold = async (path) => {
      if (path !== "play/progress") return;
      entered();
      await new Promise<void>((resolve) => (release = resolve));
      server.hold = null;
    };
    const request = b.retrySync();
    await waiting;
    const id = b.journal!.meta.id;
    const pending = structuredClone(b.journal!.meta.pending);
    const a = tab(server, "classic", 7);
    a.setOwner("a");
    expect(MoveJournal.load(id)?.meta.pending).toEqual(pending);
    expect(keysFor(id).length).toBeGreaterThan(1);
    release();
    await request;
    expect(b.state.syncState).toBe("saved");
    expect(server.cloud("seeded").snapshot?.game.moves).toBe(1);
    expect(b.journal?.meta.eligible).toBe(true);
  });

  it("rechecks a delayed packet inside the browser writer lock after another coordinator acknowledges it", async () => {
    const server = new TestServer();
    const a = tab(server, "classic", 7);
    a.setOwner("a");
    await settle(a);
    const old = await queuedTerminal(server);
    let entered!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => (entered = resolve));
    a.updateOptions({
      call: server.call,
      changed: () => {},
      replace: () => {},
      online: () => true,
      lock: async (work) => {
        entered();
        await new Promise<void>((resolve) => (release = resolve));
        return work();
      },
    });
    const delayed = a.retrySync();
    await waiting;
    const packet = structuredClone(MoveJournal.load(old.meta.id)!.meta.pending);
    const b = tab(server, "classic", 9);
    b.setOwner("a");
    await settle(b);
    expect(server.records.games).toBe(1);
    const sent = server.calls.filter(
      (c) => c.path === "play/progress" && c.body.runId === old.meta.id,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toEqual(packet);
    release();
    await delayed;
    expect(server.calls.filter((c) => c.path === "play/progress")).toHaveLength(
      1,
    );
    expect(server.records.games).toBe(1);
    expect(a.state.error).toBe("");
    expect(a.journal?.meta.eligible).toBe(true);
    expect(keysFor(old.meta.id)).toEqual([]);
  });
});

describe("bounded cross-tab retention", () => {
  it("archives old seeded links at 32 journals without evicting another tab's live guest", () => {
    const server = new TestServer();
    const b = tab(server, "classic", 42);
    b.setOwner(null);
    play(b, witnessed(42, 1));
    const id = b.journal!.meta.id;
    const a = tab(server, "seeded", 20261016);
    a.setOwner(null);
    for (let i = 1; i <= MAX_JOURNAL_OUTBOX + 8; i++)
      a.transition("seeded", newGame(20261016 + i), false);
    expect(outbox()).toHaveLength(MAX_JOURNAL_OUTBOX);
    expect(outbox()).toContain(id);
    expect(MoveJournal.load(id)?.meta.state.moves).toBe(1);
    expect(recentArchives()).toHaveLength(5);
    expect(recentArchives().every((a) => !a.snapshot.checkpoint)).toBe(true);
  });

  it("never evicts live writers even if all 32 other retention slots are occupied", () => {
    const server = new TestServer();
    const tabs = Array.from({ length: MAX_JOURNAL_OUTBOX + 1 }, (_, i) =>
      tab(server, "seeded", 20261016 + i),
    );
    expect(outbox()).toHaveLength(MAX_JOURNAL_OUTBOX + 1);
    for (const c of tabs) expect(keysFor(c.journal!.meta.id)).toHaveLength(1);
    tabs[0]!.dispose();
    tabs.at(-1)!.transition("seeded", newGame(20261201), false);
    expect(outbox()).toHaveLength(MAX_JOURNAL_OUTBOX);
    for (const c of tabs.slice(1))
      expect(keysFor(c.journal!.meta.id)).toHaveLength(1);
  });

  it("expires abandoned writer leases but refuses eviction when archiving fails", () => {
    vi.useFakeTimers();
    const server = new TestServer();
    const tabs = Array.from({ length: MAX_JOURNAL_OUTBOX }, (_, i) =>
      tab(server, "seeded", 20261016 + i),
    );
    const oldest = tabs[0]!.journal!.meta.id;
    vi.advanceTimersByTime(6 * 60_000);
    const normal = localStorage.setItem.bind(localStorage);
    vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (key.includes("archive:")) throw new Error("Quota");
      normal(key, value);
    });
    const a = tab(server, "classic", 7);
    expect(outbox()).toHaveLength(MAX_JOURNAL_OUTBOX + 1);
    expect(keysFor(oldest)).toHaveLength(1);
    expect(a.state.notice).toContain("could not be archived");
    vi.restoreAllMocks();
    a.setOwner(null);
    expect(outbox()).toHaveLength(MAX_JOURNAL_OUTBOX);
    expect(keysFor(oldest)).toEqual([]);
  });
});

describe("ordinary-save corruption backstop", () => {
  it.each(["missing", "null move", "non-array"] as const)(
    "persists an ineligible journal and saves the ordinary board after %s packet history",
    async (damage) => {
      const server = new TestServer();
      const c = tab(server, "classic", 99);
      c.setOwner("a");
      await settle(c);
      play(c, witnessed(99, 3));
      const id = c.journal!.meta.id;
      const key = `journal:${id}:segment:0`;
      writeSocial(
        key,
        damage === "missing"
          ? null
          : damage === "null move"
            ? [null, null, null]
            : { 0: { index: 0, row: 0, col: 0 } },
      );
      await settle(c);
      expect(c.journal?.meta.eligible).toBe(false);
      expect(readSocial(`journal:${id}`)).toMatchObject({ eligible: false });
      expect(c.state.syncState).toBe("saved");
      expect(server.cloud().snapshot?.game.moves).toBe(3);
      expect(server.cloud().snapshot?.checkpoint).toBeUndefined();
      expect(server.calls.filter((c) => c.path === "play/progress")).toEqual(
        [],
      );
      expect(c.state.notice).toContain("no longer be verified");
    },
  );

  it("attempts a server INVALID_BODY packet only once and continues ordinary saves", async () => {
    const server = new TestServer();
    let attempts = 0;
    const call: AutomationTransport = async (path, method, body) => {
      if (path === "play/progress") {
        attempts++;
        throw new SocialError("Invalid JSON object.", 400, "INVALID_BODY");
      }
      return server.call(path, method, body);
    };
    const c = tab(server, "classic", 99, { call });
    c.setOwner("a");
    await settle(c);
    const steps = witnessed(99, 3);
    play(c, steps.slice(0, 2));
    await settle(c);
    play(c, steps.slice(2));
    await settle(c);
    expect(attempts).toBe(1);
    expect(c.journal?.meta.eligible).toBe(false);
    expect(readSocial(`journal:${c.journal!.meta.id}`)).toMatchObject({
      eligible: false,
    });
    expect(c.state.syncState).toBe("saved");
    expect(server.cloud().snapshot?.game.moves).toBe(3);
    expect(server.cloud().snapshot?.checkpoint).toBeUndefined();
  });

  it.each([
    [0, ""],
    [503, "INVALID_BODY"],
    [429, "REPLAY_BUSY"],
  ] as const)(
    "preserves the exact retry packet for a nondefinitive failure (%s %s)",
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
      const c = tab(server, "classic", 99, { call });
      c.setOwner("a");
      await settle(c);
      play(c, witnessed(99, 1));
      await c.retrySync();
      expect(c.journal?.meta.eligible).toBe(true);
      expect(c.journal?.meta.pending).toEqual(packets[0]);
      expect(c.nextDelay()).toBeGreaterThan(19_000);
      reject = false;
      await settle(c);
      expect(packets).toHaveLength(2);
      expect(packets[1]).toEqual(packets[0]);
      expect(c.state.syncState).toBe("saved");
      expect(server.cloud().snapshot?.checkpoint?.moves).toBe(1);
    },
  );
});
