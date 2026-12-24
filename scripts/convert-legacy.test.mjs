import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const script = new URL("./convert-legacy.mjs", import.meta.url);
const root = new URL("..", import.meta.url);

// The final user_version 4 schema written by the pre-Drizzle server.
const SCHEMA_V4 = `
CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, auth_generation INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL) STRICT;
CREATE TABLE credentials (id TEXT PRIMARY KEY, credential_id TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL, label TEXT NOT NULL, device_type TEXT NOT NULL, backed_up INTEGER NOT NULL, created_at INTEGER NOT NULL) STRICT;
CREATE INDEX credentials_user ON credentials(user_id);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, csrf_token TEXT NOT NULL, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, auth_generation INTEGER, authenticated_at INTEGER, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) STRICT;
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE INDEX sessions_user ON sessions(user_id, created_at);
CREATE TABLE challenges (session_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE, ceremony TEXT NOT NULL CHECK(ceremony IN ('register','login','passkey')), challenge TEXT NOT NULL UNIQUE, candidate_id TEXT, username TEXT, expires_at INTEGER NOT NULL) STRICT;
CREATE INDEX challenges_expiry ON challenges(expires_at);
CREATE TABLE saves (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, revision INTEGER NOT NULL, snapshot_json TEXT NOT NULL, updated_at INTEGER NOT NULL) STRICT;
CREATE TABLE save_mutations (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL, request_hash TEXT NOT NULL, result_json TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(user_id, id)) STRICT;
CREATE INDEX save_mutations_expiry ON save_mutations(created_at);
CREATE TABLE friendships (id TEXT PRIMARY KEY, user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, status TEXT NOT NULL CHECK(status IN ('pending','accepted')), created_at INTEGER NOT NULL, CHECK(user_a < user_b), CHECK(requester_id IN (user_a, user_b)), UNIQUE(user_a, user_b)) STRICT;
CREATE INDEX friendships_b ON friendships(user_b, status);
CREATE TABLE blocks (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, CHECK(owner_id != target_id), UNIQUE(owner_id, target_id)) STRICT;
CREATE INDEX blocks_target ON blocks(target_id, owner_id);
CREATE TABLE rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL) STRICT;
CREATE INDEX rate_limits_expiry ON rate_limits(expires_at);
CREATE TABLE ranked_bests (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, mode TEXT NOT NULL CHECK(mode IN ('classic','daily')), day TEXT NOT NULL, run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE, score INTEGER NOT NULL, lines INTEGER NOT NULL, moves INTEGER NOT NULL, submitted_at INTEGER NOT NULL, PRIMARY KEY(user_id, mode, day)) STRICT;
CREATE INDEX ranked_bests_ranking ON ranked_bests(mode,day,score DESC,submitted_at,run_id);
CREATE TABLE save_slots (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, mode TEXT NOT NULL CHECK(mode IN ('classic','daily','challenge')), revision INTEGER NOT NULL, snapshot_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(user_id,mode)) STRICT;
CREATE TABLE user_records (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, best INTEGER NOT NULL, games INTEGER NOT NULL, lines INTEGER NOT NULL, combo INTEGER NOT NULL) STRICT;
CREATE TABLE run_checkpoints (run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, revision INTEGER NOT NULL CHECK(revision >= 0), state_json TEXT NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) STRICT;
CREATE INDEX run_checkpoints_expiry ON run_checkpoints(expires_at);
CREATE TABLE play_mutations (run_id TEXT NOT NULL REFERENCES run_checkpoints(run_id) ON DELETE CASCADE, id TEXT NOT NULL, revision INTEGER NOT NULL, request_hash TEXT NOT NULL, result_json TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(run_id,id), UNIQUE(run_id,revision)) STRICT;
CREATE TABLE "runs" (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, seed INTEGER NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('classic','daily')), day TEXT, rules_version INTEGER NOT NULL CHECK(rules_version IN (3,4)), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, proof_hash TEXT, score INTEGER, lines INTEGER, moves INTEGER, submitted_at INTEGER, client_run_id TEXT, best_combo INTEGER) STRICT;
CREATE INDEX runs_user ON runs(user_id, submitted_at, expires_at);
CREATE INDEX runs_ranking ON runs(mode, day, rules_version, score DESC, submitted_at, id);
CREATE INDEX runs_expiry ON runs(expires_at) WHERE submitted_at IS NULL;
CREATE UNIQUE INDEX runs_client_run ON runs(user_id,client_run_id) WHERE client_run_id IS NOT NULL;
PRAGMA user_version=4;`;

const ROWS = `
INSERT INTO users VALUES ('u1','Alice',2,1),('u2','Bob',0,2);
INSERT INTO credentials VALUES ('k1','cred','u1',x'a5010203',7,'["internal"]','Phone','multiDevice',1,3);
INSERT INTO sessions VALUES ('t1','csrf','u1',2,4,4,999),('t2','csrf2',NULL,NULL,NULL,5,999);
INSERT INTO challenges VALUES ('t2','login','challenge',NULL,NULL,999);
INSERT INTO friendships VALUES ('f1','u1','u2','u1','accepted',6);
INSERT INTO blocks VALUES ('b1','u2','u1',7);
INSERT INTO runs VALUES
  ('r1','u1',1,'classic',NULL,3,8,999,'proof',120,3,40,9,'c1',2),
  ('r2','u2',20261016,'daily','2026-10-16',4,10,999,NULL,NULL,NULL,NULL,NULL,'c2',NULL);
INSERT INTO ranked_bests VALUES ('u1','classic','','r1',120,3,40,9);
INSERT INTO user_records VALUES ('u1',120,1,3,2);
INSERT INTO run_checkpoints VALUES ('r2',1,'{"score":0}',11,999);
INSERT INTO play_mutations VALUES ('r2','m1',1,'hash','{"revision":1}',11);
INSERT INTO save_slots VALUES ('u1','classic',3,'{"mode":"classic"}',12);
INSERT INTO saves VALUES ('u1',3,'{"mode":"classic"}',12);
INSERT INTO save_mutations VALUES ('u1','s1','hash','{"revision":3,"updatedAt":12,"proofStripped":true}',12);
INSERT INTO rate_limits VALUES ('global:runs',4,999);`;

test("converts a schema v4 database row for row into the Drizzle schema", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "slop-convert-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "legacy.sqlite");
  const target = join(directory, "next.sqlite");
  const legacy = new DatabaseSync(source);
  legacy.exec(SCHEMA_V4);
  legacy.exec(ROWS);
  legacy.close();
  await exec(process.execPath, [script.pathname, source, target], {
    cwd: root.pathname,
  });
  const converted = new DatabaseSync(target);
  t.after(() => converted.close());
  converted.prepare("ATTACH DATABASE ? AS legacy").run(source);
  const tables = converted
    .prepare(
      "SELECT name FROM legacy.sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
  assert.equal(tables.length, 15);
  for (const table of tables) {
    const columns = converted
      .prepare("SELECT name FROM pragma_table_info(?, 'legacy')")
      .all(table)
      .map((column) => `"${column.name}"`)
      .join();
    const rows = (schema) =>
      converted
        .prepare(`SELECT ${columns} FROM ${schema}."${table}" ORDER BY rowid`)
        .all();
    const copied = rows("main");
    assert.ok(copied.length > 0, table);
    assert.deepEqual(copied, rows("legacy"), table);
  }
  assert.deepEqual(
    converted.prepare("PRAGMA main.foreign_key_check").all(),
    [],
  );
  for (const table of ["runs", "ranked_bests", "save_slots", "user_records"])
    assert.deepEqual(
      converted.prepare(`SELECT DISTINCT game_id FROM main.${table}`).all(),
      [{ __proto__: null, game_id: "blast" }],
      table,
    );
  const migrations = await readdir(new URL("drizzle/", root));
  assert.deepEqual(
    converted
      .prepare("SELECT name FROM main.__drizzle_migrations ORDER BY id")
      .all()
      .map((row) => row.name),
    migrations.sort(),
  );
  assert.deepEqual((await readdir(directory)).sort(), [
    "legacy.sqlite",
    "next.sqlite",
  ]);
  assert.throws(() =>
    converted.exec("INSERT INTO main.users VALUES ('u3','ALICE',0,3)"),
  );
});
