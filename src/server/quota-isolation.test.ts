import { afterEach, expect, it } from "vitest";
import { SocialApi } from "./social.server";
import { SocialDatabase } from "./db.server";
import { readSocialConfig } from "./config.server";
import { TestActor } from "./test-helpers";

const databases: SocialDatabase[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
function service() {
  const db = new SocialDatabase(":memory:");
  databases.push(db);
  return new SocialApi(
    readSocialConfig({ SLOP_PUBLIC_ORIGIN: "https://game.example" })!,
    db,
  );
}
function counter(api: SocialApi, key: string) {
  return (
    api.db.get<{ count: number }>(
      "SELECT count FROM rate_limits WHERE key=?",
      key,
    )?.count ?? 0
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
  expect(counter(api, "global:requests:authenticated") - before).toBe(120);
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
  api.db.run(
    "DELETE FROM rate_limits WHERE key LIKE 'session:%' OR key LIKE 'user:%'",
  );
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
