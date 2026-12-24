import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Game } from "../games/game";
import { serverGames } from "../games/server";
import { arrows } from "../games/testing/arrows";
import { pad } from "../games/testing/pad";
import type { PlayCheckpoint } from "../social-types";
import { readSocialConfig } from "./config.server";
import { openDatabase } from "./db/client";
import { rankedBests, runs, userRecords } from "./db/schema";
import { Store } from "./db/store";
import { SocialApi } from "./social.server";
import { TestActor } from "./test-helpers";

let store: Store, api: SocialApi, actor: TestActor;
beforeEach(async () => {
  store = new Store(
    openDatabase(":memory:"),
    new Map([
      ...serverGames,
      ["arrows", arrows as unknown as Game],
      ["pad", pad as unknown as Game],
    ]),
  );
  api = new SocialApi(
    readSocialConfig({ PUBLIC_ORIGIN: "https://game.example" })!,
    store,
    () => Date.UTC(2026, 9, 16, 12),
  );
  actor = new TestActor(api);
  await actor.register("Alice");
});
afterEach(() => store.close());

async function ok<T>(
  method: string,
  path: string,
  body?: unknown,
  who = actor,
) {
  const response = await who.request(method, path, body);
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as T;
}
async function refused(
  method: string,
  path: string,
  body?: unknown,
): Promise<[number, string]> {
  const response = await actor.request(method, path, body);
  return [response.status, (await response.json()).code];
}
const startArrows = (body: object = {}) => ({
  game: "arrows",
  clientRunId: randomUUID(),
  mode: "sprint",
  seed: 2,
  rulesVersion: 1,
  ...body,
});
const progress = (cp: PlayCheckpoint, moves: unknown[]) => ({
  runId: cp.runId,
  revision: cp.revision,
  mutationId: randomUUID(),
  moves,
});
const FINISH = ["right", "right", "right", "right"];
async function finish(who = actor) {
  let cp = await ok<PlayCheckpoint>("POST", "play/start", startArrows(), who);
  for (const moves of [
    FINISH,
    ["left", "left", "left", "left"],
    ["right", "right", "right", "right"],
  ])
    cp = await ok("POST", "play/progress", progress(cp, moves), who);
  return cp;
}

describe("a replay game beside Blast", () => {
  it("runs start to leaderboard and records without touching Blast's", async () => {
    const start = startArrows();
    const cp = await ok<PlayCheckpoint>("POST", "play/start", start);
    expect(cp).toEqual({
      gameId: "arrows",
      runId: expect.any(String),
      clientRunId: start.clientRunId,
      mode: "sprint",
      seed: 2,
      revision: 0,
      state: arrows.newRun("sprint", 2),
      completed: false,
    });
    expect(await ok("POST", "play/start", start)).toEqual(cp);
    expect(await refused("POST", "play/start", { ...start, seed: 3 })).toEqual([
      409,
      "MUTATION_REUSED",
    ]);

    const first = progress(cp, FINISH);
    const next = await ok<PlayCheckpoint>("POST", "play/progress", first);
    expect(next.state.moves).toBe(4);
    expect(await ok("POST", "play/progress", first)).toEqual(next);
    expect(
      await refused("POST", "play/progress", progress(cp, ["left"])),
    ).toEqual([409, "PLAY_CONFLICT"]);

    const done = await finish();
    expect(done).toMatchObject({ completed: true, gameId: "arrows" });
    const { score, stats } = done.state as ReturnType<typeof arrows.newRun>;
    const board = await ok<{ entries: object[]; day: null }>(
      "GET",
      "leaderboard?game=arrows",
    );
    expect(board).toEqual({
      day: null,
      entries: [
        expect.objectContaining({ rank: 1, score, moves: 12, ...stats }),
      ],
    });
    expect(board.entries[0]).not.toHaveProperty("lines");
    await finish();
    expect(await ok("GET", "records?game=arrows")).toEqual({
      best: score,
      games: 2,
      hits: stats.hits! * 2,
      streak: stats.streak,
    });

    expect(await ok("GET", "leaderboard")).toEqual({ day: null, entries: [] });
    expect(await ok("GET", "records")).toEqual({
      best: 0,
      games: 0,
      lines: 0,
      combo: 0,
    });
    for (const table of [runs, rankedBests, userRecords])
      expect(store.db.select().from(table).all()[0]).toMatchObject({
        gameId: "arrows",
        lines: null,
      });
  });

  it("limits batches, moves, modes and rules to what the game declares", async () => {
    const cp = await ok<PlayCheckpoint>("POST", "play/start", startArrows());
    for (const moves of [[], [...FINISH, "left"], ["up"], [{ index: 0 }]])
      expect(
        await refused("POST", "play/progress", progress(cp, moves)),
      ).toEqual([400, "REPLAY_INVALID"]);
    expect(
      await refused("POST", "play/progress", progress(cp, ["left"])),
    ).toEqual([400, "REPLAY_INVALID"]);
    for (const body of [
      { mode: "zen" },
      { mode: "classic" },
      { rulesVersion: 4 },
      { rulesVersion: undefined },
    ])
      expect(await refused("POST", "play/start", startArrows(body))).toEqual([
        400,
        "RUN_INVALID",
      ]);
  });

  it("never lets a request move a run to another game", async () => {
    const cp = await ok<PlayCheckpoint>("POST", "play/start", startArrows());
    const body = { ...progress(cp, ["right"]), game: "blast" };
    expect(await refused("POST", "play/progress", body)).toEqual([
      400,
      "GAME_MISMATCH",
    ]);
    expect(
      await refused("GET", `play/checkpoint?runId=${cp.runId}&game=blast`),
    ).toEqual([400, "GAME_MISMATCH"]);
    expect(
      await ok("GET", `play/checkpoint?runId=${cp.runId}&game=arrows`),
    ).toEqual(cp);
    // The pre-checkpoint endpoint only ever scored Blast.
    expect(
      await refused("POST", "scores", { runId: cp.runId, moves: [] }),
    ).toEqual([400, "RUN_INVALID"]);
    for (const [method, path, payload] of [
      ["POST", "play/start", startArrows({ game: "chess" })],
      ["GET", "leaderboard?game=chess", undefined],
      ["GET", "records?game=chess", undefined],
      ["GET", "save?game=chess&mode=classic", undefined],
    ] as const)
      expect(await refused(method, path, payload)).toEqual([
        400,
        "UNKNOWN_GAME",
      ]);
  });

  it("shares the account's cap on unfinished runs", async () => {
    const blast = await ok<PlayCheckpoint>("POST", "play/start", {
      clientRunId: randomUUID(),
      mode: "classic",
      seed: 1,
    });
    const userId = actor.user!.id;
    for (let index = 0; index < 99; index++)
      store.runs.create({
        id: randomUUID(),
        userId,
        gameId: "arrows",
        seed: 1,
        mode: "sprint",
        rulesVersion: 1,
        createdAt: api.now() + 1,
        expiresAt: api.now() + 1000,
      });
    await ok("POST", "play/start", startArrows());
    expect(store.runs.outstandingCount(userId, api.now())).toBe(100);
    expect(
      await refused("GET", `play/checkpoint?runId=${blast.runId}`),
    ).toEqual([404, "RUN_NOT_FOUND"]);
  });
});

describe("a snapshot-only game", () => {
  const snapshot = (taps: number) => ({
    version: 2,
    gameId: "pad",
    mode: "free",
    game: pad.update(pad.newRun("free", 5), { taps, done: false }),
  });
  const put = (body: object, path = "save?game=pad&mode=free") =>
    refused("PUT", path, { revision: 0, mutationId: randomUUID(), ...body });

  it("saves and loads beside Blast's active game, but is never ranked", async () => {
    const saved = await ok("PUT", "save?game=pad&mode=free", {
      revision: 0,
      mutationId: randomUUID(),
      snapshot: snapshot(3),
    });
    expect(saved).toMatchObject({ revision: 1, snapshot: snapshot(3) });
    expect(await ok("GET", "save?game=pad&mode=free")).toEqual(saved);
    // Mode-less reads come from clients that only know Blast.
    expect(await ok("GET", "save")).toMatchObject({ snapshot: null });
    expect(
      await refused(
        "POST",
        "play/start",
        startArrows({ game: "pad", mode: "free" }),
      ),
    ).toEqual([400, "RUN_INVALID"]);
    expect(await refused("GET", "leaderboard?game=pad")).toEqual([
      400,
      "INVALID_QUERY",
    ]);
  });

  it("refuses forged scores, other games' snapshots and version 1", async () => {
    const valid = snapshot(3);
    for (const bad of [
      { ...valid, game: { ...valid.game, score: 99 } },
      { ...valid, version: 1 },
      { ...valid, gameId: "arrows" },
      { ...valid, mode: "classic" },
    ])
      expect(await put({ snapshot: bad })).toEqual([400, "SAVE_INVALID"]);
    expect(await put({ snapshot: valid }, "save?game=pad")).toEqual([
      400,
      "INVALID_QUERY",
    ]);
    expect((await put({ snapshot: valid }, "save?mode=classic"))[0]).toBe(400);
  });
});
