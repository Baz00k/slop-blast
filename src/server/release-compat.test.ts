import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newGame, placePiece, type GameState } from "../games/blast/engine";
import { readSocialConfig } from "./config.server";
import { openDatabase } from "./db/client";
import { Store } from "./db/store";
import { SocialApi } from "./social.server";
import { TestActor } from "./test-helpers";

// Installed apps keep running v3.1.0 until they update, and older ones never
// send a rules version. The snapshot holds the answers v3.1.0's own server gave
// to these requests: never regenerate it from newer code.
beforeEach(() =>
  vi.useFakeTimers({ toFake: ["Date"], now: 1_792_152_000_000 }),
);
afterEach(() => vi.useRealTimers());

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** The first legal placement, until the game ends. */
function play(state: GameState) {
  const moves: { index: number; row: number; col: number }[] = [];
  const next = () => {
    for (let index = 0; index < 3; index++)
      for (let row = 0; row < 8; row++)
        for (let col = 0; col < 8; col++) {
          const placed = placePiece(state, index, row, col);
          if (placed) {
            moves.push({ index, row, col });
            return placed.state;
          }
        }
    throw new Error("No legal move");
  };
  while (!state.over) state = next();
  return { moves, state };
}

it("answers the current release's requests exactly as its own server did", async () => {
  const store = new Store(openDatabase(":memory:"));
  const api = new SocialApi(
    readSocialConfig({ PUBLIC_ORIGIN: "https://game.example" })!,
    store,
  );
  const actor = new TestActor(api);
  await actor.register("Alice");
  // Server-issued ids and seeds are random; name them in order of appearance.
  const names = new Map([[actor.user!.id, "<user>"]]);
  const transcript: unknown[] = [];
  async function send(method: string, path: string, body?: unknown) {
    const response = await actor.request(method, path, body);
    const text = await response.text();
    const json = JSON.parse(text);
    for (const run of [json.runId, json.id])
      if (typeof run === "string" && !names.has(run))
        names.set(run, `<run-${names.size}>`);
    const anonymous = (value: string) =>
      [...names].reduce((out, [from, to]) => out.replaceAll(from, to), value);
    if (
      path === "runs" &&
      body &&
      (body as { mode: string }).mode === "classic"
    )
      names.set(`"seed":${json.seed}`, '"seed":0');
    transcript.push({
      request: anonymous(`${method} ${path}`),
      status: response.status,
      response: JSON.parse(anonymous(text)),
    });
    return json;
  }

  for (const [n, run] of [
    { mode: "classic", seed: 42, rulesVersion: 4 },
    { mode: "classic", seed: 43 },
    { mode: "daily", seed: 20261016, rulesVersion: 4 },
  ].entries()) {
    const started = await send("POST", "play/start", {
      clientRunId: id(n),
      ...run,
    });
    const { moves, state } = play(
      newGame(run.seed, (run.rulesVersion ?? 3) as 3 | 4),
    );
    await send("POST", "play/progress", {
      runId: started.runId,
      revision: 0,
      mutationId: id(10 + n),
      moves: moves.slice(0, 128),
    });
    await send("GET", `play/checkpoint?runId=${started.runId}`);
    await send("PUT", `save?mode=${run.mode}`, {
      revision: 0,
      mutationId: id(20 + n),
      snapshot: { version: 1, mode: run.mode, game: state },
    });
  }
  await send("PUT", "save?mode=challenge", {
    revision: 0,
    mutationId: id(30),
    snapshot: { version: 1, mode: "challenge", game: newGame(711) },
  });
  for (const mode of ["classic", "daily", "challenge"])
    await send("GET", `save?mode=${mode}`);
  await send("GET", "save");
  const legacy = await send("POST", "runs", { mode: "daily" });
  await send("POST", "scores", {
    runId: legacy.id,
    moves: play(newGame(legacy.seed)).moves,
  });
  await send("GET", "records");
  for (const path of [
    "leaderboard",
    "leaderboard?mode=classic&scope=global",
    "leaderboard?mode=daily&scope=friends",
    "leaderboard?mode=challenge",
  ])
    await send("GET", path);
  store.close();
  await expect(
    transcript.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
  ).toMatchFileSnapshot("./release-compat.v3.1.0.jsonl");
});
