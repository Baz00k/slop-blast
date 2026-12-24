import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readSocialConfig } from "./config.server";
import { openDatabase } from "./db/client";
import { rateLimits, runs, sessions, users } from "./db/schema";
import { Store } from "./db/store";
import { SocialApi } from "./social.server";
import { TestActor } from "./test-helpers";

const temporary: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of temporary.splice(0))
    rmSync(directory, { force: true, recursive: true });
  vi.unstubAllEnvs();
});
function temp() {
  const directory = mkdtempSync(join(tmpdir(), "slop-social-"));
  temporary.push(directory);
  return directory;
}
function open(path = ":memory:") {
  const store = new Store(openDatabase(path));
  stores.push(store);
  return store;
}
function api() {
  return new SocialApi(
    readSocialConfig({ PUBLIC_ORIGIN: "https://game.example" })!,
    open(),
  );
}
function pragma(store: Store, name: string) {
  return store.db.$client.prepare(`PRAGMA ${name}`).get();
}

describe("fail-closed runtime configuration and migration", () => {
  it("requires exact configured origins, a safe RP ID and localhost-only HTTP", () => {
    expect(readSocialConfig({})).toBeNull();
    expect(
      readSocialConfig({
        PUBLIC_ORIGIN: "http://localhost:4173",
        RP_ID: "",
        NODE_ENV: "production",
      }),
    ).toMatchObject({
      secure: false,
      cookieName: "slop-session-local",
      rpID: "localhost",
    });
    expect(
      readSocialConfig({ PUBLIC_ORIGIN: "https://game.example" })!.dbPath,
    ).toMatch(/data\/slop.sqlite$/);
    for (const origin of [
      "https://game.example/",
      "https://game.example/path",
      "https://game.example?x=1",
      "https://user@game.example",
      "http://game.example",
      "https://game.example#x",
      " https://game.example",
      "http://127.0.0.1:4173",
      "http://[::1]:4173",
    ])
      expect(() => readSocialConfig({ PUBLIC_ORIGIN: origin })).toThrow();
    expect(() =>
      readSocialConfig({
        PUBLIC_ORIGIN: "https://game.example",
        RP_ID: "example",
      }),
    ).toThrow();
    expect(() =>
      readSocialConfig({
        PUBLIC_ORIGIN: "https://game.example",
        DB_PATH: "",
      }),
    ).toThrow();
  });
  it("uses the configured origin and database path", () => {
    expect(readSocialConfig({ PUBLIC_ORIGIN: "" })).toBeNull();
    const dbPath = join(temp(), "existing.sqlite");
    expect(
      readSocialConfig({
        PUBLIC_ORIGIN: "https://game.example",
        DB_PATH: dbPath,
      }),
    ).toMatchObject({
      origin: "https://game.example",
      rpID: "game.example",
      dbPath,
      secure: true,
    });
  });
  it("keeps passkeys on the old hostname after a move", () => {
    const moved = {
      PUBLIC_ORIGIN: "https://new.example",
      PREVIOUS_ORIGIN: "https://old.example",
    };
    expect(readSocialConfig(moved)).toMatchObject({
      origin: "https://new.example",
      previousOrigin: "https://old.example",
      rpID: "old.example",
    });
    expect(readSocialConfig({ ...moved, RP_ID: "new.example" })!.rpID).toBe(
      "new.example",
    );
    for (const change of [
      { RP_ID: "example" },
      { PREVIOUS_ORIGIN: "https://new.example" },
      { PREVIOUS_ORIGIN: "https://old.example/" },
      { PREVIOUS_ORIGIN: "http://old.example" },
    ])
      expect(() => readSocialConfig({ ...moved, ...change })).toThrow();
  });
  it("persists migrations with FULL durability, WAL, foreign keys and private permissions", () => {
    const path = join(temp(), "nested", "social.sqlite");
    const first = new Store(openDatabase(path));
    expect(pragma(first, "synchronous")).toEqual({ synchronous: 2 });
    expect(pragma(first, "journal_mode")).toEqual({ journal_mode: "wal" });
    expect(pragma(first, "foreign_keys")).toEqual({ foreign_keys: 1 });
    expect(pragma(first, "busy_timeout")).toEqual({ timeout: 5000 });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    first.users.create({ id: "u", username: "Persistent", createdAt: 1 });
    first.close();
    expect(open(path).users.byUsername("persistent")).toEqual({
      id: "u",
      username: "Persistent",
    });
  });
  it("refuses databases with migrations this server does not know", () => {
    const path = join(temp(), "future.sqlite");
    new Store(openDatabase(path)).close();
    const future = new DatabaseSync(path);
    future.exec(
      "INSERT INTO __drizzle_migrations(hash,created_at,name) VALUES('future',32503680000000,'29991231000000_future')",
    );
    future.close();
    expect(() => openDatabase(path)).toThrow(/newer/);
  });
  it("does not create a database on import/disabled calls and exposes an explicit initialization hook", async () => {
    vi.resetModules();
    const path = join(temp(), "must-not-exist.sqlite");
    vi.stubEnv("PUBLIC_ORIGIN", "");
    vi.stubEnv("DB_PATH", path);
    const social = await import("./social.server");
    social.initializeSocial();
    const response = await social.handleSocialRequest(
      new Request("https://game.example/api/social/session"),
    );
    expect(await response.json()).toEqual({
      enabled: false,
      csrfToken: "",
      user: null,
    });
    expect(() => readFileSync(path)).toThrow();
    expect(
      (
        await social.handleSocialRequest(
          new Request("https://game.example/api/social/login/options", {
            method: "POST",
          }),
        )
      ).status,
    ).toBe(503);
    vi.resetModules();
    vi.stubEnv("PUBLIC_ORIGIN", "https://game.example/bad");
    const invalid = await import("./social.server");
    expect(() => invalid.initializeSocial()).toThrow();
    expect(
      (
        await invalid.handleSocialRequest(
          new Request("https://game.example/api/social/session"),
        )
      ).status,
    ).toBe(503);
    expect(() => readFileSync(path)).toThrow();
  });
  it("bounds cleanup and quota storage while keeping live sessions intact", () => {
    const store = api().store;
    for (let i = 0; i < 150; i++)
      store.sessions.create({
        tokenHash: `expired${i}`,
        csrfToken: "token",
        createdAt: 0,
        expiresAt: 1,
      });
    store.sessions.create({
      tokenHash: "live",
      csrfToken: "token",
      createdAt: 0,
      expiresAt: 10000,
    });
    store.maintenance.cleanup(10);
    expect(store.db.$count(sessions).sync()).toBe(51);
    store.maintenance.cleanup(10);
    expect(store.db.$count(sessions).sync()).toBe(1);
    store.quotas.consume("key", 2, 10, 0);
    store.quotas.consume("key", 2, 10, 0);
    expect(() => store.quotas.consume("key", 2, 10, 0)).toThrow(/Too many/);
    store.quotas.consume("key", 2, 10, 10);
    expect(
      store.db
        .select({ count: rateLimits.count })
        .from(rateLimits)
        .where(eq(rateLimits.key, "key"))
        .get()!.count,
    ).toBe(1);
  });
});

describe("HTTP boundaries", () => {
  it("limits tokenless bootstrap to exact-origin JSON with no business fields", async () => {
    const service = api();
    const request = (headers: Record<string, string> = {}, body = "{}") =>
      service.handle(
        new Request(`${service.config.origin}/api/social/session`, {
          method: "POST",
          headers: {
            Origin: service.config.origin,
            "Content-Type": "application/json",
            ...headers,
          },
          body,
        }),
      );
    for (const Origin of [
      "",
      "null",
      "https://evil.example",
      "https://game.example/",
      "https://game.example.evil",
    ]) {
      const result = await request({
        Origin,
        "x-forwarded-host": "game.example",
        "x-forwarded-proto": "https",
      });
      expect(result.status).toBe(403);
      expect(result.headers.getSetCookie()).toEqual([]);
    }
    const missing = await service.handle(
      new Request(`${service.config.origin}/api/social/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
    );
    expect(missing.status).toBe(403);
    for (const site of ["cross-site", "same-site"]) {
      const result = await request({ "Sec-Fetch-Site": site });
      expect(result.status).toBe(403);
      expect(result.headers.getSetCookie()).toEqual([]);
    }
    for (const [headers, body, status] of [
      [{ "Content-Type": "text/plain" }, "{}", 415],
      [{ "Content-Encoding": "gzip" }, "{}", 415],
      [{ "Content-Length": "1025" }, "{}", 413],
      [{}, " ".repeat(1024) + "{}", 413],
      [{}, "{", 400],
      [{}, "[]", 400],
      [{}, "null", 400],
      [{}, '{"username":"Alice"}', 400],
      [{}, '{"user":{"id":"pretend"}}', 400],
    ] as [Record<string, string>, string, number][]) {
      const result = await request(headers, body);
      expect(result.status, body.slice(0, 80)).toBe(status);
      expect(result.headers.getSetCookie()).toEqual([]);
    }
    expect(service.store.db.$count(sessions).sync()).toBe(0);
    expect(service.store.db.$count(users).sync()).toBe(0);
    const valid = await request({ "Sec-Fetch-Site": "same-origin" });
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({
      enabled: true,
      user: null,
      csrfToken: expect.any(String),
    });
    expect(valid.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^__Host-slop-preauth=/),
    ]);
    const noToken = new TestActor(service);
    expect(
      (await noToken.request("POST", "register/options", { username: "Alice" }))
        .status,
    ).toBe(403);
    expect(
      (await noToken.request("POST", "runs", { mode: "classic" })).status,
    ).toBe(403);
  });
  it("rechecks a bootstrap's valid identity after streaming without replacing a revoked session", async () => {
    const service = api();
    const actor = new TestActor(service);
    await actor.register("Alice");
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const pending = service.handle(
      new Request(`${service.config.origin}/api/social/session`, {
        method: "POST",
        headers: {
          Origin: service.config.origin,
          Cookie: actor.cookie,
          "Content-Type": "application/json",
        },
        body: new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
          },
        }),
        duplex: "half",
      } as RequestInit & { duplex: "half" }),
    );
    expect((await actor.request("POST", "logout")).status).toBe(200);
    controller.enqueue(Buffer.from("{}"));
    controller.close();
    const response = await pending;
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(service.store.db.$count(sessions).sync()).toBe(0);
  });

  it("has explicit method allowlists, JSON/no-store errors, and rejects extra fields", async () => {
    const service = api();
    const actor = new TestActor(service);
    await actor.init();
    const method = await actor.request("PUT", "login/options");
    expect(method.status).toBe(405);
    expect(method.headers.get("allow")).toBe("POST");
    expect(method.headers.get("cache-control")).toBe("no-store");
    expect((await actor.request("GET", "no-such-route")).status).toBe(404);
    expect(
      (
        await actor.request(
          "POST",
          "login/options",
          {},
          { "Content-Type": "text/plain" },
        )
      ).status,
    ).toBe(415);
    expect(
      (
        await actor.request(
          "POST",
          "login/options",
          {},
          { "Content-Encoding": "gzip" },
        )
      ).status,
    ).toBe(415);
    expect(
      (await actor.request("POST", "login/options", { admin: true })).status,
    ).toBe(400);
    expect(
      (
        await actor.request(
          "POST",
          "login/options",
          {},
          { "Content-Length": "1000000" },
        )
      ).status,
    ).toBe(413);
    const crossSite = await service.handle(
      new Request(`${service.config.origin}/api/social/session`, {
        headers: { "sec-fetch-site": "cross-site" },
      }),
    );
    expect(crossSite.status).toBe(403);
    expect(crossSite.headers.get("set-cookie")).toBeNull();
  });
  it("refuses every private read and write to a visitor who is not signed in", async () => {
    const guest = new TestActor(api());
    await guest.init();
    const id = randomUUID();
    for (const [method, path, body] of [
      ["GET", "save"],
      ["GET", "records"],
      ["GET", `play/checkpoint?runId=${id}`],
      ["GET", "passkeys"],
      ["GET", "friends"],
      ["GET", "leaderboard?scope=friends"],
      ["PUT", "save", {}],
      ["POST", "play/start", {}],
      ["POST", "play/progress", {}],
      ["POST", "runs", { mode: "classic" }],
      ["POST", "scores", { runId: id, moves: [] }],
      ["POST", "friends", { username: "Alice" }],
      ["POST", "friends/accept", { id }],
      ["DELETE", "friends", { id }],
      ["POST", "friends/block", { username: "Alice" }],
      ["DELETE", "friends/block", { id }],
    ] as [string, string, unknown?][])
      expect(
        (await guest.request(method, path, body)).status,
        `${method} ${path}`,
      ).toBe(401);
    expect((await guest.request("GET", "leaderboard")).status).toBe(200);
  });
  it("enforces actual streamed size without Content-Length", async () => {
    const service = api();
    const actor = new TestActor(service);
    await actor.init();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.alloc(20_000, 32));
        controller.enqueue(Buffer.alloc(20_000, 32));
      },
      cancel() {
        cancelled = true;
      },
    });
    const response = await service.handle(
      new Request(`${service.config.origin}/api/social/login/options`, {
        method: "POST",
        headers: {
          Origin: service.config.origin,
          Cookie: actor.cookie,
          "x-csrf-token": actor.csrfToken,
          "Content-Type": "application/json",
        },
        body: stream,
        duplex: "half",
      } as RequestInit & { duplex: "half" }),
    );
    expect(response.status).toBe(413);
    expect((await response.json()).code).toBe("BODY_TOO_LARGE");
    expect(cancelled).toBe(true);
  });
  it("rechecks authentication after awaiting a slow body (logout race)", async () => {
    const service = api();
    const actor = new TestActor(service);
    await actor.register("Alice");
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    const pending = service.handle(
      new Request(`${service.config.origin}/api/social/runs`, {
        method: "POST",
        headers: {
          Origin: service.config.origin,
          Cookie: actor.cookie,
          "x-csrf-token": actor.csrfToken,
          "Content-Type": "application/json",
        },
        body: stream,
        duplex: "half",
      } as RequestInit & { duplex: "half" }),
    );
    expect((await actor.request("POST", "logout")).status).toBe(200);
    controller.enqueue(Buffer.from('{"mode":"classic"}'));
    controller.close();
    const response = await pending;
    expect(response.status).toBe(401);
    expect(service.store.db.$count(runs).sync()).toBe(0);
  });
  it("rejects invalid UTF-8, malformed JSON and duplicate CSRF cookies", async () => {
    const service = api();
    const actor = new TestActor(service);
    await actor.init();
    for (const body of [Buffer.from("{"), Buffer.from([0xff, 0xfe])]) {
      const response = await service.handle(
        new Request(`${service.config.origin}/api/social/login/options`, {
          method: "POST",
          headers: {
            Origin: service.config.origin,
            Cookie: actor.cookie,
            "x-csrf-token": actor.csrfToken,
            "Content-Type": "application/json",
          },
          body,
        }),
      );
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });
});

describe("anonymous isolation and authenticated capacity", () => {
  it("caps explicit preauth allocations without preventing cookie-free reads or existing-user reauthentication", async () => {
    const service = api();
    const signed = new TestActor(service);
    const key = await signed.register("Alice");
    const guest = new TestActor(service);
    // Alice spent one preauth allocation before authenticating.
    for (let i = 0; i < 239; i++)
      expect((await guest.request("POST", "session", {})).status).toBe(200);
    const refused = await guest.request("POST", "session", {});
    expect(refused.status).toBe(429);
    expect(refused.headers.getSetCookie()).toEqual([]);
    const read = await guest.request("GET", "session");
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      enabled: true,
      csrfToken: "",
      user: null,
    });
    expect(read.headers.getSetCookie()).toEqual([]);
    expect((await signed.login(key)).status).toBe(200);
    expect((await signed.request("GET", "save")).status).toBe(200);
  });
  it("bounds cookieless bootstrap streams within the anonymous reserve and releases their slots", async () => {
    const service = api();
    const signed = new TestActor(service);
    await signed.register("Alice");
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const pending = Array.from({ length: 17 }, () =>
      service.handle(
        new Request(`${service.config.origin}/api/social/session`, {
          method: "POST",
          headers: {
            Origin: service.config.origin,
            "Content-Type": "application/json",
          },
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controllers.push(controller);
            },
          }),
          duplex: "half",
        } as RequestInit & { duplex: "half" }),
      ),
    );
    try {
      expect((await pending[16]!).status).toBe(429);
      expect((await signed.request("GET", "save")).status).toBe(200);
    } finally {
      for (const controller of controllers) {
        controller.enqueue(Buffer.from("{}"));
        controller.close();
      }
      expect(
        (await Promise.all(pending)).map((response) => response.status),
      ).toEqual([...Array.from({ length: 16 }, () => 200), 429]);
    }
    const guest = new TestActor(service);
    expect((await guest.request("POST", "session", {})).status).toBe(200);
  });

  it("anonymous leaderboard traffic cannot spend authenticated or preauth quotas, even with fake IP headers", async () => {
    const service = api();
    const signed = new TestActor(service);
    await signed.register("Alice");
    for (let i = 0; i < 1300; i++) {
      const response = await service.handle(
        new Request(`${service.config.origin}/api/social/leaderboard`, {
          headers: {
            "x-forwarded-for": `192.0.2.${i % 256}`,
            "x-real-ip": `198.51.100.${i % 256}`,
          },
        }),
      );
      expect(response.status).toBe(i < 1200 ? 200 : 429);
    }
    expect((await signed.request("GET", "save")).status).toBe(200);
    expect((await signed.request("POST", "passkeys/options")).status).toBe(200);
    const newcomer = new TestActor(service);
    expect((await newcomer.init()).status).toBe(200);
    expect((await newcomer.request("POST", "login/options")).status).toBe(200);
    expect(
      service.store.db
        .select({ key: rateLimits.key })
        .from(rateLimits)
        .all()
        .some(
          ({ key }) => key.includes("192.0.2") || key.includes("198.51.100"),
        ),
    ).toBe(false);
  });
  it("exhausted anonymous ceremony capacity does not block existing-user reauthentication", async () => {
    const service = api();
    const signed = new TestActor(service);
    const key = await signed.register("Alice");
    for (let i = 0; i < 20; i++) {
      const guest = new TestActor(service);
      await guest.init();
      for (let attempt = 0; attempt < 12; attempt++) {
        const result = await guest.request("POST", "login/options");
        expect(result.status).toBe(i * 12 + attempt < 238 ? 200 : 429);
      }
    }
    expect((await signed.login(key)).status).toBe(200);
    expect((await signed.request("GET", "save")).status).toBe(200);
  });
  it("reserves authenticated capacity against 64 slow anonymous bodies and caps each anonymous session at one", async () => {
    const service = api();
    const signed = new TestActor(service);
    await signed.register("Alice");
    const guests: TestActor[] = [];
    for (let i = 0; i < 64; i++) {
      const guest = new TestActor(service);
      await guest.init();
      guests.push(guest);
    }
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const pending = guests.map((guest) =>
      service.handle(
        new Request(`${service.config.origin}/api/social/login/options`, {
          method: "POST",
          headers: {
            Origin: service.config.origin,
            Cookie: guest.cookie,
            "x-csrf-token": guest.csrfToken,
            "Content-Type": "application/json",
          },
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controllers.push(controller);
            },
          }),
          duplex: "half",
        } as RequestInit & { duplex: "half" }),
      ),
    );
    try {
      expect((await guests[0]!.request("POST", "login/options")).status).toBe(
        429,
      );
      expect(
        (await Promise.all(pending.slice(16))).every((r) => r.status === 429),
      ).toBe(true);
      expect((await signed.request("GET", "save")).status).toBe(200);
      expect((await signed.request("POST", "passkeys/options")).status).toBe(
        200,
      );
    } finally {
      for (const controller of controllers) {
        controller.enqueue(Buffer.from("{}"));
        controller.close();
      }
      const outcomes = await Promise.all(pending);
      expect(outcomes.filter((r) => r.status === 200)).toHaveLength(16);
      expect(outcomes.filter((r) => r.status === 429)).toHaveLength(48);
    }
    expect((await guests[0]!.request("POST", "login/options")).status).toBe(
      200,
    );
  });
});
