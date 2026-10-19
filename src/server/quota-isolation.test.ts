import { afterEach, expect, it } from "vitest";
import { SocialApi } from "./social.server";
import { eq, like, or } from "drizzle-orm";
import { openDatabase } from "./db/client";
import { rateLimits } from "./db/schema";
import { Store } from "./db/store";
import { readSocialConfig } from "./config.server";
import { TestActor } from "./test-helpers";

const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});
function service() {
  const store = new Store(openDatabase(":memory:"));
  stores.push(store);
  return new SocialApi(
    readSocialConfig({ PUBLIC_ORIGIN: "https://game.example" })!,
    store,
  );
}
function counter(api: SocialApi, key: string) {
  return (
    api.store.db
      .select({ count: rateLimits.count })
      .from(rateLimits)
      .where(eq(rateLimits.key, key))
      .get()?.count ?? 0
  );
}

it("rejected authenticated requests cannot drain a second player's shared request budget", async () => {
  const api = service();
  const noisy = new TestActor(api);
  const other = new TestActor(api);
  await noisy.register("Noisy");
  await other.register("Other");
  const before = counter(api, "global:requests:authenticated");
  for (let i = 0; i < 1300; i++) await noisy.request("GET", "save");
  expect(counter(api, "global:requests:authenticated") - before).toBe(600);
  expect((await other.request("GET", "save")).status).toBe(200);
});

it("rejected anonymous-cookie requests cannot drain other visitors' sign-in budget", async () => {
  const api = service();
  const noisy = new TestActor(api);
  const other = new TestActor(api);
  await noisy.init();
  await other.init();
  const before = counter(api, "global:requests:anonymous");
  for (let i = 0; i < 1300; i++) await noisy.request("GET", "session");
  expect(counter(api, "global:requests:anonymous") - before).toBe(120);
  expect((await other.request("POST", "login/options")).status).toBe(200);
});

it("a rate-limited account cannot consume other players' run-start or score budgets", async () => {
  const api = service();
  const noisy = new TestActor(api);
  const other = new TestActor(api);
  await noisy.register("Noisy");
  await other.register("Other");
  const first = await noisy.request("POST", "runs", { mode: "classic" });
  const run = await first.json();
  for (let i = 0; i < 120; i++)
    await noisy.request("POST", "runs", { mode: "classic" });
  expect(counter(api, "global:runs")).toBe(10);
  const otherRun = await other.request("POST", "runs", { mode: "classic" });
  expect(otherRun.status).toBe(200);
  // Isolate endpoint quotas from the already exhausted generic request counter.
  api.store.db
    .delete(rateLimits)
    .where(
      or(like(rateLimits.key, "session:%"), like(rateLimits.key, "user:%")),
    )
    .run();
  for (let i = 0; i < 65; i++)
    await noisy.request("POST", "scores", { runId: run.id, moves: [] });
  expect(counter(api, "global:scores")).toBe(10);
  const response = await other.request("POST", "scores", {
    runId: (await otherRun.json()).id,
    moves: [],
  });
  expect(response.status).toBe(400);
  expect((await response.json()).code).toBe("REPLAY_NOT_TERMINAL");
});

it("an actor's refused passkey ceremonies do not spend shared ceremony capacity", async () => {
  const api = service();
  const noisy = new TestActor(api);
  const other = new TestActor(api);
  await noisy.register("Noisy");
  await other.register("Other");
  for (let i = 0; i < 120; i++) await noisy.request("POST", "login/options");
  expect(counter(api, "global:ceremony:authenticated")).toBe(12);
  expect((await other.request("POST", "login/options")).status).toBe(200);
});
