import { and, count, eq, ne, notExists, or, sql } from "drizzle-orm";
import type { FriendEntry } from "../../../social-types";
import type { Db } from "../client";
import { blocks, friendships, users, type Relation } from "../schema";

type FriendRow = {
  id: string;
  userId: string;
  username: string;
  status: FriendEntry["status"];
};
// SQLite's binary and ASCII NOCASE orderings, matching ORDER BY status,
// username COLLATE NOCASE, user_id. Usernames are ASCII-only.
const binary = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byListing = (a: FriendRow, b: FriendRow) =>
  binary(a.status, b.status) ||
  binary(a.username.toLowerCase(), b.username.toLowerCase()) ||
  binary(a.userId, b.userId);

/** Friendships (stored once per unordered pair, user_a < user_b) and blocks. */
export class SocialGraphRepo {
  constructor(private readonly db: Db) {}
  /** Friends and requests not hidden by a block either way, then own blocks. */
  list(userId: string): FriendRow[] {
    const relations = this.db
      .select({
        id: friendships.id,
        userId: users.id,
        username: users.username,
        status: sql<
          FriendEntry["status"]
        >`CASE WHEN ${friendships.status}='accepted' THEN 'accepted' WHEN ${friendships.requesterId}=${userId} THEN 'outgoing' ELSE 'incoming' END`,
      })
      .from(friendships)
      .innerJoin(
        users,
        eq(
          users.id,
          sql`CASE WHEN ${friendships.userA}=${userId} THEN ${friendships.userB} ELSE ${friendships.userA} END`,
        ),
      )
      .where(
        and(
          or(eq(friendships.userA, userId), eq(friendships.userB, userId)),
          notExists(
            this.db
              .select({ id: blocks.id })
              .from(blocks)
              .where(
                or(
                  and(
                    eq(blocks.ownerId, userId),
                    eq(blocks.targetId, users.id),
                  ),
                  and(
                    eq(blocks.targetId, userId),
                    eq(blocks.ownerId, users.id),
                  ),
                ),
              ),
          ),
        ),
      )
      .all();
    const blocked = this.db
      .select({
        id: blocks.id,
        userId: users.id,
        username: users.username,
        status: sql<"blocked">`'blocked'`,
      })
      .from(blocks)
      .innerJoin(users, eq(users.id, blocks.targetId))
      .where(eq(blocks.ownerId, userId))
      .all();
    return [...relations, ...blocked].sort(byListing);
  }
  /** Outgoing slots count accepted friends and own requests; incoming ones,
   * others' pending requests. */
  count(userId: string, incoming = false): number {
    return this.db
      .select({ n: count() })
      .from(friendships)
      .where(
        and(
          or(eq(friendships.userA, userId), eq(friendships.userB, userId)),
          incoming
            ? and(
                eq(friendships.status, "pending"),
                ne(friendships.requesterId, userId),
              )
            : or(
                eq(friendships.status, "accepted"),
                eq(friendships.requesterId, userId),
              ),
        ),
      )
      .get()!.n;
  }
  pairExists(a: string, b: string): boolean {
    return !!this.db
      .select({ id: friendships.id })
      .from(friendships)
      .where(and(eq(friendships.userA, a), eq(friendships.userB, b)))
      .get();
  }
  addRequest(request: Omit<typeof friendships.$inferInsert, "status">) {
    this.db
      .insert(friendships)
      .values({ ...request, status: "pending" })
      .run();
  }
  /** A relation the user takes part in but did not request. */
  findIncoming(id: string, userId: string): Relation | undefined {
    return this.db
      .select()
      .from(friendships)
      .where(
        and(
          eq(friendships.id, id),
          or(eq(friendships.userA, userId), eq(friendships.userB, userId)),
          ne(friendships.requesterId, userId),
        ),
      )
      .get();
  }
  accept(id: string) {
    this.db
      .update(friendships)
      .set({ status: "accepted" })
      .where(eq(friendships.id, id))
      .run();
  }
  /** Returns whether the user's relation existed. */
  remove(id: string, userId: string): boolean {
    return (
      this.db
        .delete(friendships)
        .where(
          and(
            eq(friendships.id, id),
            or(eq(friendships.userA, userId), eq(friendships.userB, userId)),
          ),
        )
        .run().changes > 0
    );
  }
  removePair(a: string, b: string) {
    this.db
      .delete(friendships)
      .where(and(eq(friendships.userA, a), eq(friendships.userB, b)))
      .run();
  }

  blockedEitherWay(a: string, b: string): boolean {
    return !!this.db
      .select({ id: blocks.id })
      .from(blocks)
      .where(
        or(
          and(eq(blocks.ownerId, a), eq(blocks.targetId, b)),
          and(eq(blocks.ownerId, b), eq(blocks.targetId, a)),
        ),
      )
      .get();
  }
  blockExists(ownerId: string, targetId: string): boolean {
    return !!this.db
      .select({ id: blocks.id })
      .from(blocks)
      .where(and(eq(blocks.ownerId, ownerId), eq(blocks.targetId, targetId)))
      .get();
  }
  blockCount(ownerId: string): number {
    return this.db
      .select({ n: count() })
      .from(blocks)
      .where(eq(blocks.ownerId, ownerId))
      .get()!.n;
  }
  addBlock(block: typeof blocks.$inferInsert) {
    this.db.insert(blocks).values(block).run();
  }
  /** Returns whether the owner's block existed. */
  unblock(id: string, ownerId: string): boolean {
    return (
      this.db
        .delete(blocks)
        .where(and(eq(blocks.id, id), eq(blocks.ownerId, ownerId)))
        .run().changes > 0
    );
  }
}
