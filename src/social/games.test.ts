import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BaseRun, Game } from "../games/game";
import { newGame, placePiece } from "../games/blast/engine";
import { serverGames } from "../games/server";
import { arrows, type ArrowsState } from "../games/testing/arrows";
import { blast, store as blastStore } from "../games/testing/blast";
import { pad, type PadState } from "../games/testing/pad";
import type { Run } from "../games/game";
import { readSocialConfig } from "../server/config.server";
import { openDatabase } from "../server/db/client";
import { Store } from "../server/db/store";
import { SocialApi } from "../server/social.server";
import { TestActor } from "../server/test-helpers";
import {
  GameAutomation,
  MAX_JOURNAL_OUTBOX,
  syncDelay,
  type AutomationTransport,
} from "./automation";
import { MemoryStorage } from "./automation-test-support";
import { syncInactive } from "./background";
import { SocialError } from "./client";
import { journals } from "./journal";
import { gameStore, SOCIAL_PREFIX, type GameStore } from "./proof";
import { gameKey, save, STORAGE_PREFIX } from "../storage";

// The shared sync code against the real server, playing games that share
// nothing with Blast. Blast's own suites cover the same code in more depth.
const arrowsStore = gameStore(arrows);
const padStore = gameStore(pad);
type Arrows = Run<ArrowsState>;
type Pad = Run<PadState>;

let database: Store, api: SocialApi, alice: TestActor, bob: TestActor;
beforeEach(async () => {
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("window", new EventTarget());
  database = new Store(
    openDatabase(":memory:"),
    new Map([
      ...serverGames,
      ["arrows", arrows as unknown as Game],
      ["pad", pad as unknown as Game],
    ]),
  );
  api = new SocialApi(
    readSocialConfig({ PUBLIC_ORIGIN: "https://game.example" })!,
    database,
  );
  alice = new TestActor(api);
  bob = new TestActor(api);
  await alice.register("Alice");
  await bob.register("Bob");
});
afterEach(() => {
  database.close();
  vi.unstubAllGlobals();
});

const transport =
  (actor: TestActor, after?: (request: string) => void): AutomationTransport =>
  async <T>(path: string, method = "GET", body?: unknown) => {
    const response = await actor.request(method, path, body);
    const json = await response.json();
    after?.(`${method} ${path}`);
    if (!response.ok)
      throw new SocialError(json.error, response.status, json.code);
    return json as T;
  };
function open<R extends BaseRun>(
  store: GameStore<R>,
  mode: string,
  run: R,
  call = transport(alice),
) {
  const replace = vi.fn();
  // What the shell stores for the game on screen.
  save(gameKey(store.game.id, "session"), { mode, seed: run.seed });
  const persist = (next: R) =>
    save(
      gameKey(store.game.id, `game:${store.game.slot(mode, next.seed)}`),
      next,
    );
  persist(run);
  const sync = new GameAutomation(store, mode, run, {
    call,
    replace,
    changed: () => {},
    online: () => true,
  });
  const play = (...moves: unknown[]) => {
    for (const move of moves) {
      const next = store.game.play(sync.game, move)!;
      sync.recordMove(sync.game, next, move);
      persist(next);
    }
  };
  return { sync, replace, play, persist };
}
async function settle<R extends BaseRun>(sync: GameAutomation<R>) {
  for (let turn = 0; turn < 20 && sync.needsWork(); turn++)
    await sync.retrySync();
}
const openArrows = (call?: AutomationTransport, seed = 2) =>
  open<Arrows>(arrowsStore, "sprint", arrows.newRun("sprint", seed), call);
const background = (
  owner: TestActor,
  signal = new AbortController().signal,
  store: GameStore<Arrows> = arrowsStore,
) =>
  syncInactive(store, owner.user!.id, {
    call: transport(owner),
    wait: async () => {},
    signal,
  });
const WALK = ["right", "right", "right", "right"];
const BACK = ["left", "left", "left", "left"];
const records = async (actor: TestActor, game: string) =>
  (await actor.request("GET", `records?game=${game}`)).json();
const keys = () => [
  ...(localStorage as unknown as MemoryStorage).values.keys(),
];

describe("a replay game on the shared coordinator", () => {
  it("claims a guest game, verifies it in its own batch size and ranks it", async () => {
    const { sync, play } = openArrows();
    play(...WALK, "left");
    expect(sync.state.rankedFinish).toBeNull();
    sync.setOwner(alice.user!.id);
    await settle(sync);
    expect(sync.state.syncState).toBe("saved");
    // Twelve moves of fuel: the last one ends the run.
    play("left", "left", "left", ...WALK);
    await settle(sync);
    expect(sync.game).toMatchObject({ over: true, moves: 12 });
    expect(sync.state.rankedFinish).toMatchObject({
      mode: "sprint",
      score: sync.game.score,
    });
    expect(await records(alice, "arrows")).toMatchObject({
      games: 1,
      best: sync.game.score,
    });
    expect(sync.state.records).toEqual(await records(alice, "arrows"));
    expect(
      await (await alice.request("GET", "save?mode=sprint&game=arrows")).json(),
    ).toMatchObject({
      snapshot: { version: 2, gameId: "arrows", game: sync.game },
    });
    // Nothing was written under a name an older Blast tab would read.
    for (const key of keys())
      expect(key).toMatch(/^slop:(alpha3|social:v1):arrows:/);
  });

  it("retries an acknowledgement it never saw without ranking twice", async () => {
    let lost = 0;
    const { sync, play } = openArrows(
      transport(alice, (path) => {
        if (path === "POST play/progress" && lost++ < 2)
          throw new SocialError("Timeout");
      }),
    );
    sync.setOwner(alice.user!.id);
    play(...WALK, ...BACK, ...WALK);
    await settle(sync);
    expect(lost).toBeGreaterThan(2);
    expect(await records(alice, "arrows")).toMatchObject({ games: 1 });
  });

  it("never carries one player's board into another account", async () => {
    const { sync, play } = openArrows();
    sync.setOwner(alice.user!.id);
    await settle(sync);
    play("right");
    await settle(sync);
    sync.setOwner(null);
    expect(sync.game.moves).toBe(0);
    sync.updateOptions({
      call: transport(bob),
      replace: () => {},
      changed: () => {},
      online: () => true,
    });
    sync.setOwner(bob.user!.id);
    await settle(sync);
    const saved = async (actor: TestActor) =>
      (await actor.request("GET", "save?mode=sprint&game=arrows")).json();
    expect((await saved(alice)).snapshot.game.moves).toBe(1);
    expect((await saved(bob)).snapshot.game.moves).toBe(0);
  });

  it("resumes the exact run from another device and rejects a tampered journal", async () => {
    const first = openArrows();
    first.sync.setOwner(alice.user!.id);
    first.play("right", "right");
    await settle(first.sync);
    vi.stubGlobal("localStorage", new MemoryStorage());
    const second = openArrows(undefined, 77);
    second.sync.setOwner(alice.user!.id);
    await settle(second.sync);
    expect(second.replace).toHaveBeenCalledOnce();
    expect(second.sync.game).toEqual(first.sync.game);
    second.play("right");
    const { id } = second.sync.journal!.meta;
    expect(journals(arrowsStore).load(id)).not.toBeNull();
    arrowsStore.writeKey(`journal:${id}:segment:0`, [0, 0, "up"]);
    expect(journals(arrowsStore).load(id)).toBeNull();
  });
});

describe("a snapshot-only game on the shared coordinator", () => {
  const openPad = (run = pad.newRun("free", 5)) => {
    const game = open<Pad>(padStore, "free", run);
    const tap = (taps: number) => {
      const next = pad.update(game.sync.game, { taps, done: false });
      game.sync.recordMove(game.sync.game, next, null);
      game.persist(next);
    };
    return { ...game, tap };
  };
  it("saves without a journal, records or ranking", async () => {
    const { sync, tap } = openPad();
    sync.setOwner(alice.user!.id);
    tap(3);
    await settle(sync);
    expect(sync.state).toMatchObject({ syncState: "saved", records: null });
    expect(keys().some((key) => key.includes("journal:"))).toBe(false);
    expect(
      await (await alice.request("GET", "save?mode=free&game=pad")).json(),
    ).toMatchObject({ revision: 1, snapshot: { game: { score: 3 } } });
  });
  it("offers a choice when two devices changed the same save", async () => {
    const here = openPad();
    here.sync.setOwner(alice.user!.id);
    here.tap(1);
    await settle(here.sync);
    const local = localStorage;
    vi.stubGlobal("localStorage", new MemoryStorage());
    const there = openPad(pad.newRun("free", 6));
    there.sync.setOwner(alice.user!.id);
    await settle(there.sync);
    there.tap(9);
    await settle(there.sync);
    vi.stubGlobal("localStorage", local);
    here.tap(2);
    await settle(here.sync);
    expect(here.sync.state.conflict).toMatchObject({
      local: { game: { score: 2 } },
      remote: { game: { score: 9 } },
    });
    await here.sync.adoptRemote();
    expect(here.sync.game.score).toBe(9);
    expect(padStore.recentArchives()[0]!.snapshot.game.score).toBe(2);
  });
});

describe("games that are not on screen", () => {
  it.each([
    "POST play/start",
    "POST play/progress",
    "PUT save?mode=sprint&game=arrows",
  ])("finishes work interrupted by a switch during %s", async (interrupted) => {
    let leave = () => {};
    const { sync, play } = openArrows(
      transport(alice, (path) => {
        if (path === interrupted) leave();
      }),
    );
    leave = () => sync.dispose();
    sync.setOwner(alice.user!.id);
    play(...WALK, ...BACK, ...WALK);
    for (let turn = 0; turn < 6; turn++) await sync.retrySync();
    expect(syncDelay("arrows", alice.user!.id)).toBe(0);
    await background(alice);
    expect(syncDelay("arrows", alice.user!.id)).toBeNull();
    expect(await records(alice, "arrows")).toMatchObject({ games: 1 });
    // Reopening finds its board where it was, fully saved.
    const reopened = open(
      arrowsStore,
      "sprint",
      arrowsStore.loadGame("sprint")!,
    );
    reopened.sync.setOwner(alice.user!.id);
    await settle(reopened.sync);
    expect(reopened.sync.game).toMatchObject({ over: true, moves: 12 });
    expect(reopened.sync.state.syncState).toBe("saved");
  });

  it("leaves another player's pending game alone after an account change", async () => {
    const { sync, play } = openArrows();
    sync.setOwner(alice.user!.id);
    await settle(sync);
    play(...WALK, ...BACK, ...WALK);
    sync.dispose();
    const before = JSON.stringify([
      ...(localStorage as unknown as MemoryStorage).values,
    ]);
    expect(syncDelay("arrows", bob.user!.id)).toBeNull();
    await background(bob);
    expect(
      JSON.stringify([...(localStorage as unknown as MemoryStorage).values]),
    ).toBe(before);
    expect(await records(bob, "arrows")).toMatchObject({ games: 0 });
    // Signed out before it could run, then back in.
    const stopped = new AbortController();
    stopped.abort();
    await background(alice, stopped.signal);
    expect(await records(alice, "arrows")).toMatchObject({ games: 0 });
    await background(alice);
    expect(await records(alice, "arrows")).toMatchObject({ games: 1 });
  });

  it("does not disturb a tab that still has the game open", async () => {
    const { sync, play } = openArrows();
    sync.setOwner(alice.user!.id);
    await settle(sync);
    play("right");
    const lease = syncDelay("arrows", alice.user!.id)!;
    expect(lease).toBeGreaterThan(0);
    // A page that closed without letting go holds the game no longer than that.
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + lease);
    expect(syncDelay("arrows", alice.user!.id)).toBe(0);
    now.mockRestore();
    sync.dispose();
    expect(syncDelay("arrows", alice.user!.id)).toBe(0);
  });

  it("caps retained games across all games together", () => {
    const owner = alice.user!.id;
    const queue = <R extends BaseRun>(
      store: GameStore<R>,
      finished: { mode: string; first: R; moves: unknown[] },
      count: number,
    ) => {
      const ids = Array.from({ length: count }, () => {
        const journal = journals(store).fresh(finished.mode, finished.first)!;
        journal.meta.owner = owner;
        let run = finished.first;
        for (const move of finished.moves) {
          const next = store.game.play(run, move)!;
          journal.append(run, next, move);
          run = next;
        }
        journal.persist();
        return journal.meta.id;
      });
      store.writeKey("automation:outbox", ids);
    };
    let run = newGame(42);
    const moves: unknown[] = [];
    search: while (!run.over)
      for (let index = 0; index < 3; index++)
        for (let row = 0; row < 8; row++)
          for (let col = 0; col < 8; col++) {
            const next = placePiece(run, index, row, col);
            if (!next) continue;
            moves.push({ index, row, col });
            run = next.state;
            continue search;
          }
    queue(blastStore, { mode: "classic", first: newGame(42), moves }, 20);
    const first = arrows.newRun("sprint", 2);
    queue(
      arrowsStore,
      { mode: "sprint", first, moves: [...WALK, ...BACK, ...WALK] },
      20,
    );
    openArrows();
    const retained = (store: GameStore<never>) =>
      store.readKey<string[]>("automation:outbox")!.length;
    expect(retained(blastStore as never)).toBe(20);
    expect(retained(arrowsStore as never)).toBe(MAX_JOURNAL_OUTBOX - 20);
    expect(arrowsStore.recentArchives().length).toBeGreaterThan(0);
    expect(blastStore.recentArchives()).toEqual([]);
    new GameAutomation(blastStore, "classic", blast.newRun("classic", 1), {
      call: transport(alice),
      replace: () => {},
      changed: () => {},
      online: () => true,
    });
    expect(retained(blastStore as never)).toBeLessThanOrEqual(20);
  });
});

it("keeps stored data of games it does not know", () => {
  const future = {
    [`${STORAGE_PREFIX}tetris:game:solo`]: "{}",
    [`${SOCIAL_PREFIX}tetris:journal:1`]: "{}",
    [`${SOCIAL_PREFIX}tetris:archive:1`]: "not json",
  };
  for (const [key, value] of Object.entries(future))
    localStorage.setItem(key, value);
  void openArrows().sync.retrySync();
  open(blastStore, "classic", newGame(1));
  arrowsStore.recentArchives();
  blastStore.archiveLocal(blastStore.snapshotOf("classic", newGame(2)));
  for (const [key, value] of Object.entries(future))
    expect(localStorage.getItem(key)).toBe(value);
});
