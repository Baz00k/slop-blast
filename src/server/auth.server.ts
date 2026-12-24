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
import { APP_NAME } from "../app-name";
import { allowedOrigins, type SocialConfig } from "./config.server";
import type { Session } from "./db/repositories/sessions";
import type { Challenge } from "./db/schema";
import type { Store } from "./db/store";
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

export type { Session };
function profile(session: Session): Profile | null {
  return session.userId && session.username
    ? { id: session.userId, username: session.username }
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
    readonly store: Store,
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
    if (sessions[0]?.userId) return sessions[0];
    if (sessions[1] && !sessions[1].userId) return sessions[1];
  }
  active(tokenHash: string): Session | undefined {
    return this.store.sessions.active(tokenHash, this.now());
  }
  requireActive(session: Session, recent = false): Session {
    const current = this.active(session.tokenHash);
    if (!current || current.userId !== session.userId)
      return fail(401, "Session expired. Sign in again.", "AUTH_REQUIRED");
    if (
      recent &&
      (!current.userId ||
        current.authenticatedAt === null ||
        current.authenticatedAt + RECENT_AUTH_MS <= this.now())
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
  ): Session & { userId: string } {
    if (!session?.userId)
      return fail(401, "Sign in to use this feature.", "AUTH_REQUIRED");
    return this.requireActive(session, recent) as Session & { userId: string };
  }
  origin(request: Request) {
    const origin = request.headers.get("origin");
    if (!origin || !allowedOrigins(this.config).includes(origin))
      fail(403, "Invalid request origin.", "CSRF_INVALID");
    const site = request.headers.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none")
      fail(403, "Cross-site requests are not allowed.", "CSRF_INVALID");
  }
  csrf(request: Request, session: Session | undefined) {
    this.origin(request);
    if (
      !session ||
      !equalSecret(request.headers.get("x-csrf-token"), session.csrfToken)
    )
      fail(403, "Invalid request origin or CSRF token.", "CSRF_INVALID");
  }
  /** Caller owns transaction, including any old-token revocation. */
  issue(userId: string | null): { session: Session; cookie: string } {
    const now = this.now();
    if (!userId && this.store.sessions.anonymousCount() >= 10_000)
      throw new ApiError(
        429,
        "Service is busy. Try again later.",
        "RATE_LIMITED",
      );
    const authGeneration = userId
      ? this.store.users.authGeneration(userId)
      : null;
    if (authGeneration === undefined)
      fail(401, "Account is no longer available.", "AUTH_REQUIRED");
    const token = secret();
    const tokenHash = hash(token);
    const lifetime = userId ? AUTH_LIFETIME : PREAUTH_LIFETIME;
    this.store.sessions.create({
      tokenHash,
      csrfToken: secret(),
      userId,
      authGeneration,
      authenticatedAt: userId ? now : null,
      createdAt: now,
      expiresAt: now + lifetime,
    });
    if (userId) this.store.sessions.keepNewest(userId, 10);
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
        csrfToken: existing?.csrfToken ?? "",
        user: existing ? profile(existing) : null,
      },
      cookie: undefined,
    };
  }
  initializeSession(request: Request, body: unknown) {
    object(body);
    if (this.session(request)) return this.getSession(request);
    this.store.quotas.consume("global:preauth", 240, MINUTE, this.now());
    const issued = this.store.transaction(() => this.issue(null));
    return {
      body: { enabled: true, csrfToken: issued.session.csrfToken, user: null },
      cookie: issued.cookie,
    };
  }
  ceremonyQuota(session: Session) {
    const quotas = this.store.quotas;
    quotas.consume(`ceremony:${session.tokenHash}`, 12, MINUTE, this.now());
    if (session.userId)
      quotas.consume(`auth-user:${session.userId}`, 20, MINUTE, this.now());
    quotas.consume(
      session.userId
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
    this.store.transaction(() => {
      this.requireActive(session, ceremony === "passkey");
      this.store.sessions.putChallenge({
        sessionHash: session.tokenHash,
        ceremony,
        challenge,
        candidateId: candidate,
        username: userName,
        expiresAt: this.now() + CHALLENGE_LIFETIME,
      });
    });
  }
  consume(session: Session, ceremony: Challenge["ceremony"]): Challenge {
    // Consume before inspecting ANY response field, even failed verification.
    const challenge = this.store.sessions.consumeChallenge(session.tokenHash);
    if (
      !challenge ||
      challenge.ceremony !== ceremony ||
      challenge.expiresAt <= this.now()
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
  async registrationOptions(session: Session, body: unknown, adding = false) {
    object(body, adding ? [] : ["username"]);
    this.ceremonyQuota(session);
    if (adding) {
      this.requireUser(session, true);
      if (this.store.users.credentialCount(session.userId!) >= MAX_PASSKEYS)
        fail(409, "At most five passkeys are allowed.", "PASSKEY_LIMIT");
    } else if (session.userId)
      fail(
        409,
        "Sign out before creating another account.",
        "ALREADY_SIGNED_IN",
      );
    const userName = adding ? session.username! : username(body.username);
    if (!adding && this.store.users.byUsername(userName))
      fail(409, "Username is unavailable.", "USERNAME_UNAVAILABLE");
    const id = adding ? session.userId! : randomUUID();
    const options = await generateRegistrationOptions({
      rpName: APP_NAME,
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
        ? this.store.users.credentialIds(id).map((key) => ({ id: key }))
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
    if (!adding && session.userId)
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
        expectedOrigin: allowedOrigins(this.config),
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
    return this.store.transaction(() => {
      this.requireActive(session);
      const id = challenge.candidateId!;
      if (
        adding &&
        (id !== session.userId ||
          this.store.users.credentialCount(id) >= MAX_PASSKEYS)
      )
        fail(409, "At most five passkeys are allowed.", "PASSKEY_LIMIT");
      if (this.store.users.credentialRegistered(info.credential.id))
        fail(409, "This passkey is already registered.", "PASSKEY_EXISTS");
      if (!adding) {
        if (this.store.users.byUsername(challenge.username!))
          fail(409, "Username is unavailable.", "USERNAME_UNAVAILABLE");
        this.store.users.create({
          id,
          username: challenge.username!,
          createdAt: this.now(),
        });
      }
      const transports = (info.credential.transports ?? [])
        .filter((item) => TRANSPORTS.has(item))
        .slice(0, 8);
      this.store.users.addCredential({
        id: randomUUID(),
        credentialId: info.credential.id,
        userId: id,
        publicKey: Buffer.from(info.credential.publicKey),
        counter: info.credential.counter,
        transports,
        label: keyLabel,
        deviceType: info.credentialDeviceType,
        backedUp: info.credentialBackedUp,
        createdAt: this.now(),
      });
      if (adding) return { body: { ok: true }, cookie: undefined };
      this.store.sessions.delete(session.tokenHash);
      const issued = this.issue(id);
      return {
        body: {
          user: profile(issued.session),
          csrfToken: issued.session.csrfToken,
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
    const key = this.store.users.findCredential(response.id as string);
    if (!key || (session.userId && session.userId !== key.userId))
      return fail(
        400,
        "Passkey verification failed. Sign out before changing accounts.",
        "PASSKEY_INVALID",
      );
    const userHandle = (response.response as Record<string, unknown>)
      .userHandle;
    if (
      typeof userHandle !== "string" ||
      userHandle !== Buffer.from(key.userId, "utf8").toString("base64url")
    )
      return fail(
        400,
        "Passkey user does not match this credential.",
        "PASSKEY_INVALID",
      );
    const generation = this.store.users.authGeneration(key.userId)!;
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
        expectedOrigin: allowedOrigins(this.config),
        expectedRPID: this.config.rpID,
        credential: {
          id: key.credentialId,
          publicKey: new Uint8Array(key.publicKey),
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
    return this.store.transaction(() => {
      this.requireActive(session);
      const current = this.store.users.findOwnedCredential(key.id, key.userId);
      if (
        !current ||
        this.store.users.authGeneration(key.userId) !== generation ||
        current.counter !== key.counter
      )
        fail(
          400,
          "Passkey changed during verification. Start again.",
          "PASSKEY_INVALID",
        );
      const info = verification.authenticationInfo;
      this.store.users.recordAuthentication(key.id, {
        counter: info.newCounter,
        deviceType: info.credentialDeviceType,
        backedUp: info.credentialBackedUp,
      });
      this.store.sessions.delete(session.tokenHash);
      const issued = this.issue(key.userId);
      return {
        body: {
          user: profile(issued.session),
          csrfToken: issued.session.csrfToken,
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
      passkeys: this.store.users.passkeys(user.userId),
    };
  }
  deletePasskey(session: Session, body: unknown) {
    object(body, ["id"]);
    const id = uuid(body.id);
    return this.store.transaction(() => {
      const user = this.requireUser(session, true);
      if (!this.store.users.findOwnedCredential(id, user.userId))
        fail(404, "Passkey not found.");
      if (this.store.users.credentialCount(user.userId) <= 1)
        fail(409, "You cannot remove your last passkey.", "LAST_PASSKEY");
      this.store.users.deleteCredential(id, user.userId);
      // Removing a compromised key also invalidates other devices and pending ceremonies.
      this.store.sessions.deleteForUser(user.userId, session.tokenHash);
      this.store.sessions.deleteChallenge(session.tokenHash);
      return { ok: true };
    });
  }
  logout(session: Session, body: unknown, all = false) {
    object(body);
    this.store.transaction(() => {
      if (all) {
        const user = this.requireUser(session, true);
        this.store.users.bumpAuthGeneration(user.userId);
        this.store.sessions.deleteForUser(user.userId);
      } else this.store.sessions.delete(session.tokenHash);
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
