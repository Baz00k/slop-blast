import { and, asc, inArray, isNull, lte, sql } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import type { Db } from "../client";
import {
  challenges,
  rateLimits,
  runCheckpoints,
  runs,
  saveMutations,
  sessions,
} from "../schema";

const BATCH = 100;
const RECEIPT_RETENTION_MS = 30 * 86_400_000;

/** Expiry sweeps. Every statement is bounded and indexed, so cleanup after
 * downtime cannot stall requests. */
export class MaintenanceRepo {
  constructor(private readonly db: Db) {}
  cleanup(now: number) {
    this.db.transaction(
      () => {
        this.sweep(sessions, sessions.tokenHash, sessions.expiresAt, now);
        this.sweep(
          challenges,
          challenges.sessionHash,
          challenges.expiresAt,
          now,
        );
        this.sweep(rateLimits, rateLimits.key, rateLimits.expiresAt, now);
        this.sweep(
          runCheckpoints,
          runCheckpoints.runId,
          runCheckpoints.expiresAt,
          now,
        );
        this.sweep(
          runs,
          runs.id,
          runs.expiresAt,
          now,
          isNull(runs.submittedAt),
        );
        // Composite key: rowid identifies the receipt.
        const rowid = sql`rowid`;
        this.db
          .delete(saveMutations)
          .where(
            inArray(
              rowid,
              this.db
                .select({ rowid })
                .from(saveMutations)
                .where(lte(saveMutations.createdAt, now - RECEIPT_RETENTION_MS))
                .orderBy(asc(saveMutations.createdAt))
                .limit(BATCH),
            ),
          )
          .run();
      },
      { behavior: "immediate" },
    );
  }
  private sweep(
    table: SQLiteTable,
    key: SQLiteColumn,
    expiry: SQLiteColumn,
    now: number,
    filter?: ReturnType<typeof isNull>,
  ) {
    this.db
      .delete(table)
      .where(
        inArray(
          key,
          this.db
            .select({ key })
            .from(table)
            .where(and(filter, lte(expiry, now)))
            .orderBy(asc(expiry))
            .limit(BATCH),
        ),
      )
      .run();
  }
}
