import { randomUUID } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { decodeClientDataJSON } from "@simplewebauthn/server/helpers";
import type { Profile, PasskeyEntry } from "../social-types";
import type { SocialConfig } from "./config.server";
import { SocialDatabase } from "./db.server";
import {
  ApiError,
  equalSecret,
  fail,
  hash,
  object,
  secret,
  username,
  uuid,
} from "./http.server";

const MINUTE = 60_000;
const PREAUTH_LIFETIME = 30 * MINUTE;
const AUTH_LIFETIME = 30 * 86_400_000;
export const RECENT_AUTH_MS = 5 * MINUTE;
const CHALLENGE_LIFETIME = 5 * MINUTE;
const MAX_PASSKEYS = 5;
const ALGORITHMS = [-7, -257, -8];
const TRANSPORTS = new Set([
  "ble",
  "cable",
  "hybrid",
  "internal",
  "nfc",
  "smart-card",
  "usb",
]);
let activeVerifications = 0;

export type Session = {
  token_hash: string;
  csrf_token: string;
  user_id: string | null;
  auth_generation: number | null;
  authenticated_at: number | null;
  created_at: number;
  expires_at: number;
  username: string | null;
};
type Challenge = {
  session_hash: string;
  ceremony: "register" | "login" | "passkey";
  challenge: string;
  candidate_id: string | null;
  username: string | null;
  expires_at: number;
};
type Credential = {
  id: string;
  credential_id: string;
  user_id: string;
  public_key: Uint8Array;
  counter: number;
  transports: string;
};
function profile(session: Session): Profile | null {
  return session.user_id && session.username
    ? { id: session.user_id, username: session.username }
    : null;
}
function credentialResponse(value: unknown, kind: "register" | "login") {
  object(
    value,
    ["id", "rawId", "type", "response", "clientExtensionResults"],
    ["authenticatorAttachment"],
  );
  if (
    typeof value.id !== "string" ||
    value.id.length < 1 ||
    value.id.length > 2048 ||
    !/^[A-Za-z0-9_-]+$/.test(value.id) ||
    Buffer.from(value.id, "base64url").toString("base64url") !== value.id ||
    value.rawId !== value.id ||
    value.type !== "public-key"
  )
    fail(400, "Invalid passkey response.", "PASSKEY_INVALID");
  object(
    value.response,
    kind === "register"
      ? ["clientDataJSON", "attestationObject"]
      : ["clientDataJSON", "authenticatorData", "signature", "userHandle"],
    kind === "register"
      ? ["transports", "publicKeyAlgorithm", "publicKey", "authenticatorData"]
      : [],
  );
  object(
    value.clientExtensionResults,
    [],
    [
      "appid",
      "credProps",
      "hmacCreateSecret",
      "largeBlob",
      "prf",
      "credentialProtectionPolicy",
      "minPinLength",
    ],
  );
  if (
    typeof value.response.clientDataJSON !== "string" ||
    value.response.clientDataJSON.length > 16_384
  )
    fail(400, "Invalid passkey response.", "PASSKEY_INVALID");
  try {
    const clientData = decodeClientDataJSON(
      value.response.clientDataJSON as string,
    );
    if (clientData.crossOrigin || clientData.topOrigin)
      throw new Error("Cross-origin credential");
  } catch {
    fail(400, "Invalid passkey response.", "PASSKEY_INVALID");
  }
  return value;
}
function label(value: unknown): string {
  if (value === undefined) return "Passkey";
  if (
    typeof value !== "string" ||
    value.trim().length < 1 ||
    value.trim().length > 64 ||
    // Reject control characters in user-visible passkey labels.
    // oxlint-disable-next-line eslint/no-control-regex
    /[\x00-\x1f\x7f]/.test(value)
  )
    return fail(400, "Passkey label must be 1–64 characters.", "INVALID_BODY");
  return value.trim();
}

export class AuthService {
  constructor(
    readonly db: SocialDatabase,
    readonly config: SocialConfig,
    readonly now = Date.now,
  ) {}
  profile = profile;
  cookie(
    token: string,
    lifetime: number,
    name = this.config.cookieName,
  ): string {
    return `${name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(lifetime / 1000)}${this.config.secure ? "; Secure" : ""}`;
  }
  clearCookie(name = this.config.cookieName): string {
    return this.cookie("", 0, name);
  }
  session(request: Request): Session | undefined {
    const raw = request.headers.get("cookie") ?? "";
    if (raw.length > 8192) return;
    const parts = raw.split(";").map((part) => part.trim());
    const names = [this.config.cookieName, this.config.preauthCookieName];
    const tokens = names.map((name) =>
      parts.filter((part) => part.startsWith(`${name}=`)),
    );
    if (tokens.some((matches) => matches.length > 1)) return;
    const sessions = tokens.map((matches, index) => {
      if (!matches.length) return;
      const token = matches[0]!.slice(names[index]!.length + 1);
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return;
      return this.active(hash(token));
    });
    // A late bootstrap can only set the preauth cookie. It cannot replace an
    // authenticated session, even if its response arrives after verification.
    if (sessions[0]?.user_id) return sessions[0];
    if (sessions[1] && !sessions[1].user_id) return sessions[1];
  }
  active(tokenHash: string): Session | undefined {
    return this.db.get<Session>(
      `SELECT s.*, u.username FROM sessions s LEFT JOIN users u ON u.id=s.user_id
      WHERE s.token_hash=? AND s.expires_at>? AND (s.user_id IS NULL OR s.auth_generation=u.auth_generation)`,
      tokenHash,
      this.now(),
    );
  }
  requireActive(session: Session, recent = false): Session {
    const current = this.active(session.token_hash);
    if (!current || current.user_id !== session.user_id)
      return fail(401, "Session expired. Sign in again.", "AUTH_REQUIRED");
    if (
      recent &&
      (!current.user_id ||
        current.authenticated_at === null ||
        current.authenticated_at + RECENT_AUTH_MS <= this.now())
    )
      return fail(
        403,
        "Confirm your passkey again before this action.",
        "RECENT_AUTH_REQUIRED",
      );
    return current;
  }
  requireUser(
    session: Session | undefined,
    recent = false,
  ): Session & { user_id: string } {
    if (!session?.user_id)
      return fail(401, "Sign in to use this feature.", "AUTH_REQUIRED");
    return this.requireActive(session, recent) as Session & { user_id: string };
  }
  origin(request: Request) {
    if (request.headers.get("origin") !== this.config.origin)
      fail(403, "Invalid request origin.", "CSRF_INVALID");
    const site = request.headers.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none")
      fail(403, "Cross-site requests are not allowed.", "CSRF_INVALID");
  }
  csrf(request: Request, session: Session | undefined) {
    this.origin(request);
    if (
      !session ||
      !equalSecret(request.headers.get("x-csrf-token"), session.csrf_token)
    )
      fail(403, "Invalid request origin or CSRF token.", "CSRF_INVALID");
  }
  /** Caller owns transaction, including any old-token revocation. */
  issue(userId: string | null): { session: Session; cookie: string } {
    const now = this.now();
    if (
      !userId &&
      this.db.get<{ n: number }>(
        "SELECT count(*) AS n FROM sessions WHERE user_id IS NULL",
      )!.n >= 10_000
    )
      throw new ApiError(
        429,
        "Service is busy. Try again later.",
        "RATE_LIMITED",
      );
    const user = userId
      ? this.db.get<{ auth_generation: number }>(
          "SELECT auth_generation FROM users WHERE id=?",
          userId,
        )
      : null;
    if (userId && !user)
      fail(401, "Account is no longer available.", "AUTH_REQUIRED");
    const token = secret();
    const tokenHash = hash(token);
    const lifetime = userId ? AUTH_LIFETIME : PREAUTH_LIFETIME;
    this.db.run(
      `INSERT INTO sessions(token_hash,csrf_token,user_id,auth_generation,authenticated_at,created_at,expires_at)
      VALUES(?,?,?,?,?,?,?)`,
      tokenHash,
      secret(),
      userId,
      user?.auth_generation ?? null,
      userId ? now : null,
      now,
      now + lifetime,
    );
    if (userId)
      this.db.run(
        "DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE user_id=? ORDER BY created_at DESC,rowid DESC LIMIT -1 OFFSET 10)",
        userId,
      );
    return {
      session: this.active(tokenHash)!,
      cookie: this.cookie(
        token,
        lifetime,
        userId ? this.config.cookieName : this.config.preauthCookieName,
      ),
    };
  }
  getSession(request: Request) {
    const existing = this.session(request);
    // Reads never issue/clear cookies, including missing, expired and revoked
    // sessions. A stale read must not overwrite a concurrently verified login.
    return {
      body: {
        enabled: true,
        csrfToken: existing?.csrf_token ?? "",
        user: existing ? profile(existing) : null,
      },
      cookie: undefined,
    };
  }
  initializeSession(request: Request, body: unknown) {
    object(body);
    if (this.session(request)) return this.getSession(request);
    this.db.quota("global:preauth", 240, MINUTE, this.now());
    const issued = this.db.transaction(() => this.issue(null));
    return {
      body: { enabled: true, csrfToken: issued.session.csrf_token, user: null },
      cookie: issued.cookie,
    };
  }
  ceremonyQuota(session: Session) {
    this.db.quota(`ceremony:${session.token_hash}`, 12, MINUTE, this.now());
    if (session.user_id)
      this.db.quota(`auth-user:${session.user_id}`, 20, MINUTE, this.now());
    this.db.quota(
      session.user_id
        ? "global:ceremony:authenticated"
        : "global:ceremony:anonymous",
      240,
      MINUTE,
      this.now(),
    );
  }
  putChallenge(
    session: Session,
    ceremony: Challenge["ceremony"],
    challenge: string,
    candidate: string | null,
    userName: string | null,
  ) {
    this.db.transaction(() => {
      this.requireActive(session, ceremony === "passkey");
      this.db.run(
        `INSERT INTO challenges(session_hash,ceremony,challenge,candidate_id,username,expires_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(session_hash) DO UPDATE SET ceremony=excluded.ceremony,challenge=excluded.challenge,candidate_id=excluded.candidate_id,username=excluded.username,expires_at=excluded.expires_at`,
        session.token_hash,
        ceremony,
        challenge,
        candidate,
        userName,
        this.now() + CHALLENGE_LIFETIME,
      );
    });
  }
  consume(session: Session, ceremony: Challenge["ceremony"]): Challenge {
    // Consume before inspecting ANY response field, even failed verification.
    const challenge = this.db.get<Challenge>(
      "DELETE FROM challenges WHERE session_hash=? RETURNING *",
      session.token_hash,
    );
    if (
      !challenge ||
      challenge.ceremony !== ceremony ||
      challenge.expires_at <= this.now()
    )
      return fail(
        400,
        "Passkey challenge expired or already used. Start again.",
        "CHALLENGE_INVALID",
      );
    // Recency authorizes issuing the challenge, not the user's response speed.
    // Its own TTL plus the active session/generation still bound verification.
    this.requireActive(session);
    return challenge;
  }
  passkeyCount(userId: string) {
    return this.db.get<{ n: number }>(
      "SELECT count(*) AS n FROM credentials WHERE user_id=?",
      userId,
    )!.n;
  }
  async registrationOptions(session: Session, body: unknown, adding = false) {
    object(body, adding ? [] : ["username"]);
    this.ceremonyQuota(session);
    if (adding) {
      this.requireUser(session, true);
      if (this.passkeyCount(session.user_id!) >= MAX_PASSKEYS)
        fail(409, "At most five passkeys are allowed.", "PASSKEY_LIMIT");
    } else if (session.user_id)
      fail(
        409,
        "Sign out before creating another account.",
        "ALREADY_SIGNED_IN",
      );
    const userName = adding ? session.username! : username(body.username);
    if (
      !adding &&
      this.db.get(
        "SELECT id FROM users WHERE username=? COLLATE NOCASE",
        userName,
      )
    )
      fail(409, "Username is unavailable.", "USERNAME_UNAVAILABLE");
    const id = adding ? session.user_id! : randomUUID();
    const options = await generateRegistrationOptions({
      rpName: "Slop Blast",
      rpID: this.config.rpID,
      userName,
      userDisplayName: userName,
      userID: Buffer.from(id, "utf8"),
      timeout: CHALLENGE_LIFETIME,
      attestationType: "none",
      supportedAlgorithmIDs: ALGORITHMS,
      authenticatorSelection: {
        residentKey: "required",
        requireResidentKey: true,
        userVerification: "required",
      },
      extensions: { credProps: true },
      excludeCredentials: adding
        ? this.db
            .all<{ credential_id: string }>(
              "SELECT credential_id FROM credentials WHERE user_id=?",
              id,
            )
            .map((key) => ({ id: key.credential_id }))
        : [],
    });
    this.putChallenge(
      session,
      adding ? "passkey" : "register",
      options.challenge,
      id,
      userName,
    );
    return options;
  }
  async registrationVerify(session: Session, body: unknown, adding = false) {
    const challenge = this.consume(session, adding ? "passkey" : "register");
    this.ceremonyQuota(session);
    object(body, ["response"], ["label"]);
    const keyLabel = label(body.label);
    const response = credentialResponse(body.response, "register");
    if (!adding && session.user_id)
      fail(409, "Sign out before creating another account.");
    if (adding) this.requireUser(session);
    if (activeVerifications >= 4)
      throw new ApiError(
        429,
        "Passkey verification is busy. Start again.",
        "RATE_LIMITED",
      );
    activeVerifications++;
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: response as unknown as RegistrationResponseJSON,
        expectedChallenge: challenge.challenge,
        expectedOrigin: this.config.origin,
        expectedRPID: this.config.rpID,
        requireUserPresence: true,
        requireUserVerification: true,
        supportedAlgorithmIDs: ALGORITHMS,
      });
    } catch {
      return fail(
        400,
        "Passkey verification failed. Start again.",
        "PASSKEY_INVALID",
      );
    } finally {
      activeVerifications--;
    }
    if (
      !verification.verified ||
      !verification.registrationInfo.userVerified ||
      verification.registrationInfo.credential.id !== response.id
    )
      return fail(
        400,
        "Passkey verification failed. Start again.",
        "PASSKEY_INVALID",
      );
    const info = verification.registrationInfo;
    const extensions = response.clientExtensionResults as Record<
      string,
      unknown
    >;
    if (
      extensions.credProps &&
      (extensions.credProps as { rk?: boolean }).rk === false
    )
      fail(400, "A discoverable passkey is required.", "PASSKEY_INVALID");
    return this.db.transaction(() => {
      this.requireActive(session);
      const id = challenge.candidate_id!;
      if (
        adding &&
        (id !== session.user_id || this.passkeyCount(id) >= MAX_PASSKEYS)
      )
        fail(409, "At most five passkeys are allowed.", "PASSKEY_LIMIT");
      if (
        this.db.get(
          "SELECT id FROM credentials WHERE credential_id=?",
          info.credential.id,
        )
      )
        fail(409, "This passkey is already registered.", "PASSKEY_EXISTS");
      if (!adding) {
        if (
          this.db.get(
            "SELECT id FROM users WHERE username=? COLLATE NOCASE",
            challenge.username!,
          )
        )
          fail(409, "Username is unavailable.", "USERNAME_UNAVAILABLE");
        this.db.run(
          "INSERT INTO users(id,username,created_at) VALUES(?,?,?)",
          id,
          challenge.username!,
          this.now(),
        );
      }
      const transports = (info.credential.transports ?? [])
        .filter((item) => TRANSPORTS.has(item))
        .slice(0, 8);
      this.db.run(
        `INSERT INTO credentials(id,credential_id,user_id,public_key,counter,transports,label,device_type,backed_up,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`,
        randomUUID(),
        info.credential.id,
        id,
        info.credential.publicKey,
        info.credential.counter,
        JSON.stringify(transports),
        keyLabel,
        info.credentialDeviceType,
        +info.credentialBackedUp,
        this.now(),
      );
      if (adding) return { body: { ok: true }, cookie: undefined };
      this.db.run(
        "DELETE FROM sessions WHERE token_hash=?",
        session.token_hash,
      );
      const issued = this.issue(id);
      return {
        body: {
          user: profile(issued.session),
          csrfToken: issued.session.csrf_token,
        },
        cookie: [
          issued.cookie,
          this.clearCookie(this.config.preauthCookieName),
        ],
      };
    });
  }
  async loginOptions(session: Session, body: unknown) {
    object(body);
    this.ceremonyQuota(session);
    const options = await generateAuthenticationOptions({
      rpID: this.config.rpID,
      timeout: CHALLENGE_LIFETIME,
      userVerification: "required",
    });
    this.putChallenge(session, "login", options.challenge, null, null);
    return options;
  }
  async loginVerify(session: Session, body: unknown) {
    const challenge = this.consume(session, "login");
    this.ceremonyQuota(session);
    object(body, ["response"]);
    const response = credentialResponse(body.response, "login");
    const key = this.db.get<Credential>(
      "SELECT * FROM credentials WHERE credential_id=?",
      response.id as string,
    );
    if (!key || (session.user_id && session.user_id !== key.user_id))
      return fail(
        400,
        "Passkey verification failed. Sign out before changing accounts.",
        "PASSKEY_INVALID",
      );
    const userHandle = (response.response as Record<string, unknown>)
      .userHandle;
    if (
      typeof userHandle !== "string" ||
      userHandle !== Buffer.from(key.user_id, "utf8").toString("base64url")
    )
      return fail(
        400,
        "Passkey user does not match this credential.",
        "PASSKEY_INVALID",
      );
    const generation = this.db.get<{ auth_generation: number }>(
      "SELECT auth_generation FROM users WHERE id=?",
      key.user_id,
    )!.auth_generation;
    if (activeVerifications >= 4)
      throw new ApiError(
        429,
        "Passkey verification is busy. Start again.",
        "RATE_LIMITED",
      );
    activeVerifications++;
    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: response as unknown as AuthenticationResponseJSON,
        expectedChallenge: challenge.challenge,
        expectedOrigin: this.config.origin,
        expectedRPID: this.config.rpID,
        credential: {
          id: key.credential_id,
          publicKey: new Uint8Array(key.public_key),
          counter: key.counter,
        },
        requireUserVerification: true,
      });
    } catch {
      return fail(
        400,
        "Passkey verification failed. Start again.",
        "PASSKEY_INVALID",
      );
    } finally {
      activeVerifications--;
    }
    if (!verification.verified || !verification.authenticationInfo.userVerified)
      return fail(
        400,
        "Passkey verification failed. Start again.",
        "PASSKEY_INVALID",
      );
    return this.db.transaction(() => {
      this.requireActive(session);
      const current = this.db.get<Credential>(
        "SELECT * FROM credentials WHERE id=? AND user_id=?",
        key.id,
        key.user_id,
      );
      const user = this.db.get<{ auth_generation: number }>(
        "SELECT auth_generation FROM users WHERE id=?",
        key.user_id,
      );
      if (
        !current ||
        !user ||
        user.auth_generation !== generation ||
        current.counter !== key.counter
      )
        fail(
          400,
          "Passkey changed during verification. Start again.",
          "PASSKEY_INVALID",
        );
      const info = verification.authenticationInfo;
      this.db.run(
        "UPDATE credentials SET counter=?,device_type=?,backed_up=? WHERE id=?",
        info.newCounter,
        info.credentialDeviceType,
        +info.credentialBackedUp,
        key.id,
      );
      this.db.run(
        "DELETE FROM sessions WHERE token_hash=?",
        session.token_hash,
      );
      const issued = this.issue(key.user_id);
      return {
        body: {
          user: profile(issued.session),
          csrfToken: issued.session.csrf_token,
        },
        cookie: [
          issued.cookie,
          this.clearCookie(this.config.preauthCookieName),
        ],
      };
    });
  }
  passkeys(session: Session): { passkeys: PasskeyEntry[] } {
    const user = this.requireUser(session);
    return {
      passkeys: this.db.all<PasskeyEntry>(
        "SELECT id,label,created_at AS createdAt FROM credentials WHERE user_id=? ORDER BY created_at,id",
        user.user_id,
      ),
    };
  }
  deletePasskey(session: Session, body: unknown) {
    object(body, ["id"]);
    const id = uuid(body.id);
    return this.db.transaction(() => {
      const user = this.requireUser(session, true);
      if (
        !this.db.get(
          "SELECT id FROM credentials WHERE id=? AND user_id=?",
          id,
          user.user_id,
        )
      )
        fail(404, "Passkey not found.");
      if (this.passkeyCount(user.user_id) <= 1)
        fail(409, "You cannot remove your last passkey.", "LAST_PASSKEY");
      this.db.run(
        "DELETE FROM credentials WHERE id=? AND user_id=?",
        id,
        user.user_id,
      );
      // Removing a compromised key also invalidates other devices and pending ceremonies.
      this.db.run(
        "DELETE FROM sessions WHERE user_id=? AND token_hash<>?",
        user.user_id,
        session.token_hash,
      );
      this.db.run(
        "DELETE FROM challenges WHERE session_hash=?",
        session.token_hash,
      );
      return { ok: true };
    });
  }
  logout(session: Session, body: unknown, all = false) {
    object(body);
    this.db.transaction(() => {
      if (all) {
        const user = this.requireUser(session, true);
        this.db.run(
          "UPDATE users SET auth_generation=auth_generation+1 WHERE id=?",
          user.user_id,
        );
        this.db.run("DELETE FROM sessions WHERE user_id=?", user.user_id);
      } else
        this.db.run(
          "DELETE FROM sessions WHERE token_hash=?",
          session.token_hash,
        );
    });
    return {
      body: { ok: true },
      cookie: [
        this.clearCookie(),
        this.clearCookie(this.config.preauthCookieName),
      ],
    };
  }
}
