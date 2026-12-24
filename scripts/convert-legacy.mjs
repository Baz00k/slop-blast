import { closeSync, cpSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/node-sqlite";
import { migrate } from "drizzle-orm/node-sqlite/migrator";

// One-time offline conversion of a schema v4 (user_version) database into the
// Drizzle-managed schema. Run it on a stopped app's backup, never the live file.
// The first Drizzle migration kept every table and column name, so rows are
// copied as-is into that schema; later migrations then upgrade the real data.
const INIT = "20261019114650_init";
const [input, output] = process.argv
  .slice(2)
  .map((path) => path && resolve(path));
if (!input || !output)
  throw new Error(
    "Usage: node scripts/convert-legacy.mjs OLD.sqlite NEW.sqlite",
  );
process.umask(0o077);
closeSync(openSync(output, "wx", 0o600));
const migrationsFolder = resolve("drizzle");
// Beside the output: the container's own file system is read-only.
const initial = mkdtempSync(join(dirname(output), ".convert-"));
let client;
let converted = false;
try {
  client = new DatabaseSync(output);
  client.exec("PRAGMA foreign_keys=OFF");
  cpSync(join(migrationsFolder, INIT), join(initial, INIT), {
    recursive: true,
  });
  const db = drizzle({ client });
  migrate(db, { migrationsFolder: initial });
  client.prepare("ATTACH DATABASE ? AS legacy").run(input);
  client.exec("BEGIN");
  const tables = client
    .prepare(
      "SELECT name FROM main.sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name<>'__drizzle_migrations'",
    )
    .all();
  for (const { name } of tables) {
    const columns = client
      .prepare("SELECT name FROM pragma_table_info(?, 'main')")
      .all(name)
      .map((column) => `"${column.name}"`)
      .join(",");
    client.exec(
      `INSERT INTO main."${name}"(${columns}) SELECT ${columns} FROM legacy."${name}"`,
    );
  }
  client.exec("COMMIT");
  client.exec("DETACH DATABASE legacy");
  client.exec("PRAGMA foreign_keys=OFF");
  migrate(db, { migrationsFolder });
  if (client.prepare("PRAGMA foreign_key_check").all().length)
    throw new Error("Converted database has broken relationships.");
  console.log(`Converted ${tables.length} tables into ${output}.`);
  converted = true;
} finally {
  client?.close();
  rmSync(initial, { recursive: true, force: true });
  if (!converted) rmSync(output, { force: true });
}
