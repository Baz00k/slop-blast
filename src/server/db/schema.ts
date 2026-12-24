import { sql, type SQL } from "drizzle-orm";
import {
  blob,
  check,
  index,
  integer,
  primaryKey,
  snakeCase,
  text,
  unique,
  uniqueIndex,
  type SQLiteColumn,
} from "drizzle-orm/sqlite-core";
import type { BaseRun } from "../../games/game";
import type { PlayCheckpoint, SaveSnapshot } from "../../social-types";

const table = snakeCase.table;
const owner = () =>
  text()
    .notNull()
    .references(() => users.id, { onDelete: "cascade" });

/** Rows written before other games existed are Blast's. */
const gameId = () => text().notNull().default("blast");
const gameIdFormat = (column: SQLiteColumn) =>
  sql`${column} GLOB '[a-z]*' AND ${column} NOT GLOB '*[^a-z0-9-]*' AND length(${column}) <= 32`;
/** Constrains Blast's rows only. Other games' modes, rules and stats are
 * validated against the registry before the repositories write them. */
const blast = (column: SQLiteColumn, rule: SQL) =>
  sql`${column} <> 'blast' OR (${rule})`;
const stats = () => text({ mode: "json" }).$type<Record<string, number>>();

export const users = table(
  "users",
  {
    id: text().primaryKey(),
    username: text().notNull(),
    authGeneration: integer().notNull().default(0),
    createdAt: integer().notNull(),
  },
  (t) => [uniqueIndex("users_username").on(sql`lower(${t.username})`)],
);

export const credentials = table(
  "credentials",
  {
    id: text().primaryKey(),
    credentialId: text().notNull().unique(),
    userId: owner(),
    publicKey: blob({ mode: "buffer" }).notNull(),
    counter: integer().notNull(),
    transports: text({ mode: "json" }).$type<string[]>().notNull(),
    label: text().notNull(),
    deviceType: text().notNull(),
    backedUp: integer({ mode: "boolean" }).notNull(),
    createdAt: integer().notNull(),
  },
  (t) => [index("credentials_user").on(t.userId)],
);

export const sessions = table(
  "sessions",
  {
    tokenHash: text().primaryKey(),
    csrfToken: text().notNull(),
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    authGeneration: integer(),
    authenticatedAt: integer(),
    createdAt: integer().notNull(),
    expiresAt: integer().notNull(),
  },
  (t) => [
    index("sessions_expiry").on(t.expiresAt),
    index("sessions_user").on(t.userId, t.createdAt),
  ],
);

export const challenges = table(
  "challenges",
  {
    sessionHash: text()
      .primaryKey()
      .references(() => sessions.tokenHash, { onDelete: "cascade" }),
    ceremony: text({ enum: ["register", "login", "passkey"] }).notNull(),
    challenge: text().notNull().unique(),
    candidateId: text(),
    username: text(),
    expiresAt: integer().notNull(),
  },
  (t) => [
    check(
      "challenges_ceremony",
      sql`${t.ceremony} IN ('register','login','passkey')`,
    ),
    index("challenges_expiry").on(t.expiresAt),
  ],
);

/** Legacy "active game" read by mode-less GET /save: the last-written slot. */
export const saves = table("saves", {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  revision: integer().notNull(),
  snapshotJson: text({ mode: "json" }).$type<SaveSnapshot>().notNull(),
  updatedAt: integer().notNull(),
});

export type SaveReceipt = {
  revision: number;
  updatedAt: number;
  proofStripped: boolean;
};
export const saveMutations = table(
  "save_mutations",
  {
    userId: owner(),
    id: text().notNull(),
    requestHash: text().notNull(),
    resultJson: text({ mode: "json" }).$type<SaveReceipt>().notNull(),
    createdAt: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    index("save_mutations_expiry").on(t.createdAt),
  ],
);

export const saveSlots = table(
  "save_slots",
  {
    userId: owner(),
    gameId: gameId(),
    mode: text().notNull(),
    revision: integer().notNull(),
    snapshotJson: text({ mode: "json" }).$type<SaveSnapshot>().notNull(),
    updatedAt: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.gameId, t.mode] }),
    check("save_slots_game", gameIdFormat(t.gameId)),
    check(
      "save_slots_mode",
      blast(t.gameId, sql`${t.mode} IN ('classic','daily','challenge')`),
    ),
  ],
);

export const friendships = table(
  "friendships",
  {
    id: text().primaryKey(),
    userA: owner(),
    userB: owner(),
    requesterId: owner(),
    status: text({ enum: ["pending", "accepted"] }).notNull(),
    createdAt: integer().notNull(),
  },
  (t) => [
    check("friendships_status", sql`${t.status} IN ('pending','accepted')`),
    check("friendships_order", sql`${t.userA} < ${t.userB}`),
    check(
      "friendships_requester",
      sql`${t.requesterId} IN (${t.userA}, ${t.userB})`,
    ),
    unique("friendships_pair").on(t.userA, t.userB),
    index("friendships_b").on(t.userB, t.status),
  ],
);

export const blocks = table(
  "blocks",
  {
    id: text().primaryKey(),
    ownerId: owner(),
    targetId: owner(),
    createdAt: integer().notNull(),
  },
  (t) => [
    check("blocks_not_self", sql`${t.ownerId} != ${t.targetId}`),
    unique("blocks_pair").on(t.ownerId, t.targetId),
    index("blocks_target").on(t.targetId, t.ownerId),
  ],
);

export const runs = table(
  "runs",
  {
    id: text().primaryKey(),
    userId: owner(),
    gameId: gameId(),
    seed: integer().notNull(),
    mode: text().notNull(),
    day: text(),
    rulesVersion: integer().notNull(),
    createdAt: integer().notNull(),
    expiresAt: integer().notNull(),
    proofHash: text(),
    score: integer(),
    lines: integer(),
    moves: integer(),
    submittedAt: integer(),
    clientRunId: text(),
    bestCombo: integer(),
    /** Every other game's stats; Blast uses its original columns. */
    statsJson: stats(),
  },
  (t) => [
    check("runs_game", gameIdFormat(t.gameId)),
    check("runs_mode", blast(t.gameId, sql`${t.mode} IN ('classic','daily')`)),
    check(
      "runs_rules_version",
      blast(t.gameId, sql`${t.rulesVersion} IN (3,4)`),
    ),
    index("runs_user").on(t.userId, t.submittedAt, t.expiresAt),
    index("runs_ranking").on(
      t.gameId,
      t.mode,
      t.day,
      t.rulesVersion,
      sql`${t.score} desc`,
      t.submittedAt,
      t.id,
    ),
    index("runs_expiry")
      .on(t.expiresAt)
      .where(sql`${t.submittedAt} IS NULL`),
    uniqueIndex("runs_client_run")
      .on(t.userId, t.clientRunId)
      .where(sql`${t.clientRunId} IS NOT NULL`),
  ],
);

export const rateLimits = table(
  "rate_limits",
  {
    key: text().primaryKey(),
    count: integer().notNull(),
    expiresAt: integer().notNull(),
  },
  (t) => [index("rate_limits_expiry").on(t.expiresAt)],
);

/** One verified best per user, game, mode and UTC day ('' outside Blast's
 * retired Daily). */
export const rankedBests = table(
  "ranked_bests",
  {
    userId: owner(),
    gameId: gameId(),
    mode: text().notNull(),
    day: text().notNull(),
    runId: text()
      .notNull()
      .unique()
      .references(() => runs.id, { onDelete: "cascade" }),
    score: integer().notNull(),
    lines: integer(),
    moves: integer().notNull(),
    submittedAt: integer().notNull(),
    statsJson: stats(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.gameId, t.mode, t.day] }),
    check("ranked_bests_game", gameIdFormat(t.gameId)),
    check(
      "ranked_bests_mode",
      blast(
        t.gameId,
        sql`${t.mode} IN ('classic','daily') AND ${t.lines} IS NOT NULL`,
      ),
    ),
    index("ranked_bests_ranking").on(
      t.gameId,
      t.mode,
      t.day,
      sql`${t.score} desc`,
      t.submittedAt,
      t.runId,
    ),
  ],
);

export const userRecords = table(
  "user_records",
  {
    userId: owner(),
    gameId: gameId(),
    best: integer().notNull(),
    games: integer().notNull(),
    lines: integer(),
    combo: integer(),
    statsJson: stats(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.gameId] }),
    check("user_records_game", gameIdFormat(t.gameId)),
    check(
      "user_records_stats",
      blast(t.gameId, sql`${t.lines} IS NOT NULL AND ${t.combo} IS NOT NULL`),
    ),
  ],
);

/** Only the current authoritative board, never a placement history. */
export const runCheckpoints = table(
  "run_checkpoints",
  {
    runId: text()
      .primaryKey()
      .references(() => runs.id, { onDelete: "cascade" }),
    revision: integer().notNull(),
    stateJson: text({ mode: "json" }).$type<BaseRun>().notNull(),
    updatedAt: integer().notNull(),
    expiresAt: integer().notNull(),
  },
  (t) => [
    check("run_checkpoints_revision", sql`${t.revision} >= 0`),
    index("run_checkpoints_expiry").on(t.expiresAt),
  ],
);

export const playMutations = table(
  "play_mutations",
  {
    runId: text()
      .notNull()
      .references(() => runCheckpoints.runId, { onDelete: "cascade" }),
    id: text().notNull(),
    revision: integer().notNull(),
    requestHash: text().notNull(),
    resultJson: text({ mode: "json" }).$type<PlayCheckpoint>().notNull(),
    createdAt: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.id] }),
    unique("play_mutations_revision").on(t.runId, t.revision),
  ],
);

export type User = typeof users.$inferSelect;
export type Credential = typeof credentials.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type Challenge = typeof challenges.$inferSelect;
export type Relation = typeof friendships.$inferSelect;
export type Run = typeof runs.$inferSelect;
export type CheckpointRow = typeof runCheckpoints.$inferSelect;
