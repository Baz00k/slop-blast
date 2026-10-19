import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "./db/client";
import { blocks, friendships, users } from "./db/schema";
import { Store } from "./db/store";
import { readSocialConfig } from "./config.server";
import { SocialApi } from "./social.server";
import { TestActor } from "./test-helpers";

let store: Store,
  api: SocialApi,
  alice: TestActor,
  bob: TestActor,
  eve: TestActor;
beforeEach(async () => {
  store = new Store(openDatabase(":memory:"));
  api = new SocialApi(
    readSocialConfig({ PUBLIC_ORIGIN: "https://game.example" })!,
    store,
  );
  alice = new TestActor(api);
  bob = new TestActor(api);
  eve = new TestActor(api);
  await alice.register("Alice");
  await bob.register("Bob");
  await eve.register("Eve");
});
afterEach(() => store.close());
const list = async (actor: TestActor) =>
  (await (await actor.request("GET", "friends")).json()).friends;

describe("explicit, private and bounded friends", () => {
  it("requires an exact username and explicit incoming-only acceptance, never mutual autoaccept", async () => {
    expect(
      (await alice.request("POST", "friends", { username: "bOB" })).status,
    ).toBe(200);
    const outgoing = (await list(alice))[0];
    const incoming = (await list(bob))[0];
    expect(outgoing.status).toBe("outgoing");
    expect(incoming.status).toBe("incoming");
    expect(incoming.id).toBe(outgoing.id);
    expect(outgoing.user).toEqual(bob.user);
    expect(incoming.user).toEqual(alice.user);
    expect(
      (await bob.request("POST", "friends", { username: "Alice" })).status,
    ).toBe(409);
    expect(
      (await alice.request("POST", "friends/accept", { id: incoming.id }))
        .status,
    ).toBe(404);
    expect(
      (await eve.request("POST", "friends/accept", { id: incoming.id })).status,
    ).toBe(404);
    expect((await list(bob))[0].status).toBe("incoming");
    expect(
      (await bob.request("POST", "friends/accept", { id: incoming.id })).status,
    ).toBe(200);
    expect((await list(alice))[0].status).toBe("accepted");
    expect((await list(bob))[0].status).toBe("accepted");
    expect(
      (await eve.request("DELETE", "friends", { id: incoming.id })).status,
    ).toBe(404);
    expect(
      (await alice.request("DELETE", "friends", { id: incoming.id })).status,
    ).toBe(200);
    expect(await list(alice)).toEqual([]);
    expect(await list(bob)).toEqual([]);
  });
  it("blocks remove relations in either direction, hide the reason and unblock only the owner", async () => {
    await alice.request("POST", "friends", { username: "Bob" });
    const relation = (await list(bob))[0];
    await bob.request("POST", "friends/accept", { id: relation.id });
    expect(
      (await bob.request("POST", "friends/block", { username: "Alice" }))
        .status,
    ).toBe(200);
    expect(await list(alice)).toEqual([]);
    const blocked = (await list(bob))[0];
    expect(blocked.status).toBe("blocked");
    expect(blocked.user).toEqual(alice.user);
    expect(
      (await bob.request("POST", "friends/block", { username: "alice" }))
        .status,
    ).toBe(200);
    expect(await list(bob)).toHaveLength(1);
    const unknown = await alice.request("POST", "friends", {
      username: "Unknown",
    });
    const unavailable = await alice.request("POST", "friends", {
      username: "Bob",
    });
    expect(unknown.status).toBe(unavailable.status);
    expect(await unknown.json()).toEqual(await unavailable.json());
    expect(
      (await bob.request("POST", "friends", { username: "Alice" })).status,
    ).toBe(404);
    expect(
      (await alice.request("DELETE", "friends/block", { id: blocked.id }))
        .status,
    ).toBe(404);
    expect(
      (await eve.request("DELETE", "friends/block", { id: blocked.id })).status,
    ).toBe(404);
    expect(
      (await bob.request("DELETE", "friends/block", { id: blocked.id })).status,
    ).toBe(200);
    expect(
      (await alice.request("POST", "friends", { username: "Bob" })).status,
    ).toBe(200);
  });
  it("enforces self/duplicate/ownership/auth boundaries and does not expose a user list", async () => {
    const guest = new TestActor(api);
    await guest.init();
    expect((await guest.request("GET", "friends")).status).toBe(401);
    expect(
      (await alice.request("POST", "friends", { username: "Alice" })).status,
    ).toBe(400);
    expect(
      (await alice.request("POST", "friends/block", { username: "ALICE" }))
        .status,
    ).toBe(400);
    expect(
      (await alice.request("POST", "friends", { username: "Bo" })).status,
    ).toBe(400);
    expect((await alice.request("GET", "users")).status).toBe(404);
    expect(
      (
        await alice.request("POST", "friends", {
          username: "Bob",
          userId: eve.user!.id,
        })
      ).status,
    ).toBe(400);
    await alice.request("POST", "friends", { username: "Bob" });
    expect(
      (await alice.request("POST", "friends", { username: "Bob" })).status,
    ).toBe(409);
    const relation = (await list(bob))[0];
    expect(
      (await bob.request("DELETE", "friends", { id: relation.id })).status,
    ).toBe(200);
    expect(await list(alice)).toEqual([]);
  });
  it("separately caps incoming requests and blocks without letting incoming requests block outgoing", async () => {
    for (let index = 0; index < 100; index++) {
      const userId = randomUUID();
      store.db
        .insert(users)
        .values({ id: userId, username: `Fixture_${index}`, createdAt: 1 })
        .run();
      const [a, b] = [alice.user!.id, userId].sort();
      store.db
        .insert(friendships)
        .values({
          id: randomUUID(),
          userA: a!,
          userB: b!,
          requesterId: userId,
          status: "pending",
          createdAt: 1,
        })
        .run();
      store.db
        .insert(blocks)
        .values({
          id: randomUUID(),
          ownerId: bob.user!.id,
          targetId: userId,
          createdAt: 1,
        })
        .run();
    }
    expect(await list(alice)).toHaveLength(100);
    expect(await list(bob)).toHaveLength(100);
    // A full incoming queue must not prevent the target from sending requests.
    const outgoing = await alice.request("POST", "friends", {
      username: "Bob",
    });
    expect(outgoing.status).toBe(200);
    expect(await list(alice)).toHaveLength(101);
    const targetCapped = await eve.request("POST", "friends", {
      username: "Alice",
    });
    const missing = await eve.request("POST", "friends", {
      username: "Missing",
    });
    expect(targetCapped.status).toBe(404);
    expect(targetCapped.status).toBe(missing.status);
    expect(await targetCapped.json()).toEqual(await missing.json());
    const blocksCapped = await bob.request("POST", "friends/block", {
      username: "Eve",
    });
    expect(blocksCapped.status).toBe(409);
  });
  it("caps accepted + outgoing at 100, checks capacity on acceptance, and keeps limit errors private", async () => {
    for (let index = 0; index < 100; index++) {
      const id = randomUUID();
      store.db
        .insert(users)
        .values({ id, username: `Owned_${index}`, createdAt: 1 })
        .run();
      const [a, b] = [alice.user!.id, id].sort();
      store.db
        .insert(friendships)
        .values({
          id: randomUUID(),
          userA: a!,
          userB: b!,
          requesterId: alice.user!.id,
          status: index % 2 ? "accepted" : "pending",
          createdAt: 1,
        })
        .run();
    }
    const full = await alice.request("POST", "friends", { username: "Bob" });
    expect(full.status).toBe(404);
    expect((await full.json()).code).toBe("FRIEND_UNAVAILABLE");
    // Full accepted/outgoing capacity does not reveal itself to an incoming sender.
    expect(
      (await bob.request("POST", "friends", { username: "Alice" })).status,
    ).toBe(200);
    const incoming = (await list(alice)).find(
      (entry: { status: string }) => entry.status === "incoming",
    );
    const cannotAccept = await alice.request("POST", "friends/accept", {
      id: incoming.id,
    });
    expect(cannotAccept.status).toBe(404);
    expect((await cannotAccept.json()).code).toBe("FRIEND_UNAVAILABLE");
    const outgoing = (await list(alice)).find(
      (entry: { status: string }) => entry.status === "outgoing",
    );
    expect(
      (await alice.request("DELETE", "friends", { id: outgoing.id })).status,
    ).toBe(200);
    expect(
      (await alice.request("POST", "friends/accept", { id: incoming.id }))
        .status,
    ).toBe(200);
    expect(
      (await alice.request("POST", "friends", { username: "Eve" })).status,
    ).toBe(404);
    expect(
      (await list(alice)).filter(
        (entry: { status: string }) => entry.status !== "incoming",
      ),
    ).toHaveLength(100);
  });
});
