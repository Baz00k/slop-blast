import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const script = new URL("./backup.mjs", import.meta.url);

test("backup rejects an empty DB_PATH before writing", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "backup-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const target = join(directory, "snapshot.sqlite");
  await assert.rejects(
    exec(process.execPath, [script.pathname, target], { env: { DB_PATH: "" } }),
    { stderr: /DB_PATH cannot be empty/ },
  );
  await assert.rejects(stat(target), { code: "ENOENT" });
});

test("online backup includes committed WAL data and never overwrites a previous backup", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "slop-backup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "source.sqlite");
  const target = join(directory, "backups", "copy.sqlite");
  const db = new DatabaseSync(source);
  t.after(() => db.close());
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE example(value TEXT); INSERT INTO example VALUES ('committed');",
  );
  await exec(process.execPath, [script.pathname, target], {
    env: { ...process.env, DB_PATH: source },
  });
  const copy = new DatabaseSync(target, { readOnly: true });
  assert.equal(
    copy.prepare("PRAGMA journal_mode").get().journal_mode,
    "delete",
  );
  assert.equal(
    copy.prepare("SELECT value FROM example").get().value,
    "committed",
  );
  copy.close();
  assert.equal((await stat(target)).mode & 0o777, 0o600);
  const before = await readFile(target);
  await assert.rejects(
    exec(process.execPath, [script.pathname, target], {
      env: { ...process.env, DB_PATH: source },
    }),
  );
  assert.deepEqual(await readFile(target), before);
  await assert.rejects(stat(`${target}-wal`), { code: "ENOENT" });
  await assert.rejects(stat(`${target}-shm`), { code: "ENOENT" });
});

test("a standalone online snapshot restores from a read-only source directory", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "slop-backup-restore-"));
  const readonly = join(directory, "readonly");
  await mkdir(readonly);
  t.after(async () => {
    await chmod(readonly, 0o700);
    await rm(directory, { recursive: true, force: true });
  });
  const source = join(directory, "live.sqlite");
  const target = join(directory, "snapshot.sqlite");
  const snapshot = join(readonly, "snapshot.sqlite");
  const db = new DatabaseSync(source);
  t.after(() => db.close());
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA user_version=1;
    CREATE TABLE users(id TEXT PRIMARY KEY,auth_generation INTEGER);
    CREATE TABLE sessions(id TEXT); CREATE TABLE challenges(id TEXT);
    INSERT INTO users VALUES ('player',0); INSERT INTO sessions VALUES ('old');`);
  await exec(process.execPath, [script.pathname, target], {
    env: { ...process.env, DB_PATH: source },
  });
  await copyFile(target, snapshot);
  await chmod(snapshot, 0o400);
  await chmod(readonly, 0o500);
  const destination = join(directory, "restored.sqlite");
  await exec(process.execPath, [
    new URL("./restore.mjs", import.meta.url).pathname,
    snapshot,
    destination,
  ]);
  const restored = new DatabaseSync(destination, { readOnly: true });
  assert.equal(restored.prepare("SELECT count(*) AS n FROM users").get().n, 1);
  assert.equal(
    restored.prepare("SELECT count(*) AS n FROM sessions").get().n,
    0,
  );
  restored.close();
});

test("backup refuses its source as target and does not create a missing source", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "slop-backup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "missing.sqlite");
  const env = { ...process.env, DB_PATH: source };
  await assert.rejects(
    exec(process.execPath, [script.pathname, source], { env }),
  );
  await assert.rejects(
    exec(process.execPath, [script.pathname, join(directory, "copy.sqlite")], {
      env,
    }),
  );
  await assert.rejects(stat(source), { code: "ENOENT" });
  await assert.rejects(stat(join(directory, "copy.sqlite")), {
    code: "ENOENT",
  });
});
