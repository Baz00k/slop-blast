import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newGame } from "../games/blast/engine";
import type { SaveSnapshot } from "../games/testing/blast";
import { eq, sql } from "drizzle-orm";
import { openDatabase } from "./db/client";
import { runs, saveMutations } from "./db/schema";
import { Store } from "./db/store";
import { readSocialConfig } from "./config.server";
import { SocialApi } from "./social.server";
import { TestActor } from "./test-helpers";

let store: Store, api: SocialApi, actor: TestActor;
let now: number;
beforeEach(async () => {
  now = Date.UTC(2026, 9, 16);
  store = new Store(openDatabase(":memory:"));
  api = new SocialApi(
    readSocialConfig({ PUBLIC_ORIGIN: "https://game.example" })!,
    store,
    () => now,
  );
  actor = new TestActor(api);
  await actor.register("Alice");
});
afterEach(() => store.close());
const snapshot = (): SaveSnapshot => ({
  version: 1,
  mode: "classic",
  game: newGame(123),
});
const put = (snapshot: unknown, revision = 0, mutationId = randomUUID()) => ({
  revision,
  mutationId,
  snapshot,
});

describe("cloud CAS and bounded idempotency", () => {
  it("starts empty, scopes snapshots to a user and ignores server clock ordering", async () => {
    expect(await (await actor.request("GET", "save")).json()).toEqual({
      revision: 0,
      snapshot: null,
      updatedAt: null,
    });
    const saved = await (
      await actor.request("PUT", "save", put(snapshot()))
    ).json();
    expect(saved).toEqual({
      revision: 1,
      snapshot: snapshot(),
      updatedAt: now,
    });
    const other = new TestActor(api);
    await other.register("Bob");
    expect(await (await other.request("GET", "save")).json()).toEqual({
      revision: 0,
      snapshot: null,
      updatedAt: null,
    });
    now -= 1000;
    expect(
      (await (await actor.request("PUT", "save", put(snapshot(), 1))).json())
        .revision,
    ).toBe(2);
    expect(
      (
        await actor.request("PUT", "save", {
          ...put(snapshot(), 2),
          userId: other.user!.id,
        })
      ).status,
    ).toBe(400);
  });
  it("makes exact retries idempotent even after newer writes, rejects ID reuse and protects conflicts", async () => {
    const mutation = put(snapshot());
    const first = await (await actor.request("PUT", "save", mutation)).json();
    expect(first.revision).toBe(1);
    const changed = snapshot();
    changed.game = newGame(456);
    const second = await (
      await actor.request("PUT", "save", put(changed, 1))
    ).json();
    expect(second.revision).toBe(2);
    const retry = await (await actor.request("PUT", "save", mutation)).json();
    expect(retry).toEqual(first);
    const reused = await actor.request("PUT", "save", {
      ...mutation,
      snapshot: changed,
    });
    expect(reused.status).toBe(409);
    expect((await reused.json()).code).toBe("MUTATION_REUSED");
    const conflict = await actor.request("PUT", "save", put(snapshot(), 0));
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).code).toBe("SAVE_CONFLICT");
    expect(await (await actor.request("GET", "save")).json()).toEqual(second);
    const reordered = {
      snapshot: {
        game: (mutation.snapshot as SaveSnapshot).game,
        mode: (mutation.snapshot as SaveSnapshot).mode,
        version: 1,
      },
      mutationId: mutation.mutationId,
      revision: 0,
    };
    expect(
      await (await actor.request("PUT", "save", reordered)).json(),
    ).toEqual(first);
  });
  it("serializes competing writes so exactly one revision succeeds", async () => {
    const outcomes = await Promise.all([
      actor.request("PUT", "save", put(snapshot())),
      actor.request("PUT", "save", put(snapshot())),
    ]);
    expect(outcomes.map((x) => x.status).sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    expect((await (await actor.request("GET", "save")).json()).revision).toBe(
      1,
    );
  });
  it("bounds retained mutation rows and expires old records", async () => {
    for (let index = 0; index < 24; index++) {
      now += 1;
      const response = await actor.request(
        "PUT",
        "save",
        put(snapshot(), index),
      );
      expect(response.status).toBe(200);
    }
    expect(store.db.$count(saveMutations).sync()).toBe(20);
    expect(
      store.db
        .select({
          n: sql<number>`sum(length(${saveMutations.resultJson}))`,
        })
        .from(saveMutations)
        .get()!.n,
    ).toBeLessThan(2000);
    store.maintenance.cleanup(now + 31 * 86_400_000);
    expect(store.db.$count(saveMutations).sync()).toBe(0);
  });
  it("stores only fixed-size receipts and replays the original proof decision after expiry and later writes", async () => {
    const run = await (
      await actor.request("POST", "runs", { mode: "classic" })
    ).json();
    const ranked: SaveSnapshot = {
      version: 1,
      mode: "classic",
      game: newGame(run.seed),
      proof: { runId: run.id, moves: [] },
    };
    const original = put(ranked);
    const first = await (await actor.request("PUT", "save", original)).json();
    expect(first.snapshot.proof).toEqual(ranked.proof);
    now += 7 * 86_400_000;
    const expiredMutation = put(ranked, 1);
    const stripped = await (
      await actor.request("PUT", "save", expiredMutation)
    ).json();
    expect(stripped.snapshot.proof).toBeUndefined();
    await actor.request("PUT", "save", put(snapshot(), 2));
    expect(await (await actor.request("PUT", "save", original)).json()).toEqual(
      first,
    );
    // A formerly missing run appearing again must not change the original reply.
    store.runs.create({
      id: run.id,
      userId: actor.user!.id,
      seed: run.seed,
      mode: "classic",
      rulesVersion: 3,
      createdAt: now,
      expiresAt: now + 86_400_000,
    });
    expect(
      await (await actor.request("PUT", "save", expiredMutation)).json(),
    ).toEqual(stripped);
    const receipts = store.db
      .select({
        result: saveMutations.resultJson,
        size: sql<number>`length(${saveMutations.resultJson})`,
      })
      .from(saveMutations)
      .all();
    expect(receipts).toHaveLength(3);
    for (const row of receipts) {
      expect(Object.keys(row.result).sort()).toEqual([
        "proofStripped",
        "revision",
        "updatedAt",
      ]);
      expect(row.size).toBeLessThan(100);
    }
  });
  it("requires authenticated ownership and a real bounded active-game schema", async () => {
    const guest = new TestActor(api);
    await guest.init();
    expect((await guest.request("GET", "save")).status).toBe(401);
    expect((await guest.request("PUT", "save", put(snapshot()))).status).toBe(
      401,
    );
    const invalid: unknown[] = [
      null,
      {},
      { ...snapshot(), settings: { token: "secret" } },
      { ...snapshot(), game: { ...newGame(1), score: -1 } },
      { ...snapshot(), game: { ...newGame(1), rulesVersion: 2 } },
      { ...snapshot(), game: { ...newGame(1), extra: "secret" } },
      { ...snapshot(), game: { ...newGame(1), over: true } },
      {
        ...snapshot(),
        proof: { runId: randomUUID(), moves: [{ index: 3, row: 0, col: 0 }] },
      },
    ];
    for (const value of invalid)
      expect((await actor.request("PUT", "save", put(value))).status).toBe(400);
    for (const mutation of [
      { ...put(snapshot()), revision: -1 },
      { ...put(snapshot()), mutationId: "not-uuid" },
      { ...put(snapshot()), revision: 0.5 },
    ])
      expect((await actor.request("PUT", "save", mutation)).status).toBe(400);
  });
  it("binds optional proofs to an owned run's seed, mode and move count", async () => {
    const run = await (
      await actor.request("POST", "runs", { mode: "classic" })
    ).json();
    const valid: SaveSnapshot = {
      version: 1,
      mode: "classic",
      game: newGame(run.seed),
      proof: { runId: run.id, moves: [] },
    };
    expect((await actor.request("PUT", "save", put(valid))).status).toBe(200);
    const other = new TestActor(api);
    await other.register("Bob");
    expect((await other.request("PUT", "save", put(valid))).status).toBe(400);
    expect(
      (
        await actor.request(
          "PUT",
          "save",
          put({ ...valid, game: newGame(run.seed ^ 1) }, 1),
        )
      ).status,
    ).toBe(400);
    expect(
      (await actor.request("PUT", "save", put({ ...valid, mode: "daily" }, 1)))
        .status,
    ).toBe(400);
  });
  it("keeps ordinary cloud games usable after a ranked proof/run expires", async () => {
    const run = await (
      await actor.request("POST", "runs", { mode: "classic" })
    ).json();
    const ranked: SaveSnapshot = {
      version: 1,
      mode: "classic",
      game: newGame(run.seed),
      proof: { runId: run.id, moves: [] },
    };
    expect((await actor.request("PUT", "save", put(ranked))).status).toBe(200);
    now += 7 * 86_400_000;
    const resumed = await (await actor.request("GET", "save")).json();
    expect(resumed.snapshot.game).toEqual(ranked.game);
    expect(resumed.snapshot.proof).toBeUndefined();
    expect(
      store.db.select().from(runs).where(eq(runs.id, run.id)).get(),
    ).toBeUndefined();
    const updated = await (
      await actor.request("PUT", "save", put(ranked, 1))
    ).json();
    expect(updated.revision).toBe(2);
    expect(updated.snapshot.game).toEqual(ranked.game);
    expect(updated.snapshot.proof).toBeUndefined();
  });
});
