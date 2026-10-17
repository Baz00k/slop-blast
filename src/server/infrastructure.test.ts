import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readSocialConfig } from "./config.server";
import { SocialDatabase } from "./db.server";
import { SocialApi } from "./social.server";
import { TestActor } from "./test-helpers";

const temporary: string[] = [];
const databases: SocialDatabase[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const directory of temporary.splice(0))
    rmSync(directory, { force: true, recursive: true });
  vi.unstubAllEnvs();
});
function temp() {
  const directory = mkdtempSync(join(tmpdir(), "slop-social-"));
  temporary.push(directory);
  return directory;
}
function api() {
  const db = new SocialDatabase(":memory:");
  databases.push(db);
  return new SocialApi(
    readSocialConfig({ PUBLIC_ORIGIN: "https://game.example" })!,
    db,
  );
}

/** Reproduce a deployed schema3 database, whose runs only accepted rules 3. */
function restoreSchema3(db: SocialDatabase) {
  db.sqlite.exec(`
    PRAGMA foreign_keys=OFF;
    CREATE TABLE runs_v3 (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      seed INTEGER NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('classic','daily')),
      day TEXT,
      rules_version INTEGER NOT NULL CHECK(rules_version = 3),
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      proof_hash TEXT,
      score INTEGER,
      lines INTEGER,
      moves INTEGER,
      submitted_at INTEGER,
      client_run_id TEXT,
      best_combo INTEGER
    ) STRICT;
    INSERT INTO runs_v3 SELECT * FROM runs;
    DROP TABLE runs;
    ALTER TABLE runs_v3 RENAME TO runs;
    CREATE INDEX runs_user ON runs(user_id, submitted_at, expires_at);
    CREATE INDEX runs_ranking ON runs(mode, day, rules_version, score DESC, submitted_at, id);
    CREATE INDEX runs_expiry ON runs(expires_at) WHERE submitted_at IS NULL;
    CREATE UNIQUE INDEX runs_client_run ON runs(user_id,client_run_id) WHERE client_run_id IS NOT NULL;
    PRAGMA foreign_keys=ON;
    PRAGMA user_version=3;
  `);
}

/** Reproduce a deployed schema2 database, rather than relabelling schema3. */
function removeSchema3(db: SocialDatabase) {
  restoreSchema3(db);
  db.sqlite.exec(`
    DROP TABLE play_mutations;
    DROP TABLE run_checkpoints;
    DROP TABLE user_records;
    DROP TABLE save_slots;
    DROP INDEX runs_client_run;
    ALTER TABLE runs DROP COLUMN client_run_id;
    ALTER TABLE runs DROP COLUMN best_combo;
    PRAGMA user_version=2;
  `);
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
  it("persists transactional migrations with FULL durability, WAL, FK indexes and private permissions", () => {
    const path = join(temp(), "nested", "social.sqlite");
    const first = new SocialDatabase(path);
    expect(first.get("PRAGMA user_version")).toEqual({ user_version: 4 });
    expect(first.get("PRAGMA synchronous")).toEqual({ synchronous: 2 });
    expect(first.get("PRAGMA journal_mode")).toEqual({ journal_mode: "wal" });
    expect(first.get("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    first.run(
      "INSERT INTO users(id,username,created_at) VALUES('u','Persistent',1)",
    );
    first.close();
    const second = new SocialDatabase(path);
    databases.push(second);
    expect(second.get("SELECT username FROM users")).toEqual({
      username: "Persistent",
    });
    expect(() =>
      second.run(
        "INSERT INTO credentials(id,credential_id,user_id,public_key,counter,transports,label,device_type,backed_up,created_at) VALUES('k','c','missing',x'00',0,'[]','key','singleDevice',0,1)",
      ),
    ).toThrow();
    expect(
      second
        .all<{ name: string }>(
          "SELECT name FROM sqlite_schema WHERE type='index'",
        )
        .map((x) => x.name),
    ).toEqual(
      expect.arrayContaining([
        "sessions_expiry",
        "credentials_user",
        "runs_ranking",
        "blocks_target",
        "friendships_b",
      ]),
    );
  });
  it("refuses future schemas and rolls back failed migrations", () => {
    const futurePath = join(temp(), "future.sqlite");
    const future = new DatabaseSync(futurePath);
    future.exec("PRAGMA user_version=99");
    future.close();
    expect(() => new SocialDatabase(futurePath)).toThrow(/newer/);
    const unchanged = new DatabaseSync(futurePath);
    expect(unchanged.prepare("PRAGMA user_version").get()).toEqual({
      user_version: 99,
    });
    unchanged.close();
    const brokenPath = join(temp(), "broken.sqlite");
    const broken = new DatabaseSync(brokenPath);
    broken.exec("CREATE TABLE credentials(existing TEXT)");
    broken.close();
    expect(() => new SocialDatabase(brokenPath)).toThrow();
    const rollback = new DatabaseSync(brokenPath);
    expect(rollback.prepare("PRAGMA user_version").get()).toEqual({
      user_version: 0,
    });
    expect(
      rollback
        .prepare("SELECT name FROM sqlite_schema WHERE name='users'")
        .get(),
    ).toBeUndefined();
    rollback.close();
  });
  it("atomically backfills v1 best scores and compacts exact-retry receipts", async () => {
    const path = join(temp(), "v1.sqlite");
    const original = new SocialDatabase(path);
    const service = new SocialApi(
      readSocialConfig({ PUBLIC_ORIGIN: "https://game.example" })!,
      original,
    );
    const actor = new TestActor(service);
    await actor.register("Alice");
    // Reproduce the deployed v1 tables, including full-snapshot receipts.
    removeSchema3(original);
    original.sqlite.exec("DROP TABLE ranked_bests; PRAGMA user_version=1");
    for (const [id, score, submittedAt, mode, day] of [
      ["lower", 1, 1, "classic", null],
      ["tied-z", 100, 2, "classic", null],
      ["tied-a", 100, 2, "classic", null],
      ["later", 100, 3, "classic", null],
      ["daily", 50, 4, "daily", "2026-10-15"],
    ] as const)
      original.run(
        "INSERT INTO runs(id,user_id,seed,mode,day,rules_version,created_at,expires_at,proof_hash,score,lines,moves,submitted_at) VALUES(?,?,1,?,?,3,1,9999999999999,'verified',?,1,2,?)",
        id,
        actor.user!.id,
        mode,
        day,
        score,
        submittedAt,
      );
    const { newGame } = await import("../game/engine");
    const { canonical, hash } = await import("./http.server");
    const { randomUUID } = await import("node:crypto");
    const snapshot = { version: 1, mode: "classic", game: newGame(42) };
    const mutationId = randomUUID();
    original.run(
      "INSERT INTO save_mutations(user_id,id,request_hash,result_json,created_at) VALUES(?,?,?,?,?)",
      actor.user!.id,
      mutationId,
      hash(canonical({ revision: 0, snapshot })),
      JSON.stringify({ revision: 1, updatedAt: 123, snapshot }),
      Date.now(),
    );
    original.close();
    const migrated = new SocialDatabase(path);
    databases.push(migrated);
    expect(migrated.get("PRAGMA user_version")).toEqual({ user_version: 4 });
    expect(
      migrated.all("SELECT run_id,day FROM ranked_bests ORDER BY day"),
    ).toEqual([
      { run_id: "tied-a", day: "" },
      { run_id: "daily", day: "2026-10-15" },
    ]);
    expect(
      JSON.parse(
        migrated.get<{ result_json: string }>(
          "SELECT result_json FROM save_mutations",
        )!.result_json,
      ),
    ).toEqual({
      revision: 1,
      updatedAt: 123,
      proofStripped: 1,
    });
    const upgraded = new SocialApi(service.config, migrated);
    const retry = new TestActor(upgraded);
    retry.cookie = actor.cookie;
    retry.csrfToken = actor.csrfToken;
    expect(
      await (
        await retry.request("PUT", "save", {
          revision: 0,
          mutationId,
          snapshot,
        })
      ).json(),
    ).toEqual({
      revision: 1,
      updatedAt: 123,
      snapshot,
    });
    expect(migrated.all("PRAGMA foreign_key_check")).toEqual([]);
  });
  it("rolls back the whole v1→v2 upgrade when receipt compaction fails", () => {
    const path = join(temp(), "invalid-v1.sqlite");
    const original = new SocialDatabase(path);
    removeSchema3(original);
    original.sqlite.exec("DROP TABLE ranked_bests; PRAGMA user_version=1");
    original.run(
      "INSERT INTO users(id,username,created_at) VALUES('u','Alice',1)",
    );
    original.run(
      "INSERT INTO runs(id,user_id,seed,mode,rules_version,created_at,expires_at,score,lines,moves,submitted_at) VALUES('run','u',1,'classic',3,1,2,100,1,2,1)",
    );
    original.run(
      "INSERT INTO save_mutations(user_id,id,request_hash,result_json,created_at) VALUES('u','m','hash','invalid-json',1)",
    );
    original.close();
    expect(() => new SocialDatabase(path)).toThrow();
    const rollback = new DatabaseSync(path);
    try {
      expect(rollback.prepare("PRAGMA user_version").get()).toEqual({
        user_version: 1,
      });
      expect(
        rollback
          .prepare("SELECT name FROM sqlite_schema WHERE name='ranked_bests'")
          .get(),
      ).toBeUndefined();
      expect(
        rollback.prepare("SELECT result_json FROM save_mutations").get(),
      ).toEqual({ result_json: "invalid-json" });
      expect(rollback.prepare("SELECT score FROM runs").get()).toEqual({
        score: 100,
      });
    } finally {
      rollback.close();
    }
  });
  it("upgrades schema2 saves into independent mode slots and backfills verified records without inventing combos", () => {
    const path = join(temp(), "v2.sqlite");
    const original = new SocialDatabase(path);
    removeSchema3(original);
    original.run(
      "INSERT INTO users(id,username,created_at) VALUES('u','Alice',1)",
    );
    original.run(
      "INSERT INTO runs(id,user_id,seed,mode,rules_version,created_at,expires_at,proof_hash,score,lines,moves,submitted_at) VALUES('legacy','u',1,'classic',3,1,2,'verified',100,7,20,1)",
    );
    original.run(
      "INSERT INTO runs(id,user_id,seed,mode,rules_version,created_at,expires_at) VALUES('unfinished','u',2,'classic',3,1,9999999999999)",
    );
    const snapshot = JSON.stringify({
      version: 1,
      mode: "daily",
      game: { seed: 20261016 },
    });
    original.run(
      "INSERT INTO saves(user_id,revision,snapshot_json,updated_at) VALUES('u',12,?,456)",
      snapshot,
    );
    original.close();
    const upgraded = new SocialDatabase(path);
    databases.push(upgraded);
    expect(upgraded.get("PRAGMA user_version")).toEqual({ user_version: 4 });
    expect(upgraded.get("SELECT * FROM save_slots")).toEqual({
      user_id: "u",
      mode: "daily",
      revision: 12,
      snapshot_json: snapshot,
      updated_at: 456,
    });
    expect(
      upgraded.get(
        "SELECT best,games,lines,combo FROM user_records WHERE user_id='u'",
      ),
    ).toEqual({ best: 100, games: 1, lines: 7, combo: 0 });
    expect(
      upgraded.get(
        "SELECT score,best_combo,client_run_id FROM runs WHERE id='legacy'",
      ),
    ).toEqual({ score: 100, best_combo: null, client_run_id: null });
    expect(upgraded.all("PRAGMA foreign_key_check")).toEqual([]);
  });
  it("rolls the complete schema2→3 migration back after a late DDL failure", () => {
    const path = join(temp(), "invalid-v2.sqlite");
    const original = new SocialDatabase(path);
    removeSchema3(original);
    original.sqlite.exec("CREATE TABLE play_mutations(existing TEXT)");
    original.close();
    expect(() => new SocialDatabase(path)).toThrow();
    const unchanged = new DatabaseSync(path);
    try {
      expect(unchanged.prepare("PRAGMA user_version").get()).toEqual({
        user_version: 2,
      });
      expect(
        unchanged
          .prepare(
            "SELECT name FROM pragma_table_info('runs') WHERE name IN ('client_run_id','best_combo')",
          )
          .all(),
      ).toEqual([]);
      expect(
        unchanged
          .prepare(
            "SELECT name FROM sqlite_schema WHERE name IN ('run_checkpoints','user_records','save_slots','runs_client_run')",
          )
          .all(),
      ).toEqual([]);
      expect(
        unchanged
          .prepare("SELECT name FROM pragma_table_info('play_mutations')")
          .all(),
      ).toEqual([{ name: "existing" }]);
    } finally {
      unchanged.close();
    }
  });
  it("rebuilds schema3 runs for rules 4 without cascading into bests, checkpoints or records", () => {
    const path = join(temp(), "v3.sqlite");
    const original = new SocialDatabase(path);
    original.sqlite.exec(`
      INSERT INTO users(id,username,created_at) VALUES('u','Alice',1);
      INSERT INTO runs(id,user_id,client_run_id,seed,mode,day,rules_version,created_at,expires_at,proof_hash,score,lines,moves,best_combo,submitted_at)
        VALUES('done','u','c1',1,'classic',NULL,3,1,9999999999999,'verified',100,7,20,2,5);
      INSERT INTO runs(id,user_id,client_run_id,seed,mode,day,rules_version,created_at,expires_at)
        VALUES('open','u','c2',2,'daily','2026-10-16',3,1,9999999999999);
      INSERT INTO ranked_bests VALUES('u','classic','','done',100,7,20,5);
      INSERT INTO run_checkpoints VALUES('open',1,'{}',1,9999999999999);
      INSERT INTO play_mutations VALUES('open','m',1,'hash','{}',1);
      INSERT INTO user_records VALUES('u',100,1,7,2);
    `);
    restoreSchema3(original);
    expect(() =>
      original.run(
        "INSERT INTO runs(id,user_id,seed,mode,rules_version,created_at,expires_at) VALUES('v4','u',1,'classic',4,1,2)",
      ),
    ).toThrow();
    original.close();
    const counts = (db: { get: SocialDatabase["get"] }) =>
      [
        "runs",
        "ranked_bests",
        "run_checkpoints",
        "play_mutations",
        "user_records",
      ].map(
        (table) =>
          db.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)!.n,
      );

    // A failed rebuild leaves the whole schema3 database untouched.
    const blocked = new DatabaseSync(path);
    blocked.exec("CREATE TABLE runs_v4(existing TEXT)");
    blocked.close();
    expect(() => new SocialDatabase(path)).toThrow();
    const unchanged = new DatabaseSync(path);
    try {
      expect(unchanged.prepare("PRAGMA user_version").get()).toEqual({
        user_version: 3,
      });
      expect(
        counts({
          get: (sql: string) => unchanged.prepare(sql).get() as never,
        }),
      ).toEqual([2, 1, 1, 1, 1]);
      unchanged.exec("DROP TABLE runs_v4");
    } finally {
      unchanged.close();
    }

    const upgraded = new SocialDatabase(path);
    databases.push(upgraded);
    expect(upgraded.get("PRAGMA user_version")).toEqual({ user_version: 4 });
    expect(upgraded.get("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
    expect(counts(upgraded)).toEqual([2, 1, 1, 1, 1]);
    expect(upgraded.get("SELECT * FROM runs WHERE id='done'")).toMatchObject({
      client_run_id: "c1",
      score: 100,
      best_combo: 2,
      rules_version: 3,
    });
    expect(upgraded.all("PRAGMA foreign_key_check")).toEqual([]);
    expect(
      upgraded
        .all<{ name: string }>(
          "SELECT name FROM sqlite_schema WHERE type='index' AND tbl_name='runs' AND sql IS NOT NULL ORDER BY name",
        )
        .map((index) => index.name),
    ).toEqual(["runs_client_run", "runs_expiry", "runs_ranking", "runs_user"]);
    upgraded.run(
      "INSERT INTO runs(id,user_id,seed,mode,rules_version,created_at,expires_at) VALUES('v4','u',1,'classic',4,1,2)",
    );
    expect(() =>
      upgraded.run(
        "INSERT INTO runs(id,user_id,seed,mode,rules_version,created_at,expires_at) VALUES('v5','u',1,'classic',5,1,2)",
      ),
    ).toThrow();
    // Cascades work again once the rebuilt table is live.
    upgraded.run("DELETE FROM runs WHERE id='open'");
    expect(upgraded.get("SELECT count(*) AS n FROM run_checkpoints")).toEqual({
      n: 0,
    });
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
    const service = api();
    const db = service.db;
    for (let i = 0; i < 150; i++)
      db.run(
        "INSERT INTO sessions(token_hash,csrf_token,created_at,expires_at) VALUES(?,?,0,1)",
        `expired${i}`,
        "token",
      );
    db.run(
      "INSERT INTO sessions(token_hash,csrf_token,created_at,expires_at) VALUES('live','token',0,10000)",
    );
    db.cleanup(10);
    expect(db.get<{ n: number }>("SELECT count(*) AS n FROM sessions")!.n).toBe(
      51,
    );
    db.cleanup(10);
    expect(db.get<{ n: number }>("SELECT count(*) AS n FROM sessions")!.n).toBe(
      1,
    );
    db.quota("key", 2, 10, 0);
    db.quota("key", 2, 10, 0);
    expect(() => db.quota("key", 2, 10, 0)).toThrow(/Too many/);
    db.quota("key", 2, 10, 10);
    expect(
      db.get<{ count: number }>(
        "SELECT count FROM rate_limits WHERE key='key'",
      )!.count,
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
    expect(
      service.db.get<{ n: number }>("SELECT count(*) AS n FROM sessions")!.n,
    ).toBe(0);
    expect(
      service.db.get<{ n: number }>("SELECT count(*) AS n FROM users")!.n,
    ).toBe(0);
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
    expect(
      service.db.get<{ n: number }>("SELECT count(*) AS n FROM sessions")!.n,
    ).toBe(0);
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
    expect(
      service.db.get<{ n: number }>("SELECT count(*) AS n FROM runs")!.n,
    ).toBe(0);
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
      service.db
        .all<{ key: string }>("SELECT key FROM rate_limits")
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
