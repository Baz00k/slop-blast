import { backup, DatabaseSync } from "node:sqlite";
import { mkdir, open, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";

// Run as the application's OS user. SQLite's online backup API includes committed
// WAL data; copying the live .sqlite file on its own does not.
if (process.env.DB_PATH === "") throw new Error("DB_PATH cannot be empty.");
const source = resolve(process.env.DB_PATH ?? "data/slop.sqlite");
const argument = process.argv[2];
if (!argument)
  throw new Error("Usage: node scripts/backup.mjs /data/backups/NAME.sqlite");
const target = resolve(argument);
if (source === target)
  throw new Error("Backup destination must differ from source.");
await mkdir(dirname(target), { recursive: true, mode: 0o700 });
const reserved = await open(target, "wx", 0o600);
await reserved.close();
let db;
try {
  db = new DatabaseSync(source, { readOnly: true, timeout: 5000 });
  await backup(db, target);
  const copy = new DatabaseSync(target);
  try {
    // The online API inherits WAL mode from the source. Finalize the snapshot as
    // one self-contained file that also opens on a read-only off-host mount.
    if (
      copy.prepare("PRAGMA journal_mode=DELETE").get()?.journal_mode !==
      "delete"
    )
      throw new Error("Could not finalize the backup journal.");
    const result = copy.prepare("PRAGMA integrity_check").get();
    if (result?.integrity_check !== "ok")
      throw new Error("Backup integrity check failed.");
  } finally {
    copy.close();
  }
  console.log(
    `SQLite backup written to ${target}. Copy it to encrypted off-host storage.`,
  );
} catch (error) {
  await unlink(target).catch(() => {});
  throw error;
} finally {
  db?.close();
}
