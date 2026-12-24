import { randomUUID } from "node:crypto";
import { eq, isNotNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newGame } from "../games/blast/engine";
import { openDatabase } from "./db/client";
import {
  challenges,
  credentials,
  rateLimits,
  sessions,
  users,
} from "./db/schema";
import { Store } from "./db/store";
import { readSocialConfig } from "./config.server";
import { SocialApi } from "./social.server";
import { TestActor, TestPasskey } from "./test-helpers";

let store: Store;
let api: SocialApi;
let actor: TestActor;
let now: number;
beforeEach(() => {
  now = Date.UTC(2026, 9, 16, 10);
  store = new Store(openDatabase(":memory:"));
  api = new SocialApi(
    readSocialConfig({ PUBLIC_ORIGIN: "https://game.example" })!,
    store,
    () => now,
  );
  actor = new TestActor(api);
});
afterEach(() => store.close());

async function error(response: Response, status: number, code?: string) {
  expect(response.status, await response.clone().text()).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  if (code) expect((await response.json()).code).toBe(code);
}

describe("real WebAuthn registration and discoverable sign-in", () => {
  it("requires preauth cookie, exact origin and session-bound CSRF, including Unicode", async () => {
    await error(
      await actor.request("POST", "register/options", { username: "Alice" }),
      403,
      "CSRF_INVALID",
    );
    await actor.init();
    expect(actor.cookie).toMatch(/^__Host-slop-preauth=/);
    expect(actor.csrfToken).toHaveLength(43);
    for (const headers of [
      { Origin: "" },
      { Origin: "https://evil.example" },
      { Origin: "https://game.example.evil.example" },
      { Origin: "https://game.example/" },
      { "x-csrf-token": "bad" },
      { "x-csrf-token": "é".repeat(43) },
      { "sec-fetch-site": "same-site" },
    ] as Record<string, string>[])
      await error(
        await actor.request(
          "POST",
          "register/options",
          { username: "Alice" },
          headers,
        ),
        403,
        "CSRF_INVALID",
      );
    const other = new TestActor(api);
    await other.init();
    await error(
      await actor.request(
        "POST",
        "login/options",
        {},
        { "x-csrf-token": other.csrfToken },
      ),
      403,
      "CSRF_INVALID",
    );
    const response = await actor.request("POST", "register/options", {
      username: "Alice",
    });
    const options = await response.json();
    expect(options.authenticatorSelection).toMatchObject({
      residentKey: "required",
      userVerification: "required",
      requireResidentKey: true,
    });
    expect(store.db.$count(users).sync()).toBe(0);
  });
  it("accepts one passkey at both addresses of a moved app, and at no other", async () => {
    const moved = new SocialApi(
      readSocialConfig({
        PUBLIC_ORIGIN: "https://new.example",
        PREVIOUS_ORIGIN: "https://old.example",
      })!,
      store,
      () => now,
    );
    const player = new TestActor(moved);
    const key = await player.register("Alice");
    // Requests reach the server from whichever address the page is at.
    const signIn = async (origin: string, page = origin) => {
      const visitor = new TestActor(moved);
      const post = async (path: string, body?: unknown) => {
        const response = await moved.handle(
          new Request(`${origin}/api/social/${path}`, {
            method: "POST",
            headers: {
              Origin: origin,
              Cookie: visitor.cookie,
              "Content-Type": "application/json",
              "x-csrf-token": visitor.csrfToken,
            },
            body: JSON.stringify(body ?? {}),
          }),
        );
        visitor.capture(response);
        return response;
      };
      const session = await post("session");
      if (!session.ok) return session;
      visitor.csrfToken = (await session.json()).csrfToken;
      const options = await (await post("login/options")).json();
      expect(options.rpId).toBe("old.example");
      return post("login/verify", {
        response: key.authentication(options, page),
      });
    };
    expect((await signIn("https://new.example")).status).toBe(200);
    expect((await signIn("https://old.example")).status).toBe(200);
    await error(await signIn("https://evil.example"), 403, "CSRF_INVALID");
    await error(
      await signIn("https://new.example", "https://evil.example"),
      400,
      "PASSKEY_INVALID",
    );
    const session = async (origin: string) =>
      (await moved.handle(new Request(`${origin}/api/social/session`))).json();
    expect(await session("https://old.example")).toMatchObject({
      movedTo: "https://new.example",
    });
    expect(await session("https://new.example")).not.toHaveProperty("movedTo");
  });
  it("registers using the actual library, rotates tokens and signs a verified login", async () => {
    const initial = await actor.init();
    expect(initial.headers.get("set-cookie")).toContain(
      "HttpOnly; SameSite=Strict",
    );
    expect(initial.headers.get("set-cookie")).toContain("; Secure");
    const oldCookie = actor.cookie;
    const oldCsrf = actor.csrfToken;
    const key = await actor.register("Alice");
    expect(actor.user?.username).toBe("Alice");
    expect(actor.cookie).not.toBe(oldCookie);
    expect(actor.csrfToken).not.toBe(oldCsrf);
    expect(store.db.$count(sessions).sync()).toBe(1);
    const stored = store.db
      .select({ tokenHash: sessions.tokenHash })
      .from(sessions)
      .get()!;
    expect(stored.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(actor.cookie).not.toContain(stored.tokenHash);
    await error(
      await actor.request(
        "POST",
        "runs",
        { mode: "classic" },
        { Cookie: oldCookie, "x-csrf-token": oldCsrf },
      ),
      403,
      "CSRF_INVALID",
    );
    const logout = await actor.request("POST", "logout");
    expect(logout.status).toBe(200);
    actor.capture(logout);
    await actor.init();
    const result = await actor.login(key);
    expect(result.status, await result.clone().text()).toBe(200);
    expect((await result.json()).user.username).toBe("Alice");
    expect(
      store.db.select({ counter: credentials.counter }).from(credentials).get()!
        .counter,
    ).toBe(1);
  });
  it("consumes failed, expired and wrong-ceremony challenges exactly once", async () => {
    await actor.init();
    const options = await (
      await actor.request("POST", "register/options", { username: "Alice" })
    ).json();
    const key = new TestPasskey();
    const wrong = key.registration(options, "https://evil.example");
    await error(
      await actor.request("POST", "register/verify", { response: wrong }),
      400,
      "PASSKEY_INVALID",
    );
    await error(
      await actor.request("POST", "register/verify", {
        response: key.registration(options, api.config.origin),
      }),
      400,
      "CHALLENGE_INVALID",
    );
    expect(store.db.$count(users).sync()).toBe(0);
    await actor.request("POST", "login/options");
    await error(
      await actor.request("POST", "register/verify", {}),
      400,
      "CHALLENGE_INVALID",
    );
    await error(
      await actor.request("POST", "login/verify", {}),
      400,
      "CHALLENGE_INVALID",
    );
    const expiring = await (
      await actor.request("POST", "register/options", { username: "Alice" })
    ).json();
    now += 5 * 60_000;
    await error(
      await actor.request("POST", "register/verify", {
        response: key.registration(expiring, api.config.origin),
      }),
      400,
      "CHALLENGE_INVALID",
    );
  });
  it("binds challenges to the initiating session and permits only one concurrent verification", async () => {
    await actor.init();
    const other = new TestActor(api);
    await other.init();
    const options = await (
      await actor.request("POST", "register/options", { username: "Alice" })
    ).json();
    const response = new TestPasskey().registration(options, api.config.origin);
    await error(
      await other.request("POST", "register/verify", { response }),
      400,
      "CHALLENGE_INVALID",
    );
    const responses = await Promise.all([
      actor.request("POST", "register/verify", { response }),
      actor.request("POST", "register/verify", { response }),
    ]);
    expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      200, 429,
    ]);
    expect(store.db.$count(users).sync()).toBe(1);
  });
  it("rejects missing UV, wrong RP binding and credential id mismatches", async () => {
    await actor.init();
    for (const mutation of ["uv", "rp", "id"]) {
      const options = await (
        await actor.request("POST", "register/options", { username: "Alice" })
      ).json();
      const key = new TestPasskey();
      if (mutation === "rp") options.rp.id = "evil.example";
      const response = key.registration(
        options,
        api.config.origin,
        mutation === "uv" ? 0x41 : 0x45,
      );
      if (mutation === "id")
        response.id = response.rawId = new TestPasskey().id.toString(
          "base64url",
        );
      await error(
        await actor.request("POST", "register/verify", { response }),
        400,
        "PASSKEY_INVALID",
      );
    }
    expect(store.db.$count(users).sync()).toBe(0);
  });
  it("has case-insensitive username uniqueness and reserved official names", async () => {
    await actor.register("Alice");
    const second = new TestActor(api);
    await second.init();
    await error(
      await second.request("POST", "register/options", { username: "aLiCe" }),
      409,
      "USERNAME_UNAVAILABLE",
    );
    for (const username of [
      "aa",
      "a".repeat(25),
      "a-b",
      "Ａlice",
      "ADMIN",
      "SlOp_Blast",
      "root",
      "support",
    ])
      await error(
        await second.request("POST", "register/options", { username }),
        400,
        "INVALID_USERNAME",
      );
  });
  it("does not switch signed-in accounts, accept wrong userHandles or forged signatures", async () => {
    const key = await actor.register("Alice");
    const second = new TestActor(api);
    const secondKey = await second.register("Bob");
    const options = await (await actor.request("POST", "login/options")).json();
    await error(
      await actor.request("POST", "login/verify", {
        response: secondKey.authentication(options, api.config.origin),
      }),
      400,
      "PASSKEY_INVALID",
    );
    expect(
      (await (await actor.request("GET", "session")).json()).user.username,
    ).toBe("Alice");
    const guest = new TestActor(api);
    await guest.init();
    for (const mutation of ["handle", "signature", "uv", "rp", "origin"]) {
      const loginOptions = await (
        await guest.request("POST", "login/options")
      ).json();
      const response = key.authentication(
        loginOptions,
        mutation === "origin" ? "https://evil.example" : api.config.origin,
        {
          ...(mutation === "handle"
            ? { userHandle: secondKey.userHandle }
            : {}),
          ...(mutation === "uv" ? { flags: 1 } : {}),
          ...(mutation === "rp" ? { rpID: "evil.example" } : {}),
        },
      );
      if (mutation === "signature")
        response.response.signature = Buffer.alloc(72).toString("base64url");
      await error(
        await guest.request("POST", "login/verify", { response }),
        400,
        "PASSKEY_INVALID",
      );
    }
  });
  it("does not create an account when logout races cryptographic registration verification", async () => {
    await actor.init();
    const options = await (
      await actor.request("POST", "register/options", { username: "Alice" })
    ).json();
    const session = api.auth.session(
      new Request(api.config.origin, { headers: { Cookie: actor.cookie } }),
    )!;
    const pending = api.auth.registrationVerify(session, {
      response: new TestPasskey().registration(options, api.config.origin),
    });
    api.auth.logout(session, {});
    await expect(pending).rejects.toMatchObject({
      status: 401,
      code: "AUTH_REQUIRED",
    });
    expect(store.db.$count(users).sync()).toBe(0);
  });
  it("atomically rejects concurrent reuse of a nonzero authenticator signature counter", async () => {
    const key = await actor.register("Alice");
    const a = new TestActor(api),
      b = new TestActor(api);
    await a.init();
    await b.init();
    const optionsA = await (await a.request("POST", "login/options")).json();
    const optionsB = await (await b.request("POST", "login/options")).json();
    const responses = await Promise.all([
      a.request("POST", "login/verify", {
        response: key.authentication(optionsA, api.config.origin, {
          counter: 1,
        }),
      }),
      b.request("POST", "login/verify", {
        response: key.authentication(optionsB, api.config.origin, {
          counter: 1,
        }),
      }),
    ]);
    expect(
      responses.map((response) => response.status).sort((a, b) => a - b),
    ).toEqual([200, 400]);
    expect(
      store.db.select({ counter: credentials.counter }).from(credentials).get()!
        .counter,
    ).toBe(1);
  });
});

describe("session and passkey lifecycle", () => {
  it("keeps missing, malformed, expired and revoked session reads cookie-free without allocating preauth", async () => {
    const empty = { enabled: true, csrfToken: "", user: null };
    for (const Cookie of [
      "",
      `${api.config.cookieName}=invalid`,
      `${api.config.preauthCookieName}=${"a".repeat(43)}`,
    ]) {
      const response = await actor.request("GET", "session", undefined, {
        Cookie,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(empty);
      expect(response.headers.getSetCookie()).toEqual([]);
    }
    expect(store.db.$count(sessions).sync()).toBe(0);
    expect(
      store.db
        .select()
        .from(rateLimits)
        .where(eq(rateLimits.key, "global:preauth"))
        .get(),
    ).toBeUndefined();

    await actor.init();
    now += 30 * 60_000;
    const expired = await actor.request("GET", "session");
    expect(await expired.json()).toEqual(empty);
    expect(expired.headers.getSetCookie()).toEqual([]);

    await actor.init();
    const preauthCookie = actor.cookie;
    const key = await actor.register("Alice");
    const registeredCookie = actor.cookie;
    // This models a polling/tab request carrying the preauth cookie after the
    // server has rotated it, arriving just after register/verify's response.
    const revokedPreauth = await actor.request("GET", "session", undefined, {
      Cookie: preauthCookie,
    });
    expect(await revokedPreauth.json()).toEqual(empty);
    expect(revokedPreauth.headers.getSetCookie()).toEqual([]);
    actor.capture(revokedPreauth);
    expect(actor.cookie).toBe(registeredCookie);
    expect((await actor.request("GET", "passkeys")).status).toBe(200);

    expect((await actor.login(key)).status).toBe(200);
    const revokedAuth = await actor.request("GET", "session", undefined, {
      Cookie: registeredCookie,
    });
    expect(await revokedAuth.json()).toEqual(empty);
    expect(revokedAuth.headers.getSetCookie()).toEqual([]);
    actor.capture(revokedAuth);
    expect((await actor.request("GET", "passkeys")).status).toBe(200);
  });
  it("bootstraps only a separate preauth cookie and reuses either valid identity without rotation", async () => {
    const bootstrap = await actor.init();
    expect(bootstrap.headers.getSetCookie()).toHaveLength(1);
    expect(bootstrap.headers.getSetCookie()[0]).toMatch(
      /^__Host-slop-preauth=/,
    );
    const initialCookie = actor.cookie;
    const initialCsrf = actor.csrfToken;
    const repeat = await actor.request(
      "POST",
      "session",
      {},
      { "x-csrf-token": "" },
    );
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({
      enabled: true,
      user: null,
      csrfToken: initialCsrf,
    });
    expect(repeat.headers.getSetCookie()).toEqual([]);
    expect(actor.cookie).toBe(initialCookie);
    const key = await actor.register("Alice");
    expect(actor.cookie).toMatch(/^__Host-slop-session=/);
    const signedCookie = actor.cookie;
    const signedCsrf = actor.csrfToken;
    const signed = await actor.request(
      "POST",
      "session",
      {},
      { "x-csrf-token": "" },
    );
    expect(signed.status).toBe(200);
    expect(await signed.json()).toEqual({
      enabled: true,
      user: actor.user,
      csrfToken: signedCsrf,
    });
    expect(signed.headers.getSetCookie()).toEqual([]);
    expect(actor.cookie).toBe(signedCookie);
    const login = await actor.login(key);
    expect(login.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^__Host-slop-session=/),
      expect.stringMatching(/^__Host-slop-preauth=;.*Max-Age=0/),
    ]);
  });
  it("cannot replace authenticated cookies with a late explicit bootstrap response", async () => {
    await actor.init();
    const oldCookie = actor.cookie;
    const key = await actor.register("Alice");
    const authCookie = actor.cookie;
    const authCsrf = actor.csrfToken;
    // Another tab submitted its old cookie after rotation. Its response may
    // arrive last, but it can only write a different cookie name.
    const late = await actor.request(
      "POST",
      "session",
      {},
      { Cookie: oldCookie, "x-csrf-token": "" },
    );
    expect(late.status).toBe(200);
    expect(late.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^__Host-slop-preauth=/),
    ]);
    actor.capture(late);
    expect(actor.cookie).toContain(authCookie);
    const read = await actor.request("GET", "session");
    expect(await read.json()).toEqual({
      enabled: true,
      user: actor.user,
      csrfToken: authCsrf,
    });
    expect((await actor.request("GET", "passkeys")).status).toBe(200);
    // Same-user verification also prefers the auth cookie and clears preauth.
    expect((await actor.login(key)).status).toBe(200);
    expect(actor.cookie).toMatch(/^__Host-slop-session=[A-Za-z0-9_-]{43}$/);
    const logout = await actor.request("POST", "logout");
    expect(logout.headers.getSetCookie()).toHaveLength(2);
    actor.capture(logout);
    expect(actor.cookie).toBe("");
  });

  it("enforces auth expiry and five-minute recent auth, refreshed by same-user login", async () => {
    const key = await actor.register("Alice");
    now += 5 * 60_000;
    await error(
      await actor.request("POST", "passkeys/options"),
      403,
      "RECENT_AUTH_REQUIRED",
    );
    await error(
      await actor.request("POST", "logout-all"),
      403,
      "RECENT_AUTH_REQUIRED",
    );
    expect((await actor.login(key)).status).toBe(200);
    expect((await actor.request("POST", "passkeys/options")).status).toBe(200);
    now += 30 * 86_400_000;
    await error(await actor.request("GET", "save"), 401, "AUTH_REQUIRED");
    const result = await actor.request("GET", "session");
    expect((await result.json()).user).toBeNull();
    expect(result.headers.get("set-cookie")).toBeNull();
    await actor.init();
    expect((await actor.login(key)).status).toBe(200);
  });
  it("lets a recent-auth passkey challenge finish after recency lapses, but never beyond its own TTL", async () => {
    await actor.register("Alice");
    now += 4 * 60_000 + 59_000;
    const options = await (
      await actor.request("POST", "passkeys/options")
    ).json();
    now += 60_000;
    const completed = await actor.request("POST", "passkeys/verify", {
      response: new TestPasskey().registration(options, api.config.origin),
    });
    expect(completed.status, await completed.clone().text()).toBe(200);
    expect(
      (await (await actor.request("GET", "passkeys")).json()).passkeys,
    ).toHaveLength(2);
    await error(
      await actor.request("POST", "passkeys/options"),
      403,
      "RECENT_AUTH_REQUIRED",
    );
  });
  it("expires passkey-add challenges independently of recent auth and consumes them once", async () => {
    await actor.register("Alice");
    now += 4 * 60_000 + 59_000;
    const options = await (
      await actor.request("POST", "passkeys/options")
    ).json();
    now += 5 * 60_000;
    const response = new TestPasskey().registration(options, api.config.origin);
    await error(
      await actor.request("POST", "passkeys/verify", { response }),
      400,
      "CHALLENGE_INVALID",
    );
    await error(
      await actor.request("POST", "passkeys/verify", { response }),
      400,
      "CHALLENGE_INVALID",
    );
    expect(
      (await (await actor.request("GET", "passkeys")).json()).passkeys,
    ).toHaveLength(1);
  });
  it("rechecks revocation during passkey-add verification without imposing another recency window", async () => {
    await actor.register("Alice");
    const options = await (
      await actor.request("POST", "passkeys/options")
    ).json();
    const session = api.auth.session(
      new Request(api.config.origin, { headers: { Cookie: actor.cookie } }),
    )!;
    const pending = api.auth.registrationVerify(
      session,
      {
        response: new TestPasskey().registration(options, api.config.origin),
      },
      true,
    );
    store.users.bumpAuthGeneration(actor.user!.id);
    await expect(pending).rejects.toMatchObject({
      status: 401,
      code: "AUTH_REQUIRED",
    });
    expect(store.db.$count(credentials).sync()).toBe(1);
  });
  it("supports up to five passkeys, rejects foreign/last-key deletes and logs out other devices", async () => {
    const firstKey = await actor.register("Alice");
    let passkeys = (await (await actor.request("GET", "passkeys")).json())
      .passkeys;
    await error(
      await actor.request("DELETE", "passkeys", { id: passkeys[0].id }),
      409,
      "LAST_PASSKEY",
    );
    for (let i = 0; i < 4; i++) {
      const options = await (
        await actor.request("POST", "passkeys/options")
      ).json();
      expect(options.excludeCredentials).toHaveLength(i + 1);
      const response = await actor.request("POST", "passkeys/verify", {
        response: new TestPasskey().registration(options, api.config.origin),
        label: `Key ${i}`,
      });
      expect(response.status, await response.clone().text()).toBe(200);
    }
    await error(
      await actor.request("POST", "passkeys/options"),
      409,
      "PASSKEY_LIMIT",
    );
    now += 60_000; // Ceremony quota is intentional; each device has finite attempts.
    const otherUser = new TestActor(api);
    await otherUser.register("Bob");
    const foreignId = (
      await (await otherUser.request("GET", "passkeys")).json()
    ).passkeys[0].id;
    await error(
      await actor.request("DELETE", "passkeys", { id: foreignId }),
      404,
    );
    const secondDevice = new TestActor(api);
    await secondDevice.init();
    expect((await secondDevice.login(firstKey)).status).toBe(200);
    passkeys = (await (await actor.request("GET", "passkeys")).json()).passkeys;
    const removal = await actor.request("DELETE", "passkeys", {
      id: passkeys[1].id,
    });
    expect(removal.status).toBe(200);
    await error(
      await secondDevice.request("GET", "save"),
      401,
      "AUTH_REQUIRED",
    );
    expect((await actor.request("GET", "save")).status).toBe(200);
  });
  it("logout-all revokes every session and pending ceremony; logout does not leave an auth cookie", async () => {
    const key = await actor.register("Alice");
    const saved = await actor.request("PUT", "save", {
      revision: 0,
      mutationId: randomUUID(),
      snapshot: { version: 1, mode: "classic", game: newGame(772) },
    });
    expect(saved.status).toBe(200);
    const second = new TestActor(api);
    await second.init();
    await second.login(key);
    const pending = await (
      await second.request("POST", "passkeys/options")
    ).json();
    const response = await actor.request("POST", "logout-all");
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    await error(await actor.request("GET", "save"), 401, "AUTH_REQUIRED");
    await error(
      await second.request("POST", "passkeys/verify", {
        response: new TestPasskey().registration(pending, api.config.origin),
      }),
      403,
      "CSRF_INVALID",
    );
    expect(store.db.$count(challenges).sync()).toBe(0);
    expect(
      store.db
        .select({ authGeneration: users.authGeneration })
        .from(users)
        .get()!.authGeneration,
    ).toBe(1);
    const returning = new TestActor(api);
    expect((await returning.login(key)).status).toBe(200);
    expect(await (await returning.request("GET", "save")).json()).toEqual(
      await saved.json(),
    );
  });
  it("bounds active sessions and rejects duplicate cookies", async () => {
    const key = await actor.register("Alice");
    for (let index = 0; index < 11; index++) {
      const device = new TestActor(api);
      await device.init();
      expect((await device.login(key)).status).toBe(200);
    }
    expect(store.db.$count(sessions, isNotNull(sessions.userId)).sync()).toBe(
      10,
    );
    await error(await actor.request("GET", "save"), 401, "AUTH_REQUIRED");
    const signed = new TestActor(api);
    await signed.init();
    await signed.login(key);
    await error(
      await signed.request("GET", "save", undefined, {
        Cookie: `${signed.cookie}; ${signed.cookie}`,
      }),
      401,
      "AUTH_REQUIRED",
    );
  });
  it("applies persisted ceremony quotas without trusting fake forwarded IPs", async () => {
    await actor.init();
    for (let i = 0; i < 12; i++)
      expect(
        (
          await actor.request(
            "POST",
            "login/options",
            {},
            { "x-forwarded-for": `192.0.2.${i}` },
          )
        ).status,
      ).toBe(200);
    await error(
      await actor.request(
        "POST",
        "login/options",
        {},
        { "x-forwarded-for": "198.51.100.77", "x-real-ip": "127.0.0.1" },
      ),
      429,
      "RATE_LIMITED",
    );
    now += 60_000;
    expect((await actor.request("POST", "login/options")).status).toBe(200);
  });
});
