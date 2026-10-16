import { randomUUID } from "node:crypto";
import type { FriendEntry } from "../social-types";
import type { AuthService, Session } from "./auth.server";
import type { SocialDatabase } from "./db.server";
import { fail, object, username, uuid } from "./http.server";

type Relation = {
  id: string;
  user_a: string;
  user_b: string;
  requester_id: string;
  status: "pending" | "accepted";
};
export class FriendsService {
  constructor(
    readonly db: SocialDatabase,
    readonly auth: AuthService,
    readonly now = Date.now,
  ) {}
  private quota(userId: string) {
    this.db.quota(`friends:${userId}`, 30, 60_000, this.now());
  }
  private target(userId: string, value: unknown) {
    const name = username(value);
    const target = this.db.get<{ id: string; username: string }>(
      "SELECT id,username FROM users WHERE username=? COLLATE NOCASE",
      name,
    );
    if (!target)
      return fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
    if (target.id === userId)
      return fail(400, "You cannot add or block yourself.", "FRIEND_SELF");
    return target;
  }
  private blocked(a: string, b: string) {
    return !!this.db.get(
      "SELECT id FROM blocks WHERE (owner_id=? AND target_id=?) OR (owner_id=? AND target_id=?)",
      a,
      b,
      b,
      a,
    );
  }
  private count(userId: string, incoming = false) {
    return this.db.get<{ n: number }>(
      `SELECT count(*) AS n FROM friendships WHERE (user_a=? OR user_b=?)
       AND ${incoming ? "status='pending' AND requester_id<>?" : "(status='accepted' OR requester_id=?)"}`,
      userId,
      userId,
      userId,
    )!.n;
  }
  list(session: Session): { friends: FriendEntry[] } {
    const user = this.auth.requireUser(session);
    const rows = this.db.all<{
      id: string;
      user_id: string;
      username: string;
      status: FriendEntry["status"];
    }>(
      `
      SELECT f.id,u.id AS user_id,u.username,
        CASE WHEN f.status='accepted' THEN 'accepted' WHEN f.requester_id=? THEN 'outgoing' ELSE 'incoming' END AS status
      FROM friendships f JOIN users u ON u.id=CASE WHEN f.user_a=? THEN f.user_b ELSE f.user_a END
      WHERE (f.user_a=? OR f.user_b=?)
        AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.owner_id=? AND b.target_id=u.id) OR (b.target_id=? AND b.owner_id=u.id))
      UNION ALL
      SELECT b.id,u.id AS user_id,u.username,'blocked' AS status FROM blocks b JOIN users u ON u.id=b.target_id WHERE b.owner_id=?
      ORDER BY status,username COLLATE NOCASE,user_id`,
      user.user_id,
      user.user_id,
      user.user_id,
      user.user_id,
      user.user_id,
      user.user_id,
      user.user_id,
    );
    return {
      friends: rows.map((row) => ({
        id: row.id,
        user: { id: row.user_id, username: row.username },
        status: row.status,
      })),
    };
  }
  request(session: Session, body: unknown) {
    object(body, ["username"]);
    const actor = this.auth.requireUser(session);
    this.quota(actor.user_id);
    return this.db.transaction(() => {
      const user = this.auth.requireUser(session);
      const target = this.target(user.user_id, body.username);
      if (this.blocked(user.user_id, target.id))
        fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
      const [a, b] = [user.user_id, target.id].sort();
      if (
        this.db.get(
          "SELECT id FROM friendships WHERE user_a=? AND user_b=?",
          a!,
          b!,
        )
      )
        fail(
          409,
          "A friendship or request already exists. Incoming requests must be accepted explicitly.",
          "FRIEND_EXISTS",
        );
      if (this.count(user.user_id) >= 100 || this.count(target.id, true) >= 100)
        fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
      this.db.run(
        "INSERT INTO friendships(id,user_a,user_b,requester_id,status,created_at) VALUES(?,?,?,?,'pending',?)",
        randomUUID(),
        a!,
        b!,
        user.user_id,
        this.now(),
      );
      return { ok: true };
    });
  }
  accept(session: Session, body: unknown) {
    object(body, ["id"]);
    const id = uuid(body.id);
    const actor = this.auth.requireUser(session);
    this.quota(actor.user_id);
    return this.db.transaction(() => {
      const user = this.auth.requireUser(session);
      const relation = this.db.get<Relation>(
        "SELECT * FROM friendships WHERE id=? AND (user_a=? OR user_b=?) AND requester_id<>?",
        id,
        user.user_id,
        user.user_id,
        user.user_id,
      );
      if (!relation || this.blocked(relation.user_a, relation.user_b))
        fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
      // The requester already reserved an outgoing slot; only the accepting
      // user's incoming request changes into an owned/accepted slot.
      if (relation.status === "pending" && this.count(user.user_id) >= 100)
        fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
      this.db.run("UPDATE friendships SET status='accepted' WHERE id=?", id);
      return { ok: true };
    });
  }
  remove(session: Session, body: unknown) {
    object(body, ["id"]);
    const id = uuid(body.id);
    const actor = this.auth.requireUser(session);
    this.quota(actor.user_id);
    return this.db.transaction(() => {
      const user = this.auth.requireUser(session);
      if (
        !this.db.run(
          "DELETE FROM friendships WHERE id=? AND (user_a=? OR user_b=?)",
          id,
          user.user_id,
          user.user_id,
        ).changes
      )
        fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
      return { ok: true };
    });
  }
  block(session: Session, body: unknown) {
    object(body, ["username"]);
    const actor = this.auth.requireUser(session);
    this.quota(actor.user_id);
    return this.db.transaction(() => {
      const user = this.auth.requireUser(session);
      const target = this.target(user.user_id, body.username);
      const existing = this.db.get(
        "SELECT id FROM blocks WHERE owner_id=? AND target_id=?",
        user.user_id,
        target.id,
      );
      if (!existing) {
        if (
          this.db.get<{ n: number }>(
            "SELECT count(*) AS n FROM blocks WHERE owner_id=?",
            user.user_id,
          )!.n >= 100
        )
          fail(409, "Block list is full.", "FRIEND_LIMIT");
        this.db.run(
          "INSERT INTO blocks(id,owner_id,target_id,created_at) VALUES(?,?,?,?)",
          randomUUID(),
          user.user_id,
          target.id,
          this.now(),
        );
      }
      const [a, b] = [user.user_id, target.id].sort();
      this.db.run(
        "DELETE FROM friendships WHERE user_a=? AND user_b=?",
        a!,
        b!,
      );
      return { ok: true };
    });
  }
  unblock(session: Session, body: unknown) {
    object(body, ["id"]);
    const id = uuid(body.id);
    const actor = this.auth.requireUser(session);
    this.quota(actor.user_id);
    return this.db.transaction(() => {
      const user = this.auth.requireUser(session);
      if (
        !this.db.run(
          "DELETE FROM blocks WHERE id=? AND owner_id=?",
          id,
          user.user_id,
        ).changes
      )
        fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
      return { ok: true };
    });
  }
}
