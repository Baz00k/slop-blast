import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RULES_VERSION,
  newGame,
  placePiece,
  solveTray,
  type GameState,
  type RulesVersion,
} from "../game/engine";
import { MAX_PROGRESS_MOVES } from "../game/progress";
import type { PlayCheckpoint, ReplayMove, SaveSnapshot } from "../social-types";
import { readSocialConfig } from "./config.server";
import { SocialDatabase } from "./db.server";
import { CHECKPOINT_IDLE_MS, PLAY_RECEIPTS } from "./play.server";
import { replayRankedRun, REPLAY_BUDGET_MS } from "./replay.server";
import { SocialApi } from "./social.server";
import { TestActor } from "./test-helpers";

let db: SocialDatabase, api: SocialApi, actor: TestActor;
let now: number;
beforeEach(async () => {
  now = Date.UTC(2026, 9, 16, 23, 59);
  db = new SocialDatabase(":memory:");
  api = new SocialApi(
    readSocialConfig({ PUBLIC_ORIGIN: "https://game.example" })!,
    db,
    () => now,
  );
  actor = new TestActor(api);
  await actor.register("Alice");
});
afterEach(() => db.close());
function session(who = actor) {
  return api.auth.session(
    new Request(api.config.origin, { headers: { Cookie: who.cookie } }),
  )!;
}
async function start(
  seed = 123,
  mode = "classic",
  clientRunId: string = randomUUID(),
) {
  const response = await actor.request("POST", "play/start", {
    clientRunId,
    mode,
    seed,
    rulesVersion: RULES_VERSION,
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as PlayCheckpoint;
}
function solved(state: GameState, count: number) {
  const moves: ReplayMove[] = [];
  while (moves.length < count) {
    const solution = solveTray(state.board, state.tray);
    if (!solution) throw new Error("Fixture cannot solve tray");
    for (const move of solution) {
      if (moves.length === count) break;
      moves.push(move);
      state = placePiece(state, move.index, move.row, move.col)!.state;
    }
  }
  return { moves, state };
}
function terminal(seed: number, rulesVersion: RulesVersion = RULES_VERSION) {
  let state = newGame(seed, rulesVersion);
  const moves: ReplayMove[] = [];
  while (!state.over) {
    let placed = false;
    for (let index = 0; index < 3 && !placed; index++)
      for (let row = 0; row < 8 && !placed; row++)
        for (let col = 0; col < 8 && !placed; col++) {
          const next = placePiece(state, index, row, col);
          if (next) {
            moves.push({ index, row, col });
            state = next.state;
            placed = true;
          }
        }
    if (!placed || moves.length > 1000)
      throw new Error("Fixture did not terminate");
  }
  return { moves, state };
}
function mutation(cp: PlayCheckpoint, moves: ReplayMove[]) {
  return {
    runId: cp.runId,
    revision: cp.revision,
    mutationId: randomUUID(),
    moves,
  };
}

it("starting another game evicts old verification state instead of imposing an unfinished-game cap", async () => {
  const first = await start(123);
  const userId = actor.user!.id;
  db.run("UPDATE runs SET created_at=? WHERE id=?", now - 1, first.runId);
  db.run(
    "UPDATE run_checkpoints SET updated_at=? WHERE run_id=?",
    now - 1,
    first.runId,
  );
  for (let index = 0; index < 99; index++)
    db.run(
      `INSERT INTO runs(id,user_id,seed,mode,rules_version,created_at,expires_at)
      VALUES(?,?,1,'classic',3,?,?)`,
      randomUUID(),
      userId,
      now,
      now + CHECKPOINT_IDLE_MS,
    );
  const saved = {
    revision: 0,
    mutationId: randomUUID(),
    snapshot: {
      version: 1,
      mode: "classic",
      game: first.state,
      checkpoint: { runId: first.runId, revision: 0, moves: 0 },
    },
  };
  expect((await actor.request("PUT", "save?mode=classic", saved)).status).toBe(
    200,
  );
  const next = await start(456);
  expect(next.state.seed).toBe(456);
  expect(
    db.get("SELECT run_id FROM run_checkpoints WHERE run_id=?", first.runId),
  ).toBeUndefined();
  expect(
    db.get<{ expires_at: number }>(
      "SELECT expires_at FROM runs WHERE id=?",
      first.runId,
    )!.expires_at,
  ).toBe(now);
  const cloud = await actor.request("GET", "save?mode=classic");
  expect((await cloud.json()).snapshot.game).toEqual(first.state);
});
async function progress(cp: PlayCheckpoint, moves: ReplayMove[]) {
  const response = await actor.request(
    "POST",
    "play/progress",
    mutation(cp, moves),
  );
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as PlayCheckpoint;
}
function snapshot(cp: PlayCheckpoint): SaveSnapshot {
  return {
    version: 1,
    mode: cp.mode,
    game: cp.state,
    checkpoint: {
      runId: cp.runId,
      revision: cp.revision,
      moves: cp.state.moves,
    },
  };
}

describe("automatic verified normal play", () => {
  it("starts from the engine seed only, scopes idempotency to the owner and returns authoritative checkpoints", async () => {
    const cp = await start();
    expect(cp).toEqual({
      runId: expect.any(String),
      clientRunId: expect.any(String),
      seed: 123,
      mode: "classic",
      revision: 0,
      state: newGame(123),
      completed: false,
    });
    expect(await start(cp.seed, cp.mode, cp.clientRunId)).toEqual(cp);
    expect(
      await (
        await actor.request("GET", `play/checkpoint?runId=${cp.runId}`)
      ).json(),
    ).toEqual(cp);
    expect(
      (
        await actor.request("POST", "play/start", {
          clientRunId: cp.clientRunId,
          mode: "classic",
          seed: 456,
        })
      ).status,
    ).toBe(409);
    const other = new TestActor(api);
    await other.register("Bob");
    expect(
      (await other.request("GET", `play/checkpoint?runId=${cp.runId}`)).status,
    ).toBe(404);
    expect(
      (
        await other.request(
          "POST",
          "play/progress",
          mutation(cp, solved(cp.state, 1).moves),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await other.request("POST", "play/start", {
          clientRunId: cp.clientRunId,
          mode: cp.mode,
          seed: cp.seed,
        })
      ).status,
    ).toBe(200);
    for (const body of [
      { clientRunId: randomUUID(), mode: "challenge", seed: 1 },
      { clientRunId: randomUUID(), mode: "classic", seed: -1 },
      { clientRunId: randomUUID(), mode: "classic", seed: 0x100000000 },
      { clientRunId: randomUUID(), mode: "classic", seed: 1.5 },
      {
        clientRunId: randomUUID(),
        mode: "classic",
        seed: 1,
        state: newGame(1),
      },
    ])
      expect((await actor.request("POST", "play/start", body)).status).toBe(
        400,
      );
    expect(
      (
        await actor.request(
          "GET",
          `play/checkpoint?runId=${cp.runId}&runId=${cp.runId}`,
        )
      ).status,
    ).toBe(400);
    expect((await actor.request("GET", "records?userId=somebody")).status).toBe(
      400,
    );
    const guest = new TestActor(api);
    expect((await guest.request("GET", "records")).status).toBe(401);
  });
  it("keeps clients without a rules version on rules 3 and ranks both rule sets together", async () => {
    const legacyId = randomUUID();
    const legacy = await actor.request("POST", "play/start", {
      clientRunId: legacyId,
      mode: "classic",
      seed: 77,
    });
    expect(legacy.status).toBe(200);
    let old = (await legacy.json()) as PlayCheckpoint;
    expect(old.state).toEqual(newGame(77, 3));
    expect(
      db.get("SELECT rules_version FROM runs WHERE id=?", old.runId),
    ).toEqual({ rules_version: 3 });
    const legacyProof = terminal(77, 3);
    for (
      let offset = 0;
      offset < legacyProof.moves.length;
      offset += MAX_PROGRESS_MOVES
    )
      old = await progress(
        old,
        legacyProof.moves.slice(offset, offset + MAX_PROGRESS_MOVES),
      );
    expect(old).toMatchObject({ completed: true, state: legacyProof.state });

    let current = await start(78);
    expect(current.state).toEqual(newGame(78, 4));
    const proof = terminal(78);
    for (
      let offset = 0;
      offset < proof.moves.length;
      offset += MAX_PROGRESS_MOVES
    )
      current = await progress(
        current,
        proof.moves.slice(offset, offset + MAX_PROGRESS_MOVES),
      );
    expect(current.completed).toBe(true);
    expect(await (await actor.request("GET", "records")).json()).toMatchObject({
      games: 2,
      best: Math.max(legacyProof.state.score, proof.state.score),
    });

    expect(
      (
        await actor.request("POST", "play/start", {
          clientRunId: legacyId,
          mode: "classic",
          seed: 77,
          rulesVersion: 4,
        })
      ).status,
    ).toBe(409);
    for (const rulesVersion of [2, 5, "4", null, 3.5])
      expect(
        (
          await actor.request("POST", "play/start", {
            clientRunId: randomUUID(),
            mode: "classic",
            seed: 1,
            rulesVersion,
          })
        ).status,
      ).toBe(400);
  });
  it("accepts week-old valid UTC Daily seeds, never invalid/future seeds, and keeps the issued day after midnight", async () => {
    for (const seed of [20261018, 20261008, 20260230, 123])
      expect(
        (
          await actor.request("POST", "play/start", {
            clientRunId: randomUUID(),
            mode: "daily",
            seed,
          })
        ).status,
      ).toBe(400);
    const notReadyId = randomUUID();
    const notReady = await actor.request("POST", "play/start", {
      clientRunId: notReadyId,
      mode: "daily",
      seed: 20261017,
    });
    expect(notReady.status).toBe(503);
    expect((await notReady.json()).code).toBe("RUN_NOT_READY");
    expect(notReady.headers.get("Retry-After")).toBe("60");
    expect(
      db.get("SELECT id FROM runs WHERE client_run_id=?", notReadyId),
    ).toBeUndefined();
    await start(20261009, "daily");
    const cp = await start(20261016, "daily");
    now += 120_000;
    let ack = cp;
    const proof = terminal(cp.seed);
    for (
      let offset = 0;
      offset < proof.moves.length;
      offset += MAX_PROGRESS_MOVES
    )
      ack = await progress(
        ack,
        proof.moves.slice(offset, offset + MAX_PROGRESS_MOVES),
      );
    expect(ack.completed).toBe(true);
    expect(db.get("SELECT day FROM runs WHERE id=?", cp.runId)?.day).toBe(
      "2026-10-16",
    );
    expect(
      db.get("SELECT day FROM ranked_bests WHERE run_id=?", cp.runId)?.day,
    ).toBe("2026-10-16");
    expect(
      (await (await actor.request("GET", "leaderboard?mode=daily")).json())
        .entries,
    ).toEqual([]);
    expect((await start(cp.seed, cp.mode, cp.clientRunId)).revision).toBe(
      ack.revision,
    );
  });
  it("verifies more than 2,000 cumulative legal moves in bounded batches without storing history", async () => {
    let cp = await start();
    const planned = solved(cp.state, 2700);
    for (let offset = 0; offset < planned.moves.length; offset += 90)
      cp = await progress(cp, planned.moves.slice(offset, offset + 90));
    expect(cp.state).toEqual(planned.state);
    expect(cp.state.moves).toBe(2700);
    expect(cp.completed).toBe(false);
    expect(cp.revision).toBe(30);
    expect(db.get("SELECT count(*) AS n FROM play_mutations")?.n).toBe(
      PLAY_RECEIPTS,
    );
    expect(
      db.get("SELECT sum(length(result_json)) AS n FROM play_mutations")!
        .n as number,
    ).toBeLessThan(100_000);
    expect(
      db.get("SELECT submitted_at FROM runs WHERE id=?", cp.runId)
        ?.submitted_at,
    ).toBeNull();
    expect(await (await actor.request("GET", "records")).json()).toEqual({
      best: 0,
      games: 0,
      lines: 0,
      combo: 0,
    });
    const firstMove = planned.moves[0]!;
    expect(
      (
        await actor.request(
          "POST",
          "play/progress",
          mutation(
            cp,
            Array.from({ length: 129 }, () => firstMove),
          ),
        )
      ).status,
    ).toBe(400);
  });
  it("retains exact bounded retry receipts across newer writes and rejects reused identifiers/out-of-order mutations", async () => {
    const initial = await start();
    const firstBatch = solved(initial.state, 3);
    const request = mutation(initial, firstBatch.moves);
    const first = (await (
      await actor.request("POST", "play/progress", request)
    ).json()) as PlayCheckpoint;
    const second = await progress(first, solved(first.state, 3).moves);
    expect(
      await (await actor.request("POST", "play/progress", request)).json(),
    ).toEqual(first);
    expect(
      (
        await actor.request("POST", "play/progress", {
          ...request,
          moves: request.moves.slice(0, 1),
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await actor.request(
          "POST",
          "play/progress",
          mutation(initial, firstBatch.moves),
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await actor.request("POST", "play/progress", {
          ...mutation(second, firstBatch.moves),
          revision: second.revision + 1,
        })
      ).status,
    ).toBe(409);
    expect(
      await (
        await actor.request("GET", `play/checkpoint?runId=${initial.runId}`)
      ).json(),
    ).toEqual(second);
    const invalid = [
      [],
      [{ index: 3, row: 0, col: 0 }],
      [{ index: 0, row: -1, col: 0 }],
      [{ index: 0, row: 0, col: 0, score: 9 }],
      [null],
    ];
    for (const moves of invalid)
      expect(
        (
          await actor.request("POST", "play/progress", {
            ...mutation(second, []),
            moves,
          })
        ).status,
      ).toBe(400);
    const legal = solved(second.state, 1).moves[0]!;
    expect(
      (
        await actor.request(
          "POST",
          "play/progress",
          mutation(second, [legal, legal]),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await actor.request("POST", "play/progress", {
          ...mutation(second, [legal]),
          revision: Number.MAX_SAFE_INTEGER,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await actor.request("POST", "play/progress", {
          ...mutation(second, [legal]),
          state: second.state,
        })
      ).status,
    ).toBe(400);
  });
  it("automatically completes/ranks once, updates materialized records, and preserves legacy verified scores", async () => {
    const cp = await start();
    const proof = terminal(cp.seed);
    let acknowledged = cp;
    let finalRequest = mutation(cp, []);
    let finalResponse: PlayCheckpoint = cp;
    for (
      let offset = 0;
      offset < proof.moves.length;
      offset += MAX_PROGRESS_MOVES
    ) {
      finalRequest = mutation(
        acknowledged,
        proof.moves.slice(offset, offset + MAX_PROGRESS_MOVES),
      );
      const response = await actor.request(
        "POST",
        "play/progress",
        finalRequest,
      );
      expect(response.status, await response.clone().text()).toBe(200);
      acknowledged = finalResponse = await response.json();
    }
    expect(finalResponse).toMatchObject({
      completed: true,
      state: proof.state,
    });
    expect(
      db.get(
        "SELECT score,lines,moves,best_combo FROM runs WHERE id=?",
        cp.runId,
      ),
    ).toEqual({
      score: proof.state.score,
      lines: proof.state.lines,
      moves: proof.state.moves,
      best_combo: proof.state.bestCombo,
    });
    const records = {
      best: proof.state.score,
      games: 1,
      lines: proof.state.lines,
      combo: proof.state.bestCombo,
    };
    expect(await (await actor.request("GET", "records")).json()).toEqual(
      records,
    );
    expect(
      await (await actor.request("POST", "play/progress", finalRequest)).json(),
    ).toEqual(finalResponse);
    expect(await (await actor.request("GET", "records")).json()).toEqual(
      records,
    );
    expect(db.get("SELECT count(*) AS n FROM ranked_bests")?.n).toBe(1);
    expect(
      (
        await actor.request(
          "POST",
          "play/progress",
          mutation(finalResponse, [{ index: 0, row: 0, col: 0 }]),
        )
      ).status,
    ).toBe(409);
    // The legacy endpoint may not fork a checkpoint run's authority.
    expect(
      (
        await actor.request("POST", "scores", {
          runId: cp.runId,
          moves: proof.moves,
        })
      ).status,
    ).toBe(400);
    const legacy = await (
      await actor.request("POST", "runs", { mode: "classic" })
    ).json();
    const old = terminal(legacy.seed);
    expect(
      (
        await actor.request("POST", "scores", {
          runId: legacy.id,
          moves: old.moves,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await actor.request("POST", "scores", {
          runId: legacy.id,
          moves: old.moves,
        })
      ).status,
    ).toBe(200);
    expect(await (await actor.request("GET", "records")).json()).toEqual({
      best: Math.max(proof.state.score, old.state.score),
      games: 2,
      lines: proof.state.lines + old.state.lines,
      combo: Math.max(proof.state.bestCombo, old.state.bestCombo),
    });
    // Records reads must not scan growing run history.
    const get = db.get.bind(db);
    db.get = (sql, ...params) => {
      expect(sql).not.toMatch(/\bFROM runs\b/i);
      return get(sql, ...params) as never;
    };
    api.play.records(session());
    db.get = get;
  });
  it("atomically rolls back checkpoint, score, records and receipt if ranking fails", async () => {
    let cp = await start();
    const proof = terminal(cp.seed);
    while (proof.moves.length > MAX_PROGRESS_MOVES) {
      cp = await progress(cp, proof.moves.splice(0, MAX_PROGRESS_MOVES));
    }
    db.sqlite.exec(
      "CREATE TRIGGER reject_play_best BEFORE INSERT ON ranked_bests BEGIN SELECT RAISE(ABORT,'rollback'); END",
    );
    const response = await actor.request(
      "POST",
      "play/progress",
      mutation(cp, proof.moves),
    );
    expect(response.status).toBe(503);
    expect(
      await (
        await actor.request("GET", `play/checkpoint?runId=${cp.runId}`)
      ).json(),
    ).toEqual(cp);
    expect(
      db.get("SELECT submitted_at,score FROM runs WHERE id=?", cp.runId),
    ).toEqual({ submitted_at: null, score: null });
    expect(db.get("SELECT count(*) AS n FROM play_mutations")?.n).toBe(
      cp.revision,
    );
    expect(db.get("SELECT count(*) AS n FROM user_records")?.n).toBe(0);
  });
  it("renews a 90-day idle lease on progress, not a seven-day total run age, and preserves expired cloud boards", async () => {
    let cp = await start();
    const saved = snapshot(cp);
    expect(
      (
        await actor.request("PUT", "save", {
          revision: 0,
          mutationId: randomUUID(),
          snapshot: saved,
        })
      ).status,
    ).toBe(200);
    // Keep the test's authenticated session alive independently of run lifetime.
    db.run(
      "UPDATE sessions SET expires_at=? WHERE user_id=?",
      now + 400 * 86_400_000,
      actor.user!.id,
    );
    now += 80 * 86_400_000;
    cp = await progress(cp, solved(cp.state, 1).moves);
    expect(
      db.get("SELECT expires_at FROM runs WHERE id=?", cp.runId)?.expires_at,
    ).toBe(now + CHECKPOINT_IDLE_MS);
    now += 80 * 86_400_000;
    cp = await progress(cp, solved(cp.state, 1).moves);
    expect(cp.state.moves).toBe(2);
    expect((await start(cp.seed, cp.mode, cp.clientRunId)).revision).toBe(2);
    now += CHECKPOINT_IDLE_MS;
    const cloud = await (
      await actor.request("GET", "save?mode=classic")
    ).json();
    expect(cloud.snapshot.game).toEqual(saved.game);
    expect(cloud.snapshot.checkpoint).toBeUndefined();
    expect(
      (await actor.request("GET", `play/checkpoint?runId=${cp.runId}`)).status,
    ).toBe(404);
    expect(db.get("SELECT count(*) AS n FROM play_mutations")?.n).toBe(0);
  });
});

describe("post-await authority and verifier bounds", () => {
  it("rechecks revocation after yielding even a single legal move", async () => {
    const cp = await start();
    const auth = session();
    const pending = api.play.progress(
      auth,
      mutation(cp, solved(cp.state, 1).moves),
    );
    api.auth.logout(auth, {});
    await expect(pending).rejects.toMatchObject({
      status: 401,
      code: "AUTH_REQUIRED",
    });
    expect(
      db.get("SELECT revision FROM run_checkpoints WHERE run_id=?", cp.runId)
        ?.revision,
    ).toBe(0);
  });
  it("rechecks revision and lease inside the transaction after await", async () => {
    const cp = await start();
    const moves = solved(cp.state, 1).moves;
    const pending = api.play.progress(session(), mutation(cp, moves));
    db.run("UPDATE run_checkpoints SET revision=1 WHERE run_id=?", cp.runId);
    await expect(pending).rejects.toMatchObject({
      status: 409,
      code: "PLAY_CONFLICT",
    });
    db.run("UPDATE run_checkpoints SET revision=0 WHERE run_id=?", cp.runId);
    const expired = api.play.progress(session(), mutation(cp, moves));
    db.run(
      "UPDATE run_checkpoints SET expires_at=? WHERE run_id=?",
      now,
      cp.runId,
    );
    await expect(expired).rejects.toMatchObject({
      status: 410,
      code: "RUN_EXPIRED",
    });
    expect(db.get("SELECT count(*) AS n FROM play_mutations")?.n).toBe(0);
  });
  it("rejects the legacy full-proof endpoint before a checkpoint run is complete", async () => {
    const cp = await start();
    const response = await actor.request("POST", "scores", {
      runId: cp.runId,
      moves: terminal(cp.seed).moves,
    });
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("RUN_INVALID");
    expect(
      db.get("SELECT submitted_at,score FROM runs WHERE id=?", cp.runId),
    ).toEqual({ submitted_at: null, score: null });
    expect(
      (
        await (
          await actor.request("GET", `play/checkpoint?runId=${cp.runId}`)
        ).json()
      ).completed,
    ).toBe(false);
  });
  it("enforces the verification deadline and releases the gate after budget failure", async () => {
    const cp = await start();
    const moves = solved(cp.state, 1).moves;
    const clock = vi
      .spyOn(performance, "now")
      .mockReturnValueOnce(0)
      .mockReturnValue(REPLAY_BUDGET_MS + 1);
    try {
      await expect(
        api.play.progress(session(), mutation(cp, moves)),
      ).rejects.toMatchObject({ status: 422, code: "REPLAY_BUDGET" });
    } finally {
      clock.mockRestore();
    }
    expect(
      db.get("SELECT revision FROM run_checkpoints WHERE run_id=?", cp.runId)
        ?.revision,
    ).toBe(0);
    expect((await progress(cp, moves)).revision).toBe(1);
  });
  it("shares a single active verification gate with legacy submissions and releases it after abort", async () => {
    const cp = await start();
    const moves = solved(cp.state, MAX_PROGRESS_MOVES).moves;
    const controller = new AbortController();
    const pending = api.play.progress(
      session(),
      mutation(cp, moves),
      controller.signal,
    );
    await expect(
      api.play.progress(session(), mutation(cp, moves)),
    ).rejects.toMatchObject({ status: 429, code: "REPLAY_BUSY" });
    await expect(
      replayRankedRun(1, RULES_VERSION, terminal(1).moves),
    ).rejects.toMatchObject({
      status: 429,
      code: "REPLAY_BUSY",
    });
    expect(
      db.get(
        "SELECT count FROM rate_limits WHERE key=?",
        `play:progress:${actor.user!.id}`,
      )?.count,
    ).toBe(1);
    expect(
      db.get("SELECT count FROM rate_limits WHERE key='global:play:progress'")
        ?.count,
    ).toBe(1);
    controller.abort();
    await expect(pending).rejects.toMatchObject({
      status: 408,
      code: "REPLAY_CANCELLED",
    });
    expect((await progress(cp, moves)).state.moves).toBe(MAX_PROGRESS_MOVES);
  });
  it("rejects progress bodies over 64KiB before verifier work and preserves exact origin/CSRF", async () => {
    const cp = await start();
    const payload = mutation(cp, solved(cp.state, 1).moves);
    expect(
      (
        await actor.request("POST", "play/progress", payload, {
          Origin: "https://evil.example",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await actor.request("POST", "play/progress", payload, {
          "x-csrf-token": "bad",
        })
      ).status,
    ).toBe(403);
    const response = await api.handle(
      new Request(`${api.config.origin}/api/social/play/progress`, {
        method: "POST",
        headers: {
          Cookie: actor.cookie,
          Origin: api.config.origin,
          "x-csrf-token": actor.csrfToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...payload, padding: "x".repeat(64 * 1024) }),
      }),
    );
    expect(response.status).toBe(413);
    expect(
      db.get("SELECT revision FROM run_checkpoints WHERE run_id=?", cp.runId)
        ?.revision,
    ).toBe(0);
  });
});

describe("mode slots and verified cloud references", () => {
  it("maintains independent mode revisions, the legacy active mirror, and exact cross-mode receipts", async () => {
    const classic = snapshot(await start());
    const daily = snapshot(await start(20261016, "daily"));
    const challenge: SaveSnapshot = {
      version: 1,
      mode: "challenge",
      game: newGame(456),
    };
    const requests = new Map<
      string,
      { revision: number; mutationId: string; snapshot: SaveSnapshot }
    >();
    for (const candidate of [classic, daily, challenge]) {
      expect(
        await (
          await actor.request("GET", `save?mode=${candidate.mode}`)
        ).json(),
      ).toEqual({ revision: 0, snapshot: null, updatedAt: null });
      const request = {
        revision: 0,
        mutationId: randomUUID(),
        snapshot: candidate,
      };
      requests.set(candidate.mode, request);
      const response = await actor.request(
        "PUT",
        `save?mode=${candidate.mode}`,
        request,
      );
      expect(response.status, await response.clone().text()).toBe(200);
      expect((await response.json()).revision).toBe(1);
    }
    for (const candidate of [classic, daily, challenge])
      expect(
        (
          await (
            await actor.request("GET", `save?mode=${candidate.mode}`)
          ).json()
        ).snapshot,
      ).toEqual(candidate);
    expect(
      (await (await actor.request("GET", "save")).json()).snapshot,
    ).toEqual(challenge);
    // A replay does not move the active pointer back or overwrite a later slot.
    expect(
      (
        await (
          await actor.request(
            "PUT",
            "save?mode=classic",
            requests.get("classic"),
          )
        ).json()
      ).snapshot,
    ).toEqual(classic);
    expect(
      (await (await actor.request("GET", "save")).json()).snapshot,
    ).toEqual(challenge);
    // Old cached clients cannot overwrite an unseen slot via a coincidental
    // revision number from the last-active game.
    const legacyCrossMode = await actor.request("PUT", "save", {
      revision: 1,
      mutationId: randomUUID(),
      snapshot: classic,
    });
    expect(legacyCrossMode.status).toBe(409);
    expect((await legacyCrossMode.json()).code).toBe("SAVE_CONFLICT");
    for (const path of [
      "save?mode=classic&mode=daily",
      "save?mode=other",
      "save?unexpected=yes",
    ])
      expect((await actor.request("GET", path)).status).toBe(400);
    expect(
      (
        await actor.request("PUT", "save?mode=daily", {
          revision: 1,
          mutationId: randomUUID(),
          snapshot: classic,
        })
      ).status,
    ).toBe(400);
  });
  it("requires authoritative state/mode/seed/owner and current revision, but accepts ordinary unverified boards", async () => {
    const initial = await start();
    const old = snapshot(initial);
    const oldWrite = { revision: 0, mutationId: randomUUID(), snapshot: old };
    expect(
      (await actor.request("PUT", "save?mode=classic", oldWrite)).status,
    ).toBe(200);
    const advanced = await progress(initial, solved(initial.state, 3).moves);
    // GET retains the saved historical checkpoint until the client reconciles
    // and drains new progress; it never claims an unsaved tail is verified.
    const historical = await (
      await actor.request("GET", "save?mode=classic")
    ).json();
    expect(historical.snapshot).toEqual(old);
    expect(
      await (
        await actor.request("GET", `play/checkpoint?runId=${initial.runId}`)
      ).json(),
    ).toEqual(advanced);
    const stale = await actor.request("PUT", "save?mode=classic", {
      revision: 1,
      mutationId: randomUUID(),
      snapshot: old,
    });
    expect(stale.status).toBe(409);
    expect((await stale.json()).code).toBe("CHECKPOINT_STALE");
    // Exact retry still returns the original accepted response after progress.
    expect(
      (await (await actor.request("PUT", "save?mode=classic", oldWrite)).json())
        .snapshot,
    ).toEqual(old);
    const valid = snapshot(advanced);
    const forged: SaveSnapshot = {
      ...valid,
      game: { ...valid.game, score: valid.game.score + 1000 },
    };
    const wrongSeed: SaveSnapshot = {
      ...valid,
      game: { ...valid.game, seed: valid.game.seed ^ 1 },
    };
    const wrongMoves: SaveSnapshot = {
      ...valid,
      checkpoint: { ...valid.checkpoint!, moves: valid.game.moves + 1 },
    };
    const futureRevision: SaveSnapshot = {
      ...valid,
      checkpoint: {
        ...valid.checkpoint!,
        revision: valid.checkpoint!.revision + 1,
      },
    };
    for (const candidate of [forged, wrongSeed, wrongMoves]) {
      const response = await actor.request("PUT", "save?mode=classic", {
        revision: 1,
        mutationId: randomUUID(),
        snapshot: candidate,
      });
      expect(response.status).toBe(400);
      expect((await response.json()).code).toBe("SAVE_INVALID");
    }
    expect(
      (
        await actor.request("PUT", "save?mode=classic", {
          revision: 1,
          mutationId: randomUUID(),
          snapshot: futureRevision,
        })
      ).status,
    ).toBe(409);
    const wrongMode = await actor.request("PUT", "save?mode=daily", {
      revision: 0,
      mutationId: randomUUID(),
      snapshot: { ...valid, mode: "daily" },
    });
    expect(wrongMode.status).toBe(400);
    const other = new TestActor(api);
    await other.register("Bob");
    expect(
      (
        await other.request("PUT", "save?mode=classic", {
          revision: 0,
          mutationId: randomUUID(),
          snapshot: valid,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await actor.request("PUT", "save?mode=classic", {
          revision: 1,
          mutationId: randomUUID(),
          snapshot: valid,
        })
      ).status,
    ).toBe(200);
    const unverified: SaveSnapshot = {
      version: 1,
      mode: "classic",
      game: forged.game,
    };
    expect(
      (
        await actor.request("PUT", "save?mode=classic", {
          revision: 2,
          mutationId: randomUUID(),
          snapshot: unverified,
        })
      ).status,
    ).toBe(200);
    expect(await (await actor.request("GET", "records")).json()).toEqual({
      best: 0,
      games: 0,
      lines: 0,
      combo: 0,
    });
  });
  it("never deletes completed scores/records or saved boards when idle checkpoint receipts expire", async () => {
    let cp = await start();
    const proof = terminal(cp.seed);
    for (
      let offset = 0;
      offset < proof.moves.length;
      offset += MAX_PROGRESS_MOVES
    )
      cp = await progress(
        cp,
        proof.moves.slice(offset, offset + MAX_PROGRESS_MOVES),
      );
    expect(
      (
        await actor.request("PUT", "save?mode=classic", {
          revision: 0,
          mutationId: randomUUID(),
          snapshot: snapshot(cp),
        })
      ).status,
    ).toBe(200);
    const records = await (await actor.request("GET", "records")).json();
    db.run(
      "UPDATE sessions SET expires_at=? WHERE user_id=?",
      now + 200 * 86_400_000,
      actor.user!.id,
    );
    now += CHECKPOINT_IDLE_MS;
    const cloud = await (
      await actor.request("GET", "save?mode=classic")
    ).json();
    expect(cloud.snapshot.game).toEqual(cp.state);
    expect(cloud.snapshot.checkpoint).toBeUndefined();
    expect(
      db.get("SELECT run_id FROM run_checkpoints WHERE run_id=?", cp.runId),
    ).toBeUndefined();
    expect(db.get("SELECT count(*) AS n FROM play_mutations")?.n).toBe(0);
    expect(db.get("SELECT score FROM runs WHERE id=?", cp.runId)?.score).toBe(
      proof.state.score,
    );
    expect(await (await actor.request("GET", "records")).json()).toEqual(
      records,
    );
    expect(
      db.get("SELECT run_id FROM ranked_bests WHERE run_id=?", cp.runId)
        ?.run_id,
    ).toBe(cp.runId);
    const expired = await actor.request("POST", "play/start", {
      clientRunId: cp.clientRunId,
      mode: cp.mode,
      seed: cp.seed,
      rulesVersion: cp.state.rulesVersion,
    });
    expect(expired.status).toBe(410);
    expect((await expired.json()).code).toBe("RUN_EXPIRED");
  });
});

describe("automatic play quota isolation", () => {
  it("limits starts to sixty per hour without rejected requests consuming shared starts", async () => {
    for (let index = 0; index < 60; index++) await start(index);
    const refused = await actor.request("POST", "play/start", {
      clientRunId: randomUUID(),
      mode: "classic",
      seed: 999,
    });
    expect(refused.status).toBe(429);
    expect(
      db.get("SELECT count FROM rate_limits WHERE key='global:play:start'")
        ?.count,
    ).toBe(60);
    const other = new TestActor(api);
    await other.register("Bob");
    expect(
      (
        await other.request("POST", "play/start", {
          clientRunId: randomUUID(),
          mode: "classic",
          seed: 123,
        })
      ).status,
    ).toBe(200);
    expect(
      db.get("SELECT count FROM rate_limits WHERE key='global:play:start'")
        ?.count,
    ).toBe(61);
  });
  it("isolates 120/minute player progress from other accounts and anonymous request capacity", async () => {
    let cp = await start();
    const guestBefore = db.get(
      "SELECT count FROM rate_limits WHERE key='global:requests:anonymous'",
    )?.count;
    for (let index = 0; index < 120; index++)
      cp = await progress(cp, solved(cp.state, 1).moves);
    expect(
      (
        await actor.request(
          "POST",
          "play/progress",
          mutation(cp, solved(cp.state, 1).moves),
        )
      ).status,
    ).toBe(429);
    expect(
      db.get("SELECT count FROM rate_limits WHERE key='global:play:progress'")
        ?.count,
    ).toBe(120);
    expect(
      db.get(
        "SELECT count FROM rate_limits WHERE key='global:requests:anonymous'",
      )?.count,
    ).toBe(guestBefore);
    const other = new TestActor(api);
    await other.register("Bob");
    const otherStart = (await (
      await other.request("POST", "play/start", {
        clientRunId: randomUUID(),
        mode: "classic",
        seed: 123,
      })
    ).json()) as PlayCheckpoint;
    expect(
      (
        await other.request(
          "POST",
          "play/progress",
          mutation(otherStart, solved(otherStart.state, 1).moves),
        )
      ).status,
    ).toBe(200);
    expect(
      db.get("SELECT count FROM rate_limits WHERE key='global:play:progress'")
        ?.count,
    ).toBe(121);
  });
});
