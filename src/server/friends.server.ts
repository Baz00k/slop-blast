import { randomUUID } from "node:crypto";
import type { FriendEntry } from "../social-types";
import type { AuthService, Session } from "./auth.server";
import type { Store } from "./db/store";
import { fail, object, username, uuid } from "./http.server";

export class FriendsService {
  constructor(
    readonly store: Store,
    readonly auth: AuthService,
    readonly now = Date.now,
  ) {}
  private quota(userId: string) {
    this.store.quotas.consume(`friends:${userId}`, 30, 60_000, this.now());
  }
  private target(userId: string, value: unknown) {
    const target = this.store.users.byUsername(username(value));
    if (!target)
      return fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
    if (target.id === userId)
      return fail(400, "You cannot add or block yourself.", "FRIEND_SELF");
    return target;
  }
  list(session: Session): { friends: FriendEntry[] } {
    const user = this.auth.requireUser(session);
    return {
      friends: this.store.socialGraph.list(user.userId).map((row) => ({
        id: row.id,
        user: { id: row.userId, username: row.username },
        status: row.status,
      })),
    };
  }
  request(session: Session, body: unknown) {
    object(body, ["username"]);
    const actor = this.auth.requireUser(session);
    this.quota(actor.userId);
    return this.store.transaction(() => {
      const user = this.auth.requireUser(session);
      const graph = this.store.socialGraph;
      const target = this.target(user.userId, body.username);
      if (graph.blockedEitherWay(user.userId, target.id))
        fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
      const [a, b] = [user.userId, target.id].sort();
      if (graph.pairExists(a!, b!))
        fail(
          409,
          "A friendship or request already exists. Incoming requests must be accepted explicitly.",
          "FRIEND_EXISTS",
        );
      if (
        graph.count(user.userId) >= 100 ||
        graph.count(target.id, true) >= 100
      )
        fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
      graph.addRequest({
        id: randomUUID(),
        userA: a!,
        userB: b!,
        requesterId: user.userId,
        createdAt: this.now(),
      });
      return { ok: true };
    });
  }
  accept(session: Session, body: unknown) {
    object(body, ["id"]);
    const id = uuid(body.id);
    const actor = this.auth.requireUser(session);
    this.quota(actor.userId);
    return this.store.transaction(() => {
      const user = this.auth.requireUser(session);
      const graph = this.store.socialGraph;
      const relation = graph.findIncoming(id, user.userId);
      if (!relation || graph.blockedEitherWay(relation.userA, relation.userB))
        fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
      // The requester already reserved an outgoing slot; only the accepting
      // user's incoming request changes into an owned/accepted slot.
      if (relation.status === "pending" && graph.count(user.userId) >= 100)
        fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
      graph.accept(id);
      return { ok: true };
    });
  }
  remove(session: Session, body: unknown) {
    object(body, ["id"]);
    const id = uuid(body.id);
    const actor = this.auth.requireUser(session);
    this.quota(actor.userId);
    return this.store.transaction(() => {
      const user = this.auth.requireUser(session);
      if (!this.store.socialGraph.remove(id, user.userId))
        fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
      return { ok: true };
    });
  }
  block(session: Session, body: unknown) {
    object(body, ["username"]);
    const actor = this.auth.requireUser(session);
    this.quota(actor.userId);
    return this.store.transaction(() => {
      const user = this.auth.requireUser(session);
      const graph = this.store.socialGraph;
      const target = this.target(user.userId, body.username);
      if (!graph.blockExists(user.userId, target.id)) {
        if (graph.blockCount(user.userId) >= 100)
          fail(409, "Block list is full.", "FRIEND_LIMIT");
        graph.addBlock({
          id: randomUUID(),
          ownerId: user.userId,
          targetId: target.id,
          createdAt: this.now(),
        });
      }
      const [a, b] = [user.userId, target.id].sort();
      graph.removePair(a!, b!);
      return { ok: true };
    });
  }
  unblock(session: Session, body: unknown) {
    object(body, ["id"]);
    const id = uuid(body.id);
    const actor = this.auth.requireUser(session);
    this.quota(actor.userId);
    return this.store.transaction(() => {
      const user = this.auth.requireUser(session);
      if (!this.store.socialGraph.unblock(id, user.userId))
        fail(404, "Friend action is unavailable.", "FRIEND_UNAVAILABLE");
      return { ok: true };
    });
  }
}
