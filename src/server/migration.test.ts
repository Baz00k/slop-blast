import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/node-sqlite";
import { migrate } from "drizzle-orm/node-sqlite/migrator";
import { afterEach, expect, it } from "vitest";
import { newGame } from "../games/blast/engine";
import { openDatabase } from "./db/client";
import { Store } from "./db/store";

const directory = mkdtempSync(join(tmpdir(), "slop-migration-"));
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const game = JSON.stringify(newGame(1));
const snapshot = (mode: string) =>
  JSON.stringify({ version: 1, mode, game: newGame(1) });
// Rows as v3.1.0 stored them: every mode, both rules versions, unsubmitted
// and legacy runs, checkpoints, receipts and the whole social graph.
const ROWS = `
INSERT INTO users VALUES ('u1','Alice',2,1),('u2','Bob',0,2);
INSERT INTO credentials VALUES ('k1','cred','u1',x'a5010203',7,'["internal"]','Phone','multiDevice',1,3);
INSERT INTO sessions VALUES ('t1','csrf','u1',2,4,4,999),('t2','csrf2',NULL,NULL,NULL,5,999);
INSERT INTO challenges VALUES ('t2','login','challenge',NULL,NULL,999);
INSERT INTO friendships VALUES ('f1','u1','u2','u1','accepted',6);
INSERT INTO blocks VALUES ('b1','u2','u1',7);
INSERT INTO runs VALUES
  ('r1','u1',1,'classic',NULL,3,8,999,'proof',120,3,40,9,NULL,NULL),
  ('r2','u1',2,'classic',NULL,4,8,999,'proof2',300,9,60,10,'c1',4),
  ('r3','u2',20261016,'daily','2026-10-16',4,10,999,'proof3',50,1,12,11,'c2',1),
  ('r4','u2',7,'classic',NULL,3,10,999,NULL,NULL,NULL,NULL,NULL,'c3',NULL);
INSERT INTO ranked_bests VALUES
  ('u1','classic','','r2',300,9,60,10),
  ('u2','daily','2026-10-16','r3',50,1,12,11);
INSERT INTO user_records VALUES ('u1',300,2,12,4),('u2',50,1,1,1);
INSERT INTO run_checkpoints VALUES ('r2',3,'${game}',11,999),('r4',1,'${game}',11,999);
INSERT INTO play_mutations VALUES ('r2','m1',1,'hash','{"revision":1}',11);
INSERT INTO save_slots VALUES
  ('u1','classic',3,'${snapshot("classic")}',12),
  ('u1','daily',1,'${snapshot("daily")}',12),
  ('u1','challenge',2,'${snapshot("challenge")}',12);
INSERT INTO saves VALUES ('u1',3,'${snapshot("classic")}',12);
INSERT INTO save_mutations VALUES ('u1','s1','hash','{"revision":3,"updatedAt":12,"proofStripped":true}',12);
INSERT INTO rate_limits VALUES ('global:runs',4,999);`;

it("upgrades a v3.1.0 database without changing a single value", () => {
  const init = "20261019114650_init";
  cpSync(join("drizzle", init), join(directory, "init", init), {
    recursive: true,
  });
  const path = join(directory, "social.sqlite");
  const before = new DatabaseSync(path);
  migrate(drizzle({ client: before }), {
    migrationsFolder: join(directory, "init"),
  });
  before.exec(ROWS);
  const names = (db: DatabaseSync) =>
    db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_\\_%' ESCAPE '\\' ORDER BY name",
      )
      .all()
      .map((row) => row.name as string);
  const tables = names(before);
  const columns = new Map(
    tables.map((table) => [
      table,
      before
        .prepare("SELECT name FROM pragma_table_info(?)")
        .all(table)
        .map((column) => column.name)
        .join(),
    ]),
  );
  const dump = (db: DatabaseSync) =>
    Object.fromEntries(
      tables.map((table) => [
        table,
        db
          .prepare(`SELECT ${columns.get(table)} FROM ${table} ORDER BY 1,2,3`)
          .all(),
      ]),
    );
  const original = dump(before);
  expect(tables).toHaveLength(15);
  for (const rows of Object.values(original)) expect(rows).not.toEqual([]);
  before.close();

  const applied = () => {
    const db = openDatabase(path);
    try {
      expect(names(db.$client)).toEqual(tables);
      expect(dump(db.$client)).toEqual(original);
      for (const table of [
        "runs",
        "ranked_bests",
        "save_slots",
        "user_records",
      ])
        expect(
          db.$client.prepare(`SELECT DISTINCT game_id FROM ${table}`).all(),
        ).toEqual([{ game_id: "blast" }]);
      const store = new Store(db);
      expect(store.runs.records("u1", "blast")).toEqual({
        best: 300,
        games: 2,
        lines: 12,
        combo: 4,
      });
      expect(store.saves.slot("u1", "blast", "daily")?.revision).toBe(1);
      return db.$client
        .prepare("SELECT name, applied_at FROM __drizzle_migrations")
        .all();
    } finally {
      db.$client.close();
    }
  };
  const first = applied();
  expect(applied()).toEqual(first);
  expect(applied()).toEqual(first);
});
