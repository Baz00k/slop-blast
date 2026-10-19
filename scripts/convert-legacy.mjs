import { closeSync, openSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/node-sqlite";
import { migrate } from "drizzle-orm/node-sqlite/migrator";

// One-time offline conversion of a schema v4 (user_version) database into the
// Drizzle-managed schema. Run it on a stopped app's backup, never the live file.
// Table and column names are unchanged, so every row is copied as-is.
const [input, output] = process.argv
  .slice(2)
  .map((path) => path && resolve(path));
if (!input || !output)
  throw new Error(
    "Usage: node scripts/convert-legacy.mjs OLD.sqlite NEW.sqlite",
  );
process.umask(0o077);
closeSync(openSync(output, "wx", 0o600));
let client;
let converted = false;
try {
  client = new DatabaseSync(output);
  client.exec("PRAGMA foreign_keys=OFF");
  migrate(drizzle({ client }), { migrationsFolder: resolve("drizzle") });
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
  if (client.prepare("PRAGMA main.foreign_key_check").all().length)
    throw new Error("Converted database has broken relationships.");
  client.exec("COMMIT");
  client.exec("DETACH DATABASE legacy");
  console.log(`Converted ${tables.length} tables into ${output}.`);
  converted = true;
} finally {
  client?.close();
  if (!converted) rmSync(output, { force: true });
}
