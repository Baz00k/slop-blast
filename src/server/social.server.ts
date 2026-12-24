import {
  allowedOrigins,
  readSocialConfig,
  type SocialConfig,
} from "./config.server";
import { atPreviousAddress } from "./move.server";
import { openDatabase } from "./db/client";
import { Store } from "./db/store";
import { AuthService, type Session } from "./auth.server";
import { FriendsService } from "./friends.server";
import { SavesService } from "./saves.server";
import { PlayService } from "./play.server";
import { RankingsService } from "./rankings.server";
import { ApiError, fail, json, readBody } from "./http.server";

const METHODS: Record<string, readonly string[]> = {
  session: ["GET", "POST"],
  "register/options": ["POST"],
  "register/verify": ["POST"],
  "login/options": ["POST"],
  "login/verify": ["POST"],
  logout: ["POST"],
  "logout-all": ["POST"],
  passkeys: ["GET", "DELETE"],
  "passkeys/options": ["POST"],
  "passkeys/verify": ["POST"],
  save: ["GET", "PUT"],
  friends: ["GET", "POST", "DELETE"],
  "friends/accept": ["POST"],
  "friends/block": ["POST", "DELETE"],
  runs: ["POST"],
  scores: ["POST"],
  leaderboard: ["GET"],
  "play/start": ["POST"],
  "play/checkpoint": ["GET"],
  "play/progress": ["POST"],
  records: ["GET"],
};
let inFlight = 0;
let anonymousBodyReads = 0;
const anonymousBodySessions = new Set<string>();
function busy(): never {
  throw new ApiError(
    429,
    "Service is busy. Try again shortly.",
    "RATE_LIMITED",
    {
      "Retry-After": "1",
    },
  );
}

/** An explicit instance is useful for isolated databases; it has no test auth path. */
export class SocialApi {
  readonly auth: AuthService;
  readonly friends: FriendsService;
  readonly saves: SavesService;
  readonly rankings: RankingsService;
  readonly play: PlayService;
  private lastCleanup = -Infinity;
  constructor(
    readonly config: SocialConfig,
    readonly store = new Store(openDatabase(config.dbPath)),
    readonly now = Date.now,
  ) {
    this.auth = new AuthService(store, config, now);
    this.friends = new FriendsService(store, this.auth, now);
    this.saves = new SavesService(store, this.auth, now);
    this.rankings = new RankingsService(store, this.auth, now);
    this.play = new PlayService(store, this.auth, now);
  }
  async handle(request: Request): Promise<Response> {
    let counted = false;
    let anonymousBodySession: string | undefined;
    let countedAnonymousBody = false;
    try {
      const url = new URL(request.url);
      const path = url.pathname.slice("/api/social/".length);
      if (
        !url.pathname.startsWith("/api/social/") ||
        !Object.hasOwn(METHODS, path)
      )
        fail(404, "Social endpoint not found.");
      const allowed = METHODS[path]!;
      if (!allowed.includes(request.method))
        throw new ApiError(405, "Method not allowed.", "METHOD_NOT_ALLOWED", {
          Allow: allowed.join(", "),
        });
      // Resolve only the server-stored cookie identity; never forwarded IPs.
      // Anonymous streaming bodies cannot occupy the authenticated reserve.
      const bootstrap = path === "session" && request.method === "POST";
      const session = this.auth.session(request);
      // The only tokenless POST is narrow, exact-origin preauth initialization.
      // No account/business action shares this exception.
      if (bootstrap) this.auth.origin(request);
      if (inFlight >= 64) busy();
      if (!session?.userId && request.method !== "GET") {
        if (!bootstrap) this.auth.csrf(request, session);
        if (
          anonymousBodyReads >= 16 ||
          (session && anonymousBodySessions.has(session.tokenHash))
        )
          busy();
        if (session) {
          anonymousBodySession = session.tokenHash;
          anonymousBodySessions.add(anonymousBodySession);
        }
        anonymousBodyReads++;
        countedAnonymousBody = true;
      }
      inFlight++;
      counted = true;
      if (this.now() - this.lastCleanup >= 1000) {
        this.store.maintenance.cleanup(this.now());
        this.lastCleanup = this.now();
      }
      // Reject an exhausted actor before spending shared capacity. Otherwise
      // even rejected requests let one cookie drain everyone else's allowance.
      const quotas = this.store.quotas;
      if (session)
        quotas.consume(
          `session:${session.tokenHash}`,
          session.userId ? 600 : 120,
          60_000,
          this.now(),
        );
      if (session?.userId)
        quotas.consume(`user:${session.userId}`, 600, 60_000, this.now());
      quotas.consume(
        session?.userId
          ? "global:requests:authenticated"
          : path === "leaderboard"
            ? "global:requests:anonymous:leaderboard"
            : "global:requests:anonymous",
        session?.userId ? 6000 : 1200,
        60_000,
        this.now(),
      );
      let body: unknown;
      if (request.method !== "GET") {
        if (!bootstrap) this.auth.csrf(request, session);
        body = await readBody(
          request,
          bootstrap
            ? 1024
            : path === "play/progress"
              ? 64 * 1024
              : path === "save" || path === "scores"
                ? 256 * 1024
                : 32 * 1024,
        );
        // Body streaming yields: logout, expiry and account revocation may race it.
        if (session) this.auth.requireActive(session);
      } else if (path === "session") {
        const origin = request.headers.get("origin");
        const site = request.headers.get("sec-fetch-site");
        if (
          (origin && !allowedOrigins(this.config).includes(origin)) ||
          (site && site !== "same-origin" && site !== "none")
        )
          fail(
            403,
            "Cross-site session requests are not allowed.",
            "CSRF_INVALID",
          );
      }
      const respond = (result: {
        body: unknown;
        cookie?: string | string[];
      }) => {
        const headers = new Headers();
        for (const cookie of result.cookie
          ? Array.isArray(result.cookie)
            ? result.cookie
            : [result.cookie]
          : [])
          headers.append("Set-Cookie", cookie);
        return json(result.body, 200, headers);
      };
      switch (path) {
        case "session":
          if (bootstrap)
            return respond(this.auth.initializeSession(request, body));
          return json({
            ...this.auth.getSession(request).body,
            ...(atPreviousAddress(request, this.config)
              ? { movedTo: this.config.origin }
              : {}),
          });
        case "register/options":
          return json(await this.auth.registrationOptions(session!, body));
        case "register/verify":
          return respond(await this.auth.registrationVerify(session!, body));
        case "login/options":
          return json(await this.auth.loginOptions(session!, body));
        case "login/verify":
          return respond(await this.auth.loginVerify(session!, body));
        case "logout":
          return respond(this.auth.logout(session!, body));
        case "logout-all":
          return respond(this.auth.logout(session!, body, true));
        case "passkeys":
          return json(
            request.method === "GET"
              ? this.auth.passkeys(this.auth.requireUser(session))
              : this.auth.deletePasskey(this.auth.requireUser(session), body),
          );
        case "passkeys/options":
          return json(
            await this.auth.registrationOptions(
              this.auth.requireUser(session, true),
              body,
              true,
            ),
          );
        case "passkeys/verify":
          return respond(
            await this.auth.registrationVerify(
              this.auth.requireUser(session),
              body,
              true,
            ),
          );
        case "save":
          return json(
            request.method === "GET"
              ? this.saves.get(this.auth.requireUser(session), url.searchParams)
              : this.saves.put(
                  this.auth.requireUser(session),
                  body,
                  url.searchParams,
                ),
          );
        case "friends":
          return json(
            this.friendsAction(
              request.method,
              this.auth.requireUser(session),
              body,
            ),
          );
        case "friends/accept":
          return json(
            this.friends.accept(this.auth.requireUser(session), body),
          );
        case "friends/block":
          return json(
            request.method === "POST"
              ? this.friends.block(this.auth.requireUser(session), body)
              : this.friends.unblock(this.auth.requireUser(session), body),
          );
        case "play/start":
          return json(this.play.start(this.auth.requireUser(session), body));
        case "play/checkpoint":
          return json(
            this.play.get(this.auth.requireUser(session), url.searchParams),
          );
        case "play/progress":
          return json(
            await this.play.progress(
              this.auth.requireUser(session),
              body,
              request.signal,
            ),
          );
        case "records":
          return json(
            this.play.records(this.auth.requireUser(session), url.searchParams),
          );
        case "runs":
          return json(
            this.rankings.create(this.auth.requireUser(session), body),
          );
        case "scores":
          return json(
            await this.rankings.submit(
              this.auth.requireUser(session),
              body,
              request.signal,
            ),
          );
        case "leaderboard":
          return json(this.rankings.leaderboard(session, url.searchParams));
      }
      return fail(404, "Social endpoint not found.");
    } catch (error) {
      if (error instanceof ApiError)
        return json(
          { error: error.message, ...(error.code ? { code: error.code } : {}) },
          error.status,
          error.headers,
        );
      // Never reflect SQLite paths, usernames, challenge values or library internals.
      console.error(
        "Social request failed.",
        error instanceof Error ? error.name : "Unknown error",
      );
      return json(
        { error: "Social service is unavailable.", code: "SOCIAL_UNAVAILABLE" },
        503,
      );
    } finally {
      if (counted) inFlight--;
      if (countedAnonymousBody) anonymousBodyReads--;
      if (anonymousBodySession)
        anonymousBodySessions.delete(anonymousBodySession);
    }
  }
  private friendsAction(method: string, session: Session, body: unknown) {
    if (method === "GET") return this.friends.list(session);
    if (method === "POST") return this.friends.request(session, body);
    return this.friends.remove(session, body);
  }
}

let initialized = false;
let api: SocialApi | null = null;
let initializationError: unknown;
function runtime(): SocialApi | null {
  if (!initialized) {
    initialized = true;
    try {
      const config = readSocialConfig();
      if (config) api = new SocialApi(config);
    } catch (error) {
      initializationError = error;
    }
  }
  if (initializationError) throw initializationError;
  return api;
}
/** Call before listening in production. Throws on invalid config/schema/I/O. */
export function initializeSocial(): void {
  runtime();
}

/** Importing this module has no DB/config side effects; guest SSR stays offline. */
export async function handleSocialRequest(request: Request): Promise<Response> {
  try {
    const service = runtime();
    if (service) return service.handle(request);
    if (
      new URL(request.url).pathname === "/api/social/session" &&
      request.method === "GET"
    )
      return json({ enabled: false, csrfToken: "", user: null });
    return json(
      { error: "Social accounts are disabled.", code: "SOCIAL_DISABLED" },
      503,
    );
  } catch {
    return json(
      { error: "Social service is unavailable.", code: "SOCIAL_UNAVAILABLE" },
      503,
    );
  }
}
