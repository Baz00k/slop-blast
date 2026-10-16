import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const script = new URL("./restore.mjs", import.meta.url);

test("restore creates a separate copy, keeps account data and invalidates sessions and challenges", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "slop-restore-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "snapshot.sqlite");
  const target = join(directory, "new.sqlite");
  const original = new DatabaseSync(source);
  original.exec(`PRAGMA user_version=1;
    CREATE TABLE users(id TEXT PRIMARY KEY,auth_generation INTEGER);
    CREATE TABLE sessions(id TEXT); CREATE TABLE challenges(id TEXT);
    CREATE TABLE saves(snapshot TEXT);
    INSERT INTO users VALUES ('player',0); INSERT INTO sessions VALUES ('session');
    INSERT INTO challenges VALUES ('challenge'); INSERT INTO saves VALUES ('game');`);
  original.close();
  await exec(process.execPath, [script.pathname, source, target]);
  const restored = new DatabaseSync(target, { readOnly: true });
  assert.equal(
    restored.prepare("SELECT count(*) AS n FROM sessions").get().n,
    0,
  );
  assert.equal(
    restored.prepare("SELECT count(*) AS n FROM challenges").get().n,
    0,
  );
  assert.equal(
    restored.prepare("SELECT auth_generation FROM users").get().auth_generation,
    1,
  );
  assert.equal(
    restored.prepare("SELECT snapshot FROM saves").get().snapshot,
    "game",
  );
  restored.close();
  const unchanged = new DatabaseSync(source, { readOnly: true });
  assert.equal(
    unchanged.prepare("SELECT count(*) AS n FROM sessions").get().n,
    1,
  );
  unchanged.close();
  await assert.rejects(
    exec(process.execPath, [script.pathname, source, target]),
  );
  assert.equal((await stat(target)).mode & 0o777, 0o600);
});

test("restore refuses unsupported schema and removes the unusable target", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "slop-restore-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "future.sqlite");
  const target = join(directory, "new.sqlite");
  const db = new DatabaseSync(source);
  db.exec("PRAGMA user_version=99; CREATE TABLE future(value TEXT);");
  db.close();
  await assert.rejects(
    exec(process.execPath, [script.pathname, source, target]),
  );
  await assert.rejects(stat(target), { code: "ENOENT" });
});

test("legacy standalone WAL-mode snapshots restore without writing to their source mount", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "slop-restore-wal-"));
  const readonly = join(directory, "readonly");
  await mkdir(readonly);
  t.after(async () => {
    await chmod(readonly, 0o700);
    await rm(directory, { recursive: true, force: true });
  });
  const staging = join(directory, "legacy.sqlite");
  const source = join(readonly, "legacy.sqlite");
  const target = join(directory, "new.sqlite");
  const db = new DatabaseSync(staging);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA user_version=1;
    CREATE TABLE users(id TEXT PRIMARY KEY,auth_generation INTEGER);
    CREATE TABLE sessions(id TEXT); CREATE TABLE challenges(id TEXT);
    INSERT INTO users VALUES ('player',0); INSERT INTO sessions VALUES ('old');`);
  db.close();
  await copyFile(staging, source);
  await chmod(source, 0o400);
  await chmod(readonly, 0o500);
  await exec(process.execPath, [script.pathname, source, target]);
  const restored = new DatabaseSync(target, { readOnly: true });
  assert.equal(
    restored.prepare("SELECT auth_generation FROM users").get().auth_generation,
    1,
  );
  assert.equal(
    restored.prepare("PRAGMA journal_mode").get().journal_mode,
    "delete",
  );
  restored.close();
  await assert.rejects(stat(`${source}-wal`), { code: "ENOENT" });
});

for (const version of [2, 3])
  test(`schema ${version} restores retain the materialized ranking table`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "slop-restore-v2-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const source = join(directory, "snapshot.sqlite");
    const target = join(directory, "new.sqlite");
    const db = new DatabaseSync(source);
    db.exec(`PRAGMA user_version=${version};
    CREATE TABLE users(id TEXT PRIMARY KEY,auth_generation INTEGER);
    CREATE TABLE sessions(id TEXT); CREATE TABLE challenges(id TEXT);
    CREATE TABLE ranked_bests(user_id TEXT,score INTEGER);
    INSERT INTO users VALUES ('player',0);
    INSERT INTO ranked_bests VALUES ('player',42);`);
    db.close();
    await exec(process.execPath, [script.pathname, source, target]);
    const restored = new DatabaseSync(target, { readOnly: true });
    assert.equal(
      restored.prepare("PRAGMA user_version").get().user_version,
      version,
    );
    assert.equal(
      restored.prepare("SELECT score FROM ranked_bests").get().score,
      42,
    );
    restored.close();
  });
