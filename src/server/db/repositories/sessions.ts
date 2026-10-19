import {
  and,
  count,
  desc,
  eq,
  getColumns,
  gt,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { Db } from "../client";
import { challenges, sessions, users, type Challenge } from "../schema";

/** A live session row with its account's current username, if signed in. */
export type Session = typeof sessions.$inferSelect & {
  username: string | null;
};

/** Sessions and the WebAuthn challenges bound to them. */
export class SessionsRepo {
  constructor(private readonly db: Db) {}
  /** Expired and revoked-generation sessions are never active. */
  active(tokenHash: string, now: number): Session | undefined {
    return this.db
      .select({ ...getColumns(sessions), username: users.username })
      .from(sessions)
      .leftJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          eq(sessions.tokenHash, tokenHash),
          gt(sessions.expiresAt, now),
          or(
            isNull(sessions.userId),
            eq(sessions.authGeneration, users.authGeneration),
          ),
        ),
      )
      .get();
  }
  anonymousCount(): number {
    return this.db
      .select({ n: count() })
      .from(sessions)
      .where(isNull(sessions.userId))
      .get()!.n;
  }
  create(session: typeof sessions.$inferInsert) {
    this.db.insert(sessions).values(session).run();
  }
  /** Keeps a user's newest sessions; rowid orders same-millisecond issues. */
  keepNewest(userId: string, keep: number) {
    this.db
      .delete(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          notInArray(
            sessions.tokenHash,
            this.db
              .select({ tokenHash: sessions.tokenHash })
              .from(sessions)
              .where(eq(sessions.userId, userId))
              .orderBy(desc(sessions.createdAt), sql`rowid desc`)
              .limit(keep),
          ),
        ),
      )
      .run();
  }
  delete(tokenHash: string) {
    this.db.delete(sessions).where(eq(sessions.tokenHash, tokenHash)).run();
  }
  deleteForUser(userId: string, exceptTokenHash?: string) {
    this.db
      .delete(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          exceptTokenHash === undefined
            ? undefined
            : ne(sessions.tokenHash, exceptTokenHash),
        ),
      )
      .run();
  }

  /** One pending ceremony per session; a new one replaces the old. */
  putChallenge(challenge: Challenge) {
    this.db
      .insert(challenges)
      .values(challenge)
      .onConflictDoUpdate({
        target: challenges.sessionHash,
        set: {
          ceremony: sql.raw("excluded.ceremony"),
          challenge: sql.raw("excluded.challenge"),
          candidateId: sql.raw("excluded.candidate_id"),
          username: sql.raw("excluded.username"),
          expiresAt: sql.raw("excluded.expires_at"),
        },
      })
      .run();
  }
  /** Removes and returns the session's challenge, whatever its state. */
  consumeChallenge(sessionHash: string): Challenge | undefined {
    return this.db
      .delete(challenges)
      .where(eq(challenges.sessionHash, sessionHash))
      .returning()
      .get();
  }
  deleteChallenge(sessionHash: string) {
    this.db
      .delete(challenges)
      .where(eq(challenges.sessionHash, sessionHash))
      .run();
  }
}
