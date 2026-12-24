import { randomUUID } from "node:crypto";
import type { BrowserContext, CDPSession, Page } from "@playwright/test";
import type { Profile, SocialSession } from "../../src/social-types";
import { expect, test as base } from "./test";

// These are public-surface integration tests, not an authentication bypass.
// Chromium generates credentials and signs assertions; the application must
// verify them and issue its ordinary HttpOnly session cookies. No DB access,
// fake authentication responses, test-only endpoints, or pre-generated tokens.
// Every actor has a separate cookie jar, authenticator and random username.
export type ApiResult<T> = {
  status: number;
  body: T;
  cacheControl: string | null;
};
export type AuthResult = { user: Profile; csrfToken: string };
export type Actor = {
  context: BrowserContext;
  page: Page;
  cdp: CDPSession;
  authenticatorId: string;
  session: SocialSession;
};
type MakeActor = (options?: {
  serviceWorkers?: "allow" | "block";
}) => Promise<Actor>;

export const test = base.extend<{ makeActor: MakeActor }>({
  makeActor: async ({ browser, browserName, baseURL, contextOptions }, use) => {
    expect(browserName, "Real passkey tests require Chromium CDP").toBe(
      "chromium",
    );
    const contexts: BrowserContext[] = [];
    await use(async (options) => {
      const context = await browser.newContext({
        ...contextOptions,
        baseURL,
        // Isolate backend tests from the PWA's offline navigation/cache logic.
        serviceWorkers: options?.serviceWorkers ?? "block",
      });
      contexts.push(context);
      const provider = await createPasskeyProvider(context);
      const result = await api<SocialSession>(provider.page, "session");
      let session = success(result);
      if (session.enabled && !session.csrfToken)
        session = success(
          await api<SocialSession>(provider.page, "session", "POST", {}),
        );
      expect(
        session.enabled,
        "Accounts must be enabled in E2E server config",
      ).toBe(true);
      expect(session.csrfToken).not.toBe("");
      expect(session.user).toBeNull();
      return { context, ...provider, session };
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
});

// Each page has its own CDP authenticator environment. Alternate providers
// share the actor's cookie jar, but never copy or discard each other's keys.
export async function createPasskeyProvider(
  context: BrowserContext,
  hasUserVerification = true,
): Promise<Pick<Actor, "page" | "cdp" | "authenticatorId">> {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const authenticatorId = await newAuthenticator(cdp, hasUserVerification);
  // GET is read-only. Initialize preauth explicitly in the actor/auth helpers,
  // while exercising the real same-origin navigator.credentials browser API.
  await page.goto("/api/social/session");
  return { page, cdp, authenticatorId };
}

export async function newAuthenticator(
  cdp: CDPSession,
  hasUserVerification = true,
) {
  const { authenticatorId } = await cdp.send(
    "WebAuthn.addVirtualAuthenticator",
    {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification,
        isUserVerified: hasUserVerification,
        automaticPresenceSimulation: true,
      },
    },
  );
  return authenticatorId;
}

export function username() {
  return `e2e_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

export async function api<T>(
  page: Page,
  path: string,
  method = "GET",
  body?: unknown,
  csrfToken?: string,
): Promise<ApiResult<T>> {
  return page.evaluate(
    async ({ path, method, body, csrfToken }) => {
      const response = await fetch(`/api/social/${path}`, {
        method,
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(csrfToken === undefined ? {} : { "x-csrf-token": csrfToken }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return {
        status: response.status,
        body: await response.json(),
        cacheControl: response.headers.get("cache-control"),
      };
    },
    { path, method, body, csrfToken },
  );
}

export function success<T>(result: ApiResult<T>): T {
  expect(result.status, JSON.stringify(result.body)).toBeGreaterThanOrEqual(
    200,
  );
  expect(result.status, JSON.stringify(result.body)).toBeLessThan(300);
  expect(result.cacheControl).toMatch(/\bno-store\b/);
  return result.body;
}

export function rejected(
  result: ApiResult<unknown>,
  allowed = [400, 401, 403, 404, 409],
) {
  expect(allowed, JSON.stringify(result.body)).toContain(result.status);
  expect(result.body).toEqual(
    expect.objectContaining({ error: expect.any(String) }),
  );
  expect(result.cacheControl).toMatch(/\bno-store\b/);
}

export function read<T>(actor: Actor, path: string) {
  return api<T>(actor.page, path);
}

export async function mutate<T>(
  actor: Actor,
  path: string,
  body: unknown,
  method = "POST",
) {
  if (
    method === "POST" &&
    (path === "register/options" || path === "login/options") &&
    !actor.session.csrfToken
  )
    actor.session = success(
      await api<SocialSession>(actor.page, "session", "POST", {}),
    );
  return api<T>(actor.page, path, method, body, actor.session.csrfToken);
}

export async function createCredential(
  actor: Actor,
  options: PublicKeyCredentialCreationOptionsJSON,
): Promise<RegistrationResponseJSON> {
  await actor.page.bringToFront();
  return actor.page.evaluate(async (options) => {
    const credential = (await navigator.credentials.create({
      publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
    })) as PublicKeyCredential | null;
    if (!credential) throw new Error("Browser did not create a passkey");
    return credential.toJSON() as RegistrationResponseJSON;
  }, options);
}

export async function getCredential(
  actor: Actor,
  options: PublicKeyCredentialRequestOptionsJSON,
): Promise<AuthenticationResponseJSON> {
  await actor.page.bringToFront();
  return actor.page.evaluate(async (options) => {
    const credential = (await navigator.credentials.get({
      publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
    })) as PublicKeyCredential | null;
    if (!credential)
      throw new Error("Browser did not sign a passkey assertion");
    return credential.toJSON() as AuthenticationResponseJSON;
  }, options);
}

export async function register(actor: Actor, name = username()) {
  const options = success(
    await mutate<PublicKeyCredentialCreationOptionsJSON>(
      actor,
      "register/options",
      { username: name },
    ),
  );
  expect(options.authenticatorSelection?.userVerification).toBe("required");
  expect(
    options.authenticatorSelection?.residentKey === "required" ||
      options.authenticatorSelection?.requireResidentKey === true,
  ).toBe(true);
  const response = await createCredential(actor, options);
  expect(
    Buffer.from(response.response.authenticatorData, "base64url")[32] & 0x04,
  ).toBe(0x04);
  const auth = success(
    await mutate<AuthResult>(actor, "register/verify", {
      response,
      label: "E2E resident passkey",
    }),
  );
  expect(auth.user.username).toBe(name);
  expect(auth.user.id).not.toBe("");
  expect(auth.csrfToken).not.toBe(actor.session.csrfToken);
  actor.session = { enabled: true, ...auth };
  return { user: auth.user, response };
}

export async function login(actor: Actor) {
  const options = success(
    await mutate<PublicKeyCredentialRequestOptionsJSON>(
      actor,
      "login/options",
      {},
    ),
  );
  expect(options.userVerification).toBe("required");
  expect(options.allowCredentials ?? []).toHaveLength(0);
  const response = await getCredential(actor, options);
  expect(
    Buffer.from(response.response.authenticatorData, "base64url")[32] & 0x04,
  ).toBe(0x04);
  const auth = success(
    await mutate<AuthResult>(actor, "login/verify", { response }),
  );
  actor.session = { enabled: true, ...auth };
  return { auth, response };
}

export async function logout(actor: Actor) {
  expect(success(await mutate(actor, "logout", {}))).toEqual({ ok: true });
  actor.session = success(await read<SocialSession>(actor, "session"));
  expect(actor.session.user).toBeNull();
}

export async function copyPasskeys(source: Actor, destination: Actor) {
  const { credentials } = await source.cdp.send("WebAuthn.getCredentials", {
    authenticatorId: source.authenticatorId,
  });
  expect(credentials.length).toBeGreaterThan(0);
  for (const credential of credentials) {
    expect(credential.isResidentCredential).toBe(true);
    expect(credential.rpId).toBe(new URL(source.page.url()).hostname);
    expect(credential.userHandle).toBeTruthy();
    await destination.cdp.send("WebAuthn.addCredential", {
      authenticatorId: destination.authenticatorId,
      credential,
    });
  }
}
