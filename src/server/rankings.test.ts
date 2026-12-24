import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  RULES_VERSION,
  newGame,
  placePiece,
  solveTray,
  type RulesVersion,
} from "../games/blast/engine";
import { MAX_REPLAY_MOVES, type ReplayMove } from "../games/blast/replay";
import { eq, type Logger } from "drizzle-orm";
import { readSocialConfig } from "./config.server";
import { openDatabase } from "./db/client";
import { friendships, rankedBests, runs } from "./db/schema";
import { Store } from "./db/store";
import { SocialApi } from "./social.server";
import { replayRankedRun } from "./replay.server";
import { TestActor } from "./test-helpers";

let store: Store, api: SocialApi, actor: TestActor;
let now: number;
let queries: { sql: string; params: unknown[] }[] | null = null;
const logger: Logger = {
  logQuery: (sql, params) => void queries?.push({ sql, params }),
};
beforeEach(async () => {
  now = Date.UTC(2026, 9, 16, 23, 59);
  store = new Store(openDatabase(":memory:", { logger }));
  api = new SocialApi(
    readSocialConfig({ PUBLIC_ORIGIN: "https://game.example" })!,
    store,
    () => now,
  );
  actor = new TestActor(api);
  await actor.register("Alice");
});
afterEach(() => store.close());
const findRun = (id: string) =>
  store.db.select().from(runs).where(eq(runs.id, id)).get();
const best = (userId: string) =>
  store.db
    .select()
    .from(rankedBests)
    .where(eq(rankedBests.userId, userId))
    .get();
function plan(sql: string, params: unknown[]) {
  return store.db.$client
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...(params as string[]))
    .map((row) => row.detail)
    .join("\n");
}
function terminal(seed: number, rulesVersion: RulesVersion = RULES_VERSION) {
  let game = newGame(seed, rulesVersion);
  const moves: ReplayMove[] = [];
  while (!game.over && moves.length < MAX_REPLAY_MOVES) {
    let placed = false;
    for (let index = 0; index < 3 && !placed; index++)
      for (let row = 0; row < 8 && !placed; row++)
        for (let col = 0; col < 8 && !placed; col++) {
          const next = placePiece(game, index, row, col);
          if (next) {
            moves.push({ index, row, col });
            game = next.state;
            placed = true;
          }
        }
    if (!placed) throw new Error("Fixture failed to find a legal move");
  }
  if (!game.over) throw new Error("Fixture did not terminate");
  return { moves, game };
}
function fixtureScore(
  userId: string,
  score: number,
  submittedAt: number,
  mode: "classic" | "daily" = "classic",
  day: string | null = null,
) {
  const id = randomUUID();
  store.db
    .insert(runs)
    .values({
      id,
      userId,
      seed: 1,
      mode,
      day,
      rulesVersion: 3,
      createdAt: 1,
      expiresAt: 9999999999999,
      proofHash: "verified-fixture",
      score,
      lines: 2,
      moves: 3,
      submittedAt,
    })
    .run();
  store.runs.recordRankedBest(id);
  return id;
}

describe("issued seeds and authoritative scores", () => {
  it("issues user-bound current-rules runs, UTC daily seeds and seven-day expiry, never challenge/imported modes", async () => {
    const classic = await (
      await actor.request("POST", "runs", { mode: "classic" })
    ).json();
    expect(classic).toMatchObject({
      mode: "classic",
      rulesVersion: RULES_VERSION,
      expiresAt: now + 7 * 86_400_000,
    });
    expect(
      Number.isInteger(classic.seed) &&
        classic.seed >= 0 &&
        classic.seed <= 0xffffffff,
    ).toBe(true);
    const daily = await (
      await actor.request("POST", "runs", { mode: "daily" })
    ).json();
    expect(daily.seed).toBe(20261016);
    expect(findRun(daily.id)).toMatchObject({
      userId: actor.user!.id,
      day: "2026-10-16",
      rulesVersion: RULES_VERSION,
    });
    expect(
      (await actor.request("POST", "runs", { mode: "challenge" })).status,
    ).toBe(400);
    expect(
      (await actor.request("POST", "runs", { mode: "classic", seed: 1 }))
        .status,
    ).toBe(400);
  });
  it("replays actual placements, requires terminal state and deduplicates immutable proofs", async () => {
    const run = await (
      await actor.request("POST", "runs", { mode: "classic" })
    ).json();
    const { moves, game } = terminal(run.seed);
    expect(
      (await actor.request("POST", "scores", { runId: run.id, moves: [] }))
        .status,
    ).toBe(400);
    expect(
      (
        await actor.request("POST", "scores", {
          runId: run.id,
          moves,
          score: 1e12,
        })
      ).status,
    ).toBe(400);
    const result = await actor.request("POST", "scores", {
      runId: run.id,
      moves,
    });
    expect(result.status, await result.clone().text()).toBe(200);
    expect(await result.json()).toEqual({ ok: true, score: game.score });
    const stored = best(actor.user!.id);
    expect(stored).toMatchObject({
      runId: run.id,
      score: game.score,
      day: "",
      lines: game.lines,
      moves: game.moves,
    });
    expect(
      await (
        await actor.request("POST", "scores", { runId: run.id, moves })
      ).json(),
    ).toEqual({ ok: true, score: game.score });
    expect(best(actor.user!.id)).toEqual(stored);
    const changed = await actor.request("POST", "scores", {
      runId: run.id,
      moves: moves.slice(0, -1),
    });
    expect(changed.status).toBe(409);
    expect((await changed.json()).code).toBe("RUN_SUBMITTED");
    expect(findRun(run.id)).toMatchObject({
      score: game.score,
      moves: game.moves,
      lines: game.lines,
    });
  });
  it("rejects foreign, expired, illegal and overlong proofs without assigning any score", async () => {
    const run = await (
      await actor.request("POST", "runs", { mode: "classic" })
    ).json();
    const other = new TestActor(api);
    await other.register("Bob");
    expect(
      (await other.request("POST", "scores", { runId: run.id, moves: [] }))
        .status,
    ).toBe(404);
    const illegal = await actor.request("POST", "scores", {
      runId: run.id,
      moves: [
        { index: 0, row: 7, col: 7 },
        { index: 0, row: 7, col: 7 },
      ],
    });
    expect(illegal.status).toBe(400);
    expect(
      (
        await actor.request("POST", "scores", {
          runId: run.id,
          moves: Array.from({ length: MAX_REPLAY_MOVES + 1 }, () => ({
            index: 0,
            row: 0,
            col: 0,
          })),
        })
      ).status,
    ).toBe(400);
    const proof = terminal(run.seed);
    expect(
      (
        await actor.request("POST", "scores", {
          runId: run.id,
          moves: [...proof.moves, { index: 0, row: 0, col: 0 }],
        })
      ).status,
    ).toBe(400);
    // None of these refusals may consume the run: it could still be submitted.
    expect(findRun(run.id)).toMatchObject({
      proofHash: null,
      submittedAt: null,
    });
    now = run.expiresAt;
    const expired = await actor.request("POST", "scores", {
      runId: run.id,
      moves: proof.moves,
    });
    expect([404, 410]).toContain(expired.status);
    expect(findRun(run.id)?.score ?? null).toBeNull();
  });
  it("indexes late Daily submissions under the issued UTC day and bounds run creation", async () => {
    const run = await (
      await actor.request("POST", "runs", { mode: "daily" })
    ).json();
    const proof = terminal(run.seed);
    now += 120_000;
    expect(
      (
        await actor.request("POST", "scores", {
          runId: run.id,
          moves: proof.moves,
        })
      ).status,
    ).toBe(200);
    const today = await (
      await actor.request("GET", "leaderboard?mode=daily&scope=global")
    ).json();
    expect(today.day).toBe("2026-10-17");
    expect(today.entries).toEqual([]);
    expect(findRun(run.id)?.day).toBe("2026-10-16");
    expect(best(actor.user!.id)).toMatchObject({
      day: "2026-10-16",
      runId: run.id,
    });
    for (let index = 0; index < 9; index++)
      expect(
        (await actor.request("POST", "runs", { mode: "classic" })).status,
      ).toBe(200);
    const limited = await actor.request("POST", "runs", { mode: "classic" });
    expect(limited.status).toBe(429);
  });
  it("revalidates the session after yielding a valid terminal replay", async () => {
    // Legacy rules 3 runs still replay under the dealer they were issued with.
    let seed = 1;
    let proof = terminal(seed, 3);
    while (proof.moves.length < 25 && seed < 100) proof = terminal(++seed, 3);
    expect(proof.moves.length).toBeGreaterThanOrEqual(25);
    const id = randomUUID();
    store.runs.create({
      id,
      userId: actor.user!.id,
      seed,
      mode: "classic",
      day: null,
      rulesVersion: 3,
      createdAt: now,
      expiresAt: now + 86_400_000,
    });
    const session = api.auth.session(
      new Request(api.config.origin, { headers: { Cookie: actor.cookie } }),
    )!;
    // The direct service call consumes one batch before yielding. Revocation
    // must still win before the verified result can be committed.
    const pending = api.rankings.submit(session, {
      runId: id,
      moves: proof.moves,
    });
    api.auth.logout(session, {});
    await expect(pending).rejects.toMatchObject({
      status: 401,
      code: "AUTH_REQUIRED",
    });
    expect(findRun(id)?.score).toBeNull();
  });
});

describe("deterministic global/friends leaderboards", () => {
  it("keeps one best score per user, resolves ties by first submission and caps top 50", async () => {
    fixtureScore(actor.user!.id, 1000, 10);
    fixtureScore(actor.user!.id, 2000, 30);
    fixtureScore(actor.user!.id, 2000, 50);
    for (let i = 0; i < 60; i++) {
      const id = randomUUID();
      store.users.create({ id, username: `Ranked_${i}`, createdAt: 1 });
      fixtureScore(id, i === 0 ? 2000 : 1500 - i, i === 0 ? 20 : 100 + i);
    }
    const guest = new TestActor(api);
    const result = await (
      await guest.request("GET", "leaderboard?mode=classic&scope=global")
    ).json();
    expect(result.day).toBeNull();
    expect(result.entries).toHaveLength(50);
    expect(result.entries[0].user.username).toBe("Ranked_0");
    expect(result.entries[1].user.username).toBe("Alice");
    expect(result.entries[1].submittedAt).toBe(30);
    expect(result.entries.map((entry: { rank: number }) => entry.rank)).toEqual(
      Array.from({ length: 50 }, (_, i) => i + 1),
    );
    expect(
      result.entries.filter(
        (entry: { user: { id: string } }) => entry.user.id === actor.user!.id,
      ),
    ).toHaveLength(1);
  });
  it("updates materialized bests deterministically including run-id ties, with score and best committed atomically", async () => {
    const first = fixtureScore(actor.user!.id, 200, 10);
    const lower = fixtureScore(actor.user!.id, 100, 5);
    expect(best(actor.user!.id)?.runId).toBe(first);
    const tied = fixtureScore(actor.user!.id, 200, 10);
    expect(best(actor.user!.id)?.runId).toBe([first, tied].sort()[0]);
    const earliest = fixtureScore(actor.user!.id, 200, 9);
    expect(best(actor.user!.id)?.runId).toBe(earliest);
    const stored = best(actor.user!.id);
    expect(() =>
      store.transaction(() => {
        store.db
          .update(runs)
          .set({ score: 999 })
          .where(eq(runs.id, lower))
          .run();
        store.runs.recordRankedBest(lower);
        throw new Error("rollback");
      }),
    ).toThrow("rollback");
    expect(findRun(lower)?.score).toBe(100);
    expect(best(actor.user!.id)).toEqual(stored);
    // Also exercise the actual submit path's rollback boundary.
    const issued = await (
      await actor.request("POST", "runs", { mode: "classic" })
    ).json();
    store.db.$client.exec(
      "CREATE TRIGGER reject_best BEFORE INSERT ON ranked_bests BEGIN SELECT RAISE(ABORT,'test rollback'); END",
    );
    const response = await actor.request("POST", "scores", {
      runId: issued.id,
      moves: terminal(issued.seed).moves,
    });
    expect(response.status).toBe(503);
    expect(findRun(issued.id)).toMatchObject({
      proofHash: null,
      submittedAt: null,
    });
    expect(best(actor.user!.id)).toEqual(stored);
  });
  it("reads 100k-run histories through indexed bests, with bounded friend candidates", () => {
    store.transaction(() => {
      store.db.$client.exec(`
        WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1000)
        INSERT INTO users(id,username,created_at) SELECT 'bench-'||i,'Bench_'||i,1 FROM n;
        WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<99)
        INSERT INTO runs(id,user_id,seed,mode,rules_version,created_at,expires_at,proof_hash,score,lines,moves,submitted_at)
        SELECT u.id||'-'||i,u.id,1,'classic',3,1,9999999999999,'verified',i,1,2,i
        FROM users u CROSS JOIN n WHERE u.id LIKE 'bench-%';
        INSERT INTO ranked_bests(user_id,mode,day,run_id,score,lines,moves,submitted_at)
        SELECT user_id,mode,'',id,score,lines,moves,submitted_at FROM runs WHERE score=99;
      `);
    });
    fixtureScore(actor.user!.id, 200, 100);
    const [a, b] = [actor.user!.id, "bench-1"].sort();
    store.db
      .insert(friendships)
      .values({
        id: randomUUID(),
        userA: a!,
        userB: b!,
        requesterId: actor.user!.id,
        status: "accepted",
        createdAt: 1,
      })
      .run();
    const session = api.auth.session(
      new Request(api.config.origin, { headers: { Cookie: actor.cookie } }),
    )!;
    queries = [];
    expect(
      api.rankings.leaderboard(undefined, new URLSearchParams()).entries,
    ).toHaveLength(50);
    expect(
      api.rankings.leaderboard(session, new URLSearchParams()).entries,
    ).toHaveLength(50);
    expect(
      api.rankings
        .leaderboard(session, new URLSearchParams({ scope: "friends" }))
        .entries.map((entry) => entry.user.username),
    ).toEqual(["Alice", "Bench_1"]);
    // Session lookups are logged too; keep only the leaderboard reads.
    const leaderboards = queries.filter(({ sql }) =>
      sql.includes("ranked_bests"),
    );
    queries = null;
    expect(leaderboards).toHaveLength(3);
    for (const { sql } of leaderboards)
      expect(sql).not.toMatch(/\bfrom "runs"|ROW_NUMBER/i);
    for (const { sql, params } of leaderboards.slice(0, 2)) {
      expect(plan(sql, params)).toContain("ranked_bests_ranking");
      expect(plan(sql, params)).not.toContain("TEMP B-TREE FOR ORDER BY");
    }
    const friends = leaderboards[2]!;
    expect(plan(friends.sql, friends.params)).toMatch(
      /SEARCH ranked_bests USING INDEX sqlite_autoindex_ranked_bests_\d+ \(user_id=\? AND game_id=\? AND mode=\? AND day=\?\)/,
    );
  });
  it("friends scope includes self/accepted friends only and excludes blocks in both directions", async () => {
    const bob = new TestActor(api);
    await bob.register("Bob");
    const eve = new TestActor(api);
    await eve.register("Eve");
    fixtureScore(actor.user!.id, 100, 10);
    fixtureScore(bob.user!.id, 200, 20);
    fixtureScore(eve.user!.id, 300, 30);
    await actor.request("POST", "friends", { username: "Bob" });
    const incoming = (await (await bob.request("GET", "friends")).json())
      .friends[0];
    const before = await (
      await actor.request("GET", "leaderboard?scope=friends")
    ).json();
    expect(
      before.entries.map(
        (x: { user: { username: string } }) => x.user.username,
      ),
    ).toEqual(["Alice"]);
    await bob.request("POST", "friends/accept", { id: incoming.id });
    const accepted = await (
      await actor.request("GET", "leaderboard?scope=friends")
    ).json();
    expect(
      accepted.entries.map(
        (x: { user: { username: string } }) => x.user.username,
      ),
    ).toEqual(["Bob", "Alice"]);
    await bob.request("POST", "friends/block", { username: "Alice" });
    const blocked = await (
      await actor.request("GET", "leaderboard?scope=global")
    ).json();
    expect(
      blocked.entries.map(
        (x: { user: { username: string } }) => x.user.username,
      ),
    ).toEqual(["Eve", "Alice"]);
    const guest = new TestActor(api);
    expect(
      (await guest.request("GET", "leaderboard?scope=friends")).status,
    ).toBe(401);
    expect(
      (await (await guest.request("GET", "leaderboard")).json()).entries,
    ).toHaveLength(3);
    for (const query of [
      "mode=challenge",
      "scope=users",
      "scope=global&scope=friends",
      "day=2026-10-15",
    ])
      expect((await actor.request("GET", `leaderboard?${query}`)).status).toBe(
        400,
      );
  });
});

describe("bounded yielding replay verifier", () => {
  it("has one process-wide active slot with no queue and releases it on failure/abort", async () => {
    let state = newGame(1);
    const moves: ReplayMove[] = [];
    while (moves.length < 90)
      for (const move of solveTray(state.board, state.tray)!) {
        moves.push(move);
        state = placePiece(state, move.index, move.row, move.col)!.state;
      }
    const controller = new AbortController();
    const active = replayRankedRun(1, RULES_VERSION, moves, controller.signal);
    await expect(
      replayRankedRun(1, RULES_VERSION, moves),
    ).rejects.toMatchObject({
      status: 429,
      code: "REPLAY_BUSY",
    });
    controller.abort();
    await expect(active).rejects.toMatchObject({
      status: 408,
      code: "REPLAY_CANCELLED",
    });
    const proof = terminal(1);
    expect((await replayRankedRun(1, RULES_VERSION, proof.moves)).score).toBe(
      proof.game.score,
    );
  });
  it("yields before rejecting a maximum-length nonterminal log", async () => {
    let state = newGame(123);
    const moves: ReplayMove[] = [];
    while (moves.length < MAX_REPLAY_MOVES) {
      const solution = solveTray(state.board, state.tray)!;
      for (const move of solution) {
        if (moves.length >= MAX_REPLAY_MOVES) break;
        moves.push(move);
        state = placePiece(state, move.index, move.row, move.col)!.state;
      }
    }
    let yielded = false;
    const scheduled = setImmediate(() => {
      yielded = true;
    });
    try {
      await expect(
        replayRankedRun(123, RULES_VERSION, moves),
      ).rejects.toMatchObject({
        code: "REPLAY_NOT_TERMINAL",
      });
      expect(yielded).toBe(true);
    } finally {
      clearImmediate(scheduled);
    }
  });
});
