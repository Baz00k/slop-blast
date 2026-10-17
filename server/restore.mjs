import { DatabaseSync } from "node:sqlite";
import { chmod, copyFile, mkdir, open, stat, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";

// Restore into a NEW database, never into the live app's path. This command
// creates an isolated copy and invalidates restored sessions before use.
const [input, output] = process.argv.slice(2);
if (!input || !output)
  throw new Error("Usage: node server/restore.mjs SNAPSHOT.sqlite NEW.sqlite");
const source = resolve(input);
const target = resolve(output);
if (source === target)
  throw new Error("Restore destination must be a new path.");
await mkdir(dirname(target), { recursive: true, mode: 0o700 });
const reserved = await open(target, "wx", 0o600);
await reserved.close();
let restored;
try {
  // Input must be a completed snapshot, never a live database. Stage its bytes
  // in the NEW writable destination before SQLite opens it. Older standalone
  // snapshots can retain WAL mode and need writable sidecars even for reads.
  const wal = await stat(`${source}-wal`).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (wal?.size)
    throw new Error(
      "Source has a nonempty WAL. Create an online backup first; do not restore a live database.",
    );
  await copyFile(source, target);
  await chmod(target, 0o600);
  restored = new DatabaseSync(target);
  restored.exec("PRAGMA journal_mode=DELETE;");
  if (
    restored.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok"
  )
    throw new Error("Snapshot integrity check failed.");
  if (
    ![1, 2, 3, 4].includes(
      restored.prepare("PRAGMA user_version").get()?.user_version,
    )
  )
    throw new Error(
      "Unsupported restore schema. Use tooling from the matching image.",
    );
  if (restored.prepare("PRAGMA foreign_key_check").all().length)
    throw new Error("Snapshot contains broken account relationships.");
  restored.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;");
  try {
    restored.exec(
      "DELETE FROM challenges; DELETE FROM sessions; UPDATE users SET auth_generation=auth_generation+1; COMMIT;",
    );
  } catch (error) {
    restored.exec("ROLLBACK");
    throw error;
  }
  console.log(
    `Restored to ${target}; all restored sessions and ceremonies are invalidated. Re-enroll nothing: existing passkeys remain valid.`,
  );
} catch (error) {
  restored?.close();
  restored = undefined;
  await unlink(target).catch(() => {});
  for (const suffix of ["-wal", "-shm", "-journal"])
    await unlink(`${target}${suffix}`).catch(() => {});
  throw error;
} finally {
  restored?.close();
}
