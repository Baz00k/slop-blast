import { mkdirSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { RULES_VERSIONS } from "../game/engine";
import { ApiError } from "./http.server";

type Row = Record<string, unknown>;
const SCHEMA_VERSION = 4;
const SCHEMA = `
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  auth_generation INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE credentials (
  id TEXT PRIMARY KEY,
  credential_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT NOT NULL,
  label TEXT NOT NULL,
  device_type TEXT NOT NULL,
  backed_up INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX credentials_user ON credentials(user_id);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  csrf_token TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  auth_generation INTEGER,
  authenticated_at INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE INDEX sessions_user ON sessions(user_id, created_at);
CREATE TABLE challenges (
  session_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE,
  ceremony TEXT NOT NULL CHECK(ceremony IN ('register','login','passkey')),
  challenge TEXT NOT NULL UNIQUE,
  candidate_id TEXT,
  username TEXT,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX challenges_expiry ON challenges(expires_at);
CREATE TABLE saves (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE save_mutations (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, id)
) STRICT;
CREATE INDEX save_mutations_expiry ON save_mutations(created_at);
CREATE TABLE friendships (
  id TEXT PRIMARY KEY,
  user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('pending','accepted')),
  created_at INTEGER NOT NULL,
  CHECK(user_a < user_b),
  CHECK(requester_id IN (user_a, user_b)),
  UNIQUE(user_a, user_b)
) STRICT;
CREATE INDEX friendships_b ON friendships(user_b, status);
CREATE TABLE blocks (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  CHECK(owner_id != target_id),
  UNIQUE(owner_id, target_id)
) STRICT;
CREATE INDEX blocks_target ON blocks(target_id, owner_id);
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seed INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('classic','daily')),
  day TEXT,
  rules_version INTEGER NOT NULL CHECK(rules_version = 3), -- relaxed by schema4
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  proof_hash TEXT,
  score INTEGER,
  lines INTEGER,
  moves INTEGER,
  submitted_at INTEGER
) STRICT;
CREATE INDEX runs_user ON runs(user_id, submitted_at, expires_at);
CREATE INDEX runs_ranking ON runs(mode, day, rules_version, score DESC, submitted_at, id);
CREATE INDEX runs_expiry ON runs(expires_at) WHERE submitted_at IS NULL;
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX rate_limits_expiry ON rate_limits(expires_at);
`;

// Version 1 was deployed to staging. Upgrade in the same transaction as the
// version marker: a failed backfill/receipt conversion leaves the v1 DB intact.
const MIGRATION_2 = `
CREATE TABLE ranked_bests (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK(mode IN ('classic','daily')),
  day TEXT NOT NULL,
  run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
  score INTEGER NOT NULL,
  lines INTEGER NOT NULL,
  moves INTEGER NOT NULL,
  submitted_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, mode, day)
) STRICT;
CREATE INDEX ranked_bests_ranking ON ranked_bests(mode,day,score DESC,submitted_at,run_id);
INSERT INTO ranked_bests(user_id,mode,day,run_id,score,lines,moves,submitted_at)
SELECT user_id,mode,coalesce(day,''),id,score,lines,moves,submitted_at FROM (
  SELECT r.*,ROW_NUMBER() OVER (
    PARTITION BY user_id,mode,coalesce(day,'') ORDER BY score DESC,submitted_at,id
  ) AS own_rank FROM runs r WHERE rules_version=3 AND submitted_at IS NOT NULL
) WHERE own_rank=1;
UPDATE save_mutations SET result_json=json_object(
  'revision',json_extract(result_json,'$.revision'),
  'updatedAt',json_extract(result_json,'$.updatedAt'),
  'proofStripped',json_type(result_json,'$.snapshot.proof') IS NULL
);
`;

// A checkpoint contains only the current authoritative board. Receipts retain
// the latest 20 acknowledgements, never an ever-growing placement history.
const MIGRATION_3 = `
ALTER TABLE runs ADD COLUMN client_run_id TEXT;
ALTER TABLE runs ADD COLUMN best_combo INTEGER;
CREATE UNIQUE INDEX runs_client_run ON runs(user_id,client_run_id) WHERE client_run_id IS NOT NULL;
CREATE TABLE save_slots (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK(mode IN ('classic','daily','challenge')),
  revision INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id,mode)
) STRICT;
INSERT INTO save_slots(user_id,mode,revision,snapshot_json,updated_at)
SELECT user_id,json_extract(snapshot_json,'$.mode'),revision,snapshot_json,updated_at FROM saves;
CREATE TABLE user_records (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  best INTEGER NOT NULL,
  games INTEGER NOT NULL,
  lines INTEGER NOT NULL,
  combo INTEGER NOT NULL
) STRICT;
INSERT INTO user_records(user_id,best,games,lines,combo)
SELECT user_id,max(score),count(*),sum(lines),coalesce(max(best_combo),0)
FROM runs WHERE rules_version=3 AND submitted_at IS NOT NULL GROUP BY user_id;
CREATE TABLE run_checkpoints (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision >= 0),
  state_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX run_checkpoints_expiry ON run_checkpoints(expires_at);
CREATE TABLE play_mutations (
  run_id TEXT NOT NULL REFERENCES run_checkpoints(run_id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  request_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(run_id,id),
  UNIQUE(run_id,revision)
) STRICT;
`;

// Rules 4 runs share runs and leaderboards with rules 3. SQLite cannot relax a
// CHECK in place, so runs is rebuilt; the caller disables foreign keys, without
// which the DROP would cascade into ranked bests and checkpoints.
const MIGRATION_4 = `
CREATE TABLE runs_v4 (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seed INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('classic','daily')),
  day TEXT,
  rules_version INTEGER NOT NULL CHECK(rules_version IN (3,4)),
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
INSERT INTO runs_v4 SELECT id,user_id,seed,mode,day,rules_version,created_at,
  expires_at,proof_hash,score,lines,moves,submitted_at,client_run_id,best_combo
  FROM runs;
DROP TABLE runs;
ALTER TABLE runs_v4 RENAME TO runs;
CREATE INDEX runs_user ON runs(user_id, submitted_at, expires_at);
CREATE INDEX runs_ranking ON runs(mode, day, rules_version, score DESC, submitted_at, id);
CREATE INDEX runs_expiry ON runs(expires_at) WHERE submitted_at IS NULL;
CREATE UNIQUE INDEX runs_client_run ON runs(user_id,client_run_id) WHERE client_run_id IS NOT NULL;
`;

/** Ranked rules versions, as an SQL predicate on runs.rules_version. */
export const RANKED_RULES = `rules_version IN (${RULES_VERSIONS.join(",")})`;

export class SocialDatabase {
  readonly sqlite: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:")
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.sqlite = new DatabaseSync(path);
    try {
      if (path !== ":memory:") chmodSync(path, 0o600);
      // Foreign keys stay off until migrations commit: rebuilding a referenced
      // table must not cascade. The pragma is a no-op inside a transaction.
      this.sqlite.exec(
        "PRAGMA foreign_keys=OFF; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;",
      );
      this.transaction(() => {
        const version = Number(
          this.get<{ user_version: number }>("PRAGMA user_version")!
            .user_version,
        );
        if (version > SCHEMA_VERSION)
          throw new Error(
            "Social database schema is newer than this server; refusing to open.",
          );
        if (version === 0) {
          this.sqlite.exec(SCHEMA);
        }
        if (version < 2) this.sqlite.exec(MIGRATION_2);
        if (version < 3) this.sqlite.exec(MIGRATION_3);
        if (version < 4) this.sqlite.exec(MIGRATION_4);
        if (
          version < SCHEMA_VERSION &&
          this.all("PRAGMA foreign_key_check").length
        )
          throw new Error("Social database migration broke relationships.");
        this.sqlite.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
      });
      this.sqlite.exec("PRAGMA foreign_keys=ON");
    } catch (error) {
      this.sqlite.close();
      throw error;
    }
  }
  get<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.sqlite.prepare(sql).get(...params) as T | undefined;
  }
  all<T = Row>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.sqlite.prepare(sql).all(...params) as T[];
  }
  run(sql: string, ...params: SQLInputValue[]) {
    return this.sqlite.prepare(sql).run(...params);
  }
  /** All callbacks synchronous: no transaction may remain open across await. */
  transaction<T>(fn: () => T): T {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.sqlite.exec("COMMIT");
      return value;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
  close() {
    this.sqlite.close();
  }
  cleanup(now: number) {
    // Every statement is bounded and indexed, including cleanup after downtime.
    this.transaction(() => {
      for (const table of ["sessions", "challenges", "rate_limits"])
        this.run(
          `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE expires_at <= ? ORDER BY expires_at LIMIT 100)`,
          now,
        );
      this.run(
        "DELETE FROM run_checkpoints WHERE rowid IN (SELECT rowid FROM run_checkpoints WHERE expires_at <= ? ORDER BY expires_at LIMIT 100)",
        now,
      );
      this.run(
        "DELETE FROM runs WHERE rowid IN (SELECT rowid FROM runs WHERE submitted_at IS NULL AND expires_at <= ? ORDER BY expires_at LIMIT 100)",
        now,
      );
      this.run(
        "DELETE FROM save_mutations WHERE rowid IN (SELECT rowid FROM save_mutations WHERE created_at <= ? ORDER BY created_at LIMIT 100)",
        now - 30 * 86_400_000,
      );
    });
  }
  /** Persisted quotas; client headers never determine an identity or IP. */
  quota(key: string, limit: number, windowMs: number, now: number) {
    this.transaction(() => {
      const existing = this.get<{ count: number; expires_at: number }>(
        "SELECT count, expires_at FROM rate_limits WHERE key=?",
        key,
      );
      if (existing && existing.expires_at > now && existing.count >= limit)
        throw new ApiError(
          429,
          "Too many requests. Try again later.",
          "RATE_LIMITED",
          {
            "Retry-After": String(
              Math.max(1, Math.ceil((existing.expires_at - now) / 1000)),
            ),
          },
        );
      if (
        !existing &&
        this.get<{ n: number }>("SELECT count(*) AS n FROM rate_limits")!.n >=
          20_000
      )
        throw new ApiError(
          429,
          "Service is busy. Try again later.",
          "RATE_LIMITED",
        );
      this.run(
        `INSERT INTO rate_limits(key,count,expires_at) VALUES (?,1,?)
        ON CONFLICT(key) DO UPDATE SET count=CASE WHEN expires_at<=? THEN 1 ELSE count+1 END,
        expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END`,
        key,
        now + windowMs,
        now,
        now,
      );
    });
  }
}
