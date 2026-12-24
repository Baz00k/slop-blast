import { beforeEach, expect, it, vi } from "vitest";
import type * as Registry from "./games/registry";

// Routing with a second game registered.
vi.mock("./games/registry", async (load) => {
  const real = await load<typeof Registry>();
  const { arrowsMeta } = await import("./games/testing/arrows");
  const games = [...real.games, arrowsMeta];
  return {
    ...real,
    games,
    gameMeta: (id: unknown) => games.find((game) => game.id === id),
  };
});

const stored = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
});

/** A fresh visit, with `last` as the game played before it. */
async function visit(last?: string) {
  stored.clear();
  if (last) stored.set("slop:alpha3:lastGame", JSON.stringify(last));
  vi.resetModules();
  return {
    ...(await import("./navigation")),
    ...(await import("./games/last-game")),
  };
}
type Visit = Awaited<ReturnType<typeof visit>>;
const target = (nav: Visit, routeId: string, params = {}, search = {}) =>
  nav.gameTarget([{ routeId, params, search }] as never);

beforeEach(() => stored.clear());

it("opens the last game, and Blast when that game is unknown", async () => {
  expect((await visit()).lastGame()).toBe("blast");
  expect((await visit("arrows")).lastGame()).toBe("arrows");
  const removed = await visit("removed-game");
  expect(removed.lastGame()).toBe("blast");
  removed.rememberGame("arrows");
  expect(removed.lastGame()).toBe("arrows");
  expect(stored.get("slop:alpha3:lastGame")).toBe('"arrows"');
});

it("knows which game an address needs before the router loads", async () => {
  const nav = await visit("arrows");
  expect(nav.gameOfPath("/play/blast")).toBe("blast");
  expect(nav.gameOfPath("/play/arrows")).toBe("arrows");
  expect(nav.gameOfPath("/daily")).toBe("blast");
  expect(nav.gameOfPath("/challenge/12")).toBe("blast");
  for (const page of ["/", "/records", "/leaderboards"])
    expect(nav.gameOfPath(page)).toBe("arrows");
});

it("keeps Blast's own addresses and gives other games /play", async () => {
  const nav = await visit("arrows");
  expect(target(nav, "/_app/")).toEqual({ game: "blast", mode: "classic" });
  expect(target(nav, "/_app/daily")).toMatchObject({
    game: "blast",
    mode: "daily",
  });
  expect(target(nav, "/_app/challenge/$seed", { seed: 7 })).toMatchObject({
    game: "blast",
    mode: "challenge",
    seed: 7,
  });
  const play = (game: string, search = {}) =>
    target(nav, "/_app/play/$game", { game }, search);
  expect(play("arrows")).toEqual({ game: "arrows", mode: "sprint" });
  expect(play("arrows", { mode: "zen" })).toEqual({
    game: "arrows",
    mode: "zen",
  });
  // Unknown modes, inherited names and modes with a seed fall back.
  for (const mode of ["nope", "toString"])
    expect(play("arrows", { mode })).toMatchObject({ mode: "sprint" });
  expect(play("blast", { mode: "daily" })).toMatchObject({ mode: "classic" });
  expect(play("nope")).toBeNull();
  expect(target(nav, "/_app/records")).toBeNull();
});

it("links runs to the address that opens them", async () => {
  const { gameAddress } = await visit();
  expect(gameAddress("blast", "classic", 1, 4)).toEqual({ to: "/" });
  expect(gameAddress("blast", "daily", 1, 4)).toEqual({ to: "/daily" });
  expect(gameAddress("blast", "challenge", 9, 3)).toMatchObject({
    params: { seed: 9 },
    search: { rules: 3 },
  });
  expect(gameAddress("arrows", "sprint", 1, 1)).toEqual({
    to: "/play/$game",
    params: { game: "arrows" },
    search: {},
  });
  expect(gameAddress("arrows", "zen", 1, 1)).toMatchObject({
    search: { mode: "zen" },
  });
});

it("reads old leaderboard links as Blast's, whatever was played last", async () => {
  const nav = await visit("arrows");
  const view = (search: Record<string, unknown>) => {
    const { meta, mode, scope } = nav.leaderboardView(
      nav.validateLeaderboardSearch(search),
    );
    return [meta.id, mode, scope];
  };
  expect(view({ mode: "daily" })).toEqual(["blast", "daily", "global"]);
  expect(view({ mode: "classic", scope: "friends" })).toEqual([
    "blast",
    "classic",
    "friends",
  ]);
  expect(view({})).toEqual(["arrows", "sprint", "global"]);
  expect(view({ game: "blast" })).toEqual(["blast", "classic", "global"]);
  expect(view({ game: "arrows", mode: "zen" })).toEqual([
    "arrows",
    "sprint",
    "global",
  ]);
  expect(view({ game: "removed", mode: "x" })).toEqual([
    "arrows",
    "sprint",
    "global",
  ]);
});
