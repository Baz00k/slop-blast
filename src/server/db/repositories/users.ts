import { and, asc, count, eq, sql } from "drizzle-orm";
import type { Db } from "../client";
import { credentials, users, type Credential } from "../schema";

/** Accounts and their passkey credentials. */
export class UsersRepo {
  constructor(private readonly db: Db) {}
  /** Usernames are unique ignoring ASCII case, like SQLite's lower(). */
  byUsername(name: string) {
    return this.db
      .select({ id: users.id, username: users.username })
      .from(users)
      .where(eq(sql`lower(${users.username})`, name.toLowerCase()))
      .get();
  }
  authGeneration(id: string): number | undefined {
    return this.db
      .select({ authGeneration: users.authGeneration })
      .from(users)
      .where(eq(users.id, id))
      .get()?.authGeneration;
  }
  create(user: typeof users.$inferInsert) {
    this.db.insert(users).values(user).run();
  }
  /** Invalidates every session issued under the current generation. */
  bumpAuthGeneration(id: string) {
    this.db
      .update(users)
      .set({ authGeneration: sql`${users.authGeneration} + 1` })
      .where(eq(users.id, id))
      .run();
  }

  credentialCount(userId: string): number {
    return this.db
      .select({ n: count() })
      .from(credentials)
      .where(eq(credentials.userId, userId))
      .get()!.n;
  }
  credentialIds(userId: string): string[] {
    return this.db
      .select({ credentialId: credentials.credentialId })
      .from(credentials)
      .where(eq(credentials.userId, userId))
      .all()
      .map((row) => row.credentialId);
  }
  credentialRegistered(credentialId: string): boolean {
    return !!this.db
      .select({ id: credentials.id })
      .from(credentials)
      .where(eq(credentials.credentialId, credentialId))
      .get();
  }
  findCredential(credentialId: string): Credential | undefined {
    return this.db
      .select()
      .from(credentials)
      .where(eq(credentials.credentialId, credentialId))
      .get();
  }
  findOwnedCredential(id: string, userId: string): Credential | undefined {
    return this.db
      .select()
      .from(credentials)
      .where(and(eq(credentials.id, id), eq(credentials.userId, userId)))
      .get();
  }
  addCredential(credential: typeof credentials.$inferInsert) {
    this.db.insert(credentials).values(credential).run();
  }
  recordAuthentication(
    id: string,
    use: Pick<Credential, "counter" | "deviceType" | "backedUp">,
  ) {
    this.db.update(credentials).set(use).where(eq(credentials.id, id)).run();
  }
  passkeys(userId: string) {
    return this.db
      .select({
        id: credentials.id,
        label: credentials.label,
        createdAt: credentials.createdAt,
      })
      .from(credentials)
      .where(eq(credentials.userId, userId))
      .orderBy(asc(credentials.createdAt), asc(credentials.id))
      .all();
  }
  deleteCredential(id: string, userId: string) {
    this.db
      .delete(credentials)
      .where(and(eq(credentials.id, id), eq(credentials.userId, userId)))
      .run();
  }
}
