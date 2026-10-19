import { count, eq, sql } from "drizzle-orm";
import { ApiError } from "../../http.server";
import type { Db } from "../client";
import { rateLimits } from "../schema";

const MAX_KEYS = 20_000;

/** Persisted fixed-window quotas. Client headers never determine a key. */
export class QuotasRepo {
  constructor(private readonly db: Db) {}
  /** Spends one request from `key`'s window or throws 429. Runs in its own
   * transaction, so call it outside any other. */
  consume(key: string, limit: number, windowMs: number, now: number) {
    this.db.transaction(
      () => {
        const existing = this.db
          .select({ count: rateLimits.count, expiresAt: rateLimits.expiresAt })
          .from(rateLimits)
          .where(eq(rateLimits.key, key))
          .get();
        if (existing && existing.expiresAt > now && existing.count >= limit)
          throw new ApiError(
            429,
            "Too many requests. Try again later.",
            "RATE_LIMITED",
            {
              "Retry-After": String(
                Math.max(1, Math.ceil((existing.expiresAt - now) / 1000)),
              ),
            },
          );
        if (
          !existing &&
          this.db.select({ n: count() }).from(rateLimits).get()!.n >= MAX_KEYS
        )
          throw new ApiError(
            429,
            "Service is busy. Try again later.",
            "RATE_LIMITED",
          );
        const lapsed = sql`${rateLimits.expiresAt}<=${now}`;
        this.db
          .insert(rateLimits)
          .values({ key, count: 1, expiresAt: now + windowMs })
          .onConflictDoUpdate({
            target: rateLimits.key,
            set: {
              count: sql`CASE WHEN ${lapsed} THEN 1 ELSE ${rateLimits.count}+1 END`,
              expiresAt: sql`CASE WHEN ${lapsed} THEN excluded.expires_at ELSE ${rateLimits.expiresAt} END`,
            },
          })
          .run();
      },
      { behavior: "immediate" },
    );
  }
}
