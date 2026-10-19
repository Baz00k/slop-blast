import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Logger } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-sqlite";
import { migrate } from "drizzle-orm/node-sqlite/migrator";

export type Db = ReturnType<typeof connect>;

const MIGRATIONS = "__drizzle_migrations";

function connect(client: DatabaseSync, logger?: Logger) {
  return drizzle({ client, ...(logger ? { logger } : {}) });
}

/** Opens, configures and migrates the social database. Like DB_PATH, the
 * migrations folder resolves against the working directory. */
export function openDatabase(
  path: string,
  { logger }: { logger?: Logger } = {},
): Db {
  const migrationsFolder = resolve("drizzle");
  if (path !== ":memory:")
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const client = new DatabaseSync(path);
  try {
    if (path !== ":memory:") chmodSync(path, 0o600);
    client.exec(
      "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;",
    );
    const local = new Set(
      readMigrationFiles({ migrationsFolder }).map((entry) => entry.name),
    );
    const applied = client
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
      .get(MIGRATIONS)
      ? client
          .prepare(`SELECT name FROM ${MIGRATIONS}`)
          .all()
          .map((row) => row.name as string)
      : [];
    if (applied.some((name) => !local.has(name)))
      throw new Error(
        "Social database schema is newer than this server; refusing to open.",
      );
    const db = connect(client, logger);
    if (applied.length < local.size) {
      // Table rebuilds must not cascade (drizzle-team/drizzle-orm#5782). The
      // pragma is a no-op inside a transaction, so it brackets the migrator.
      client.exec("PRAGMA foreign_keys=OFF");
      migrate(db, { migrationsFolder });
    }
    // The migrator commits before this check can run, so it repeats on every
    // open: a migration that broke relationships keeps the server down.
    if (client.prepare("PRAGMA foreign_key_check").all().length)
      throw new Error("Social database has broken relationships.");
    client.exec("PRAGMA foreign_keys=ON");
    return db;
  } catch (error) {
    client.close();
    throw error;
  }
}
