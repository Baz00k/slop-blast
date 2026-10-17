import { randomUUID } from "node:crypto";
import {
  expect,
  test as base,
  type BrowserContext,
  type CDPSession,
  type Page,
} from "@playwright/test";
import {
  BOARD_SIZE,
  RULES_VERSION,
  canPlace,
  newGame,
  placePiece,
  type GameState,
} from "../src/game/engine";
import { MAX_PROGRESS_MOVES } from "../src/game/progress";
import type {
  AccountRecords,
  CloudSave,
  PlayCheckpoint,
  FriendEntry,
  LeaderboardEntry,
  PasskeyEntry,
  Profile,
  RankedRun,
  ReplayMove,
  SaveSnapshot,
  SocialSession,
} from "../src/social-types";

// These are public-surface integration tests, not an authentication bypass.
// Chromium generates credentials and signs assertions; the application must
// verify them and issue its ordinary HttpOnly session cookies. No DB access,
// fake authentication responses, test-only endpoints, or pre-generated tokens.
// Automatic save UI and response-loss regressions live in automatic.spec.ts.
// Parent config must supply PUBLIC_ORIGIN, RP_ID and a clean DB path.
// Every actor has a separate cookie jar/authenticator; UUID usernames also make
// fullyParallel projects, retries and reruns independent of one another.
type ApiResult<T> = { status: number; body: T; cacheControl: string | null };
type AuthResult = { user: Profile; csrfToken: string };
type Actor = {
  context: BrowserContext;
  page: Page;
  cdp: CDPSession;
  authenticatorId: string;
  session: SocialSession;
};
type MakeActor = () => Promise<Actor>;

const test = base.extend<{ makeActor: MakeActor }>({
  makeActor: async ({ browser, browserName, baseURL, contextOptions }, use) => {
    expect(browserName, "Real passkey tests require Chromium CDP").toBe(
      "chromium",
    );
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext({
        ...contextOptions,
        baseURL,
        // Isolate backend tests from the PWA's offline navigation/cache logic.
        serviceWorkers: "block",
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
async function createPasskeyProvider(
  context: BrowserContext,
  hasUserVerification = true,
): Promise<Pick<Actor, "page" | "cdp" | "authenticatorId">> {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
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
  // GET is read-only. Initialize preauth explicitly in the actor/auth helpers,
  // while exercising the real same-origin navigator.credentials browser API.
  await page.goto("/api/social/session");
  return { page, cdp, authenticatorId };
}

function username() {
  return `e2e_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

async function api<T>(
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

function success<T>(result: ApiResult<T>): T {
  expect(result.status, JSON.stringify(result.body)).toBeGreaterThanOrEqual(
    200,
  );
  expect(result.status, JSON.stringify(result.body)).toBeLessThan(300);
  expect(result.cacheControl).toMatch(/\bno-store\b/);
  return result.body;
}

function rejected(
  result: ApiResult<unknown>,
  allowed = [400, 401, 403, 404, 409],
) {
  expect(allowed, JSON.stringify(result.body)).toContain(result.status);
  expect(result.body).toEqual(
    expect.objectContaining({ error: expect.any(String) }),
  );
  expect(result.cacheControl).toMatch(/\bno-store\b/);
}

function read<T>(actor: Actor, path: string) {
  return api<T>(actor.page, path);
}

async function mutate<T>(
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

async function createCredential(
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

async function getCredential(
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

async function register(actor: Actor, name = username()) {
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

async function login(actor: Actor) {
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

async function logout(actor: Actor) {
  expect(success(await mutate(actor, "logout", {}))).toEqual({ ok: true });
  actor.session = success(await read<SocialSession>(actor, "session"));
  expect(actor.session.user).toBeNull();
}

async function copyPasskeys(source: Actor, destination: Actor) {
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

function nextMove(state: GameState, avoid?: ReplayMove): ReplayMove {
  for (let index = 0; index < state.tray.length; index++) {
    const piece = state.tray[index];
    if (!piece) continue;
    for (let row = 0; row < BOARD_SIZE; row++) {
      for (let col = 0; col < BOARD_SIZE; col++) {
        if (
          canPlace(state.board, piece, row, col) &&
          !(avoid?.index === index && avoid.row === row && avoid.col === col)
        )
          return { index, row, col };
      }
    }
  }
  throw new Error("A nonterminal game must have a legal move");
}

function terminalReplay(seed: number) {
  let game = newGame(seed);
  const moves: ReplayMove[] = [];
  while (!game.over && moves.length < 2000) {
    const move = nextMove(game);
    const placed = placePiece(game, move.index, move.row, move.col);
    if (!placed) throw new Error("Replay generator produced an illegal move");
    game = placed.state;
    moves.push(move);
  }
  expect(
    game.over,
    "Legacy proof fixture must finish within its endpoint's replay bound",
  ).toBe(true);
  return { game, moves };
}

async function friends(actor: Actor) {
  return success(await read<{ friends: FriendEntry[] }>(actor, "friends"))
    .friends;
}

async function sendFriendRequest(sender: Actor, recipient: Actor) {
  expect(
    success(
      await mutate(sender, "friends", {
        username: recipient.session.user!.username,
      }),
    ),
  ).toEqual({ ok: true });
}

async function acceptFriendRequest(sender: Actor, recipient: Actor) {
  const incoming = (await friends(recipient)).find(
    (entry) => entry.user.id === sender.session.user!.id,
  );
  expect(incoming?.status).toBe("incoming");
  expect(
    success(await mutate(recipient, "friends/accept", { id: incoming!.id })),
  ).toEqual({ ok: true });
}

test("anonymous sessions can read public rankings but cannot read or mutate private account data", async ({
  makeActor,
}) => {
  const guest = await makeActor();
  for (const path of [
    "save",
    "save?mode=classic",
    "records",
    `play/checkpoint?runId=${randomUUID()}`,
    "passkeys",
    "friends",
    "leaderboard?mode=classic&scope=friends",
  ]) {
    rejected(await read(guest, path), [401]);
  }
  const privateWrites: [string, string, unknown][] = [
    [
      "PUT",
      "save",
      {
        revision: 0,
        mutationId: randomUUID(),
        snapshot: {
          version: 1,
          mode: "classic",
          game: newGame(9831),
        },
      },
    ],
    [
      "POST",
      "play/start",
      { clientRunId: randomUUID(), mode: "classic", seed: 9831 },
    ],
    [
      "POST",
      "play/progress",
      {
        runId: randomUUID(),
        revision: 0,
        mutationId: randomUUID(),
        moves: [{ index: 0, row: 0, col: 0 }],
      },
    ],
    ["POST", "runs", { mode: "classic" }],
    ["POST", "scores", { runId: randomUUID(), moves: [] }],
    ["POST", "friends", { username: username() }],
    ["POST", "friends/accept", { id: randomUUID() }],
    ["DELETE", "friends", { id: randomUUID() }],
    ["POST", "friends/block", { username: username() }],
    ["DELETE", "friends/block", { id: randomUUID() }],
  ];
  for (const [method, path, body] of privateWrites) {
    rejected(await mutate(guest, path, body, method), [401]);
  }
  const publicBoard = success(
    await read<{ entries: LeaderboardEntry[]; day: string | null }>(
      guest,
      "leaderboard?mode=classic&scope=global",
    ),
  );
  expect(Array.isArray(publicBoard.entries)).toBe(true);
  expect(publicBoard.day).toBeNull();
});

test("a resident passkey registers, persists, signs in after logout, and logout revokes its cookie", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  const { user } = await register(actor);
  expect(success(await read<SocialSession>(actor, "session")).user).toEqual(
    user,
  );
  const { passkeys } = success(
    await read<{ passkeys: PasskeyEntry[] }>(actor, "passkeys"),
  );
  expect(passkeys).toHaveLength(1);
  expect(passkeys[0].label).toBe("E2E resident passkey");
  await actor.page.reload();
  expect(success(await read<SocialSession>(actor, "session")).user).toEqual(
    user,
  );

  const oldCookies = await actor.context.cookies();
  const oldToken = actor.session.csrfToken;
  await logout(actor);
  rejected(await read(actor, "save"), [401]);
  // Replay the actual old browser cookie, not a fabricated session token.
  const stale = await makeActor();
  await stale.context.clearCookies();
  await stale.context.addCookies(oldCookies);
  rejected(await read(stale, "save"), [401]);
  rejected(
    await api(stale.page, "runs", "POST", { mode: "classic" }, oldToken),
  );

  const { auth, response } = await login(actor);
  expect(auth.user).toEqual(user);
  expect(response.response.userHandle).toBeTruthy();
  expect(auth.csrfToken).not.toBe(oldToken);
  rejected(
    await api(actor.page, "runs", "POST", { mode: "classic" }, oldToken),
    [403],
  );
  expect(success(await read<SocialSession>(actor, "session")).user).toEqual(
    user,
  );
});

test("stale session reads and late explicit bootstraps cannot overwrite a verified browser login", async ({
  makeActor,
}) => {
  for (const method of ["GET", "POST"] as const) {
    const actor = await makeActor();
    const oldCookies = await actor.context.cookies();
    const preauth = oldCookies.find((cookie) =>
      cookie.name.includes("preauth"),
    );
    expect(preauth).toBeTruthy();
    const path = `session?rotation-regression=${method}`;
    const pattern = `**/api/social/${path}`;
    let forward!: () => void;
    let deliver!: () => void;
    const forwardGate = new Promise<void>((resolve) => {
      forward = resolve;
    });
    const deliveryGate = new Promise<void>((resolve) => {
      deliver = resolve;
    });
    let capturedCookie: string | undefined;
    let forwarded: { status: number; cookies: string[] } | undefined;
    const routeErrors: string[] = [];
    await actor.page.route(pattern, async (route) => {
      try {
        // Capture the browser's genuine preauth request BEFORE registration,
        // then send those exact headers after verification revokes its token.
        const headers = await route.request().allHeaders();
        capturedCookie = headers.cookie;
        await forwardGate;
        const response = await route.fetch({ headers, timeout: 10_000 });
        forwarded = {
          status: response.status(),
          cookies: response
            .headersArray()
            .filter((header) => header.name.toLowerCase() === "set-cookie")
            .map((header) => header.value),
        };
        // Deliver the stale response last, through the browser's normal cookie
        // processing. Neither authentication nor Set-Cookie is synthesized.
        await deliveryGate;
        await route.fulfill({ response });
      } catch (error) {
        routeErrors.push(String(error));
        await route.abort().catch(() => {});
      }
    });
    const staleResponse = api<SocialSession>(
      actor.page,
      path,
      method,
      method === "POST" ? {} : undefined,
    );
    try {
      await expect
        .poll(() => capturedCookie)
        .toContain(`${preauth!.name}=${preauth!.value}`);
      const { user } = await register(actor);
      const authCsrf = actor.session.csrfToken;
      const authenticated = (await actor.context.cookies()).find((cookie) =>
        cookie.name.includes("session"),
      );
      expect(authenticated).toBeTruthy();
      forward();
      await expect.poll(() => forwarded?.status).toBe(200);
      expect(routeErrors).toEqual([]);
      if (method === "GET") expect(forwarded!.cookies).toEqual([]);
      else {
        expect(forwarded!.cookies).toHaveLength(1);
        expect(forwarded!.cookies[0]).toMatch(
          /^(?:__Host-slop-preauth|slop-preauth-local)=/,
        );
      }
      deliver();
      const stale = success(await staleResponse);
      expect(stale.user).toBeNull();
      if (method === "GET") expect(stale.csrfToken).toBe("");
      else expect(stale.csrfToken).not.toBe("");
      const current = success(await read<SocialSession>(actor, "session"));
      expect(current).toEqual({ enabled: true, user, csrfToken: authCsrf });
      const currentCookie = (await actor.context.cookies()).find(
        (cookie) => cookie.name === authenticated!.name,
      );
      expect(currentCookie).toEqual(authenticated);
      expect(
        success(await read<{ passkeys: PasskeyEntry[] }>(actor, "passkeys"))
          .passkeys,
      ).toHaveLength(1);
      expect(routeErrors).toEqual([]);
    } finally {
      forward();
      deliver();
      await staleResponse.catch(() => {});
      await actor.page.unroute(pattern);
    }
  }
});

test("CSRF tokens are session-bound and mutations require an exact trusted Origin", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  const other = await makeActor();
  await register(actor);
  rejected(await api(actor.page, "runs", "POST", { mode: "classic" }), [403]);
  rejected(
    await api(
      actor.page,
      "runs",
      "POST",
      { mode: "classic" },
      other.session.csrfToken,
    ),
    [403],
  );

  // Origin is a forbidden fetch header. Use the browser context's HTTP client
  // ONLY here to probe hostile/missing headers; it shares the genuine cookie.
  for (const origin of [
    undefined,
    "https://attacker.invalid",
    `https://${new URL(actor.page.url()).hostname}.attacker.invalid`,
  ]) {
    const response = await actor.context.request.post("/api/social/runs", {
      headers: {
        "x-csrf-token": actor.session.csrfToken,
        ...(origin ? { origin } : {}),
      },
      data: { mode: "classic" },
    });
    expect(response.status(), `Origin: ${origin ?? "<missing>"}`).toBe(403);
    expect(await response.json()).toEqual(
      expect.objectContaining({ error: expect.any(String) }),
    );
  }
  const run = success(
    await mutate<RankedRun>(actor, "runs", { mode: "classic" }),
  );
  expect(run.rulesVersion).toBe(RULES_VERSION);
});

test("registration and authentication challenges cannot cross sessions or be reused", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  const stranger = await makeActor();
  const options = success(
    await mutate<PublicKeyCredentialCreationOptionsJSON>(
      actor,
      "register/options",
      {
        username: username(),
      },
    ),
  );
  const response = await createCredential(actor, options);
  rejected(await mutate(stranger, "register/verify", { response }));
  expect(
    success(await read<SocialSession>(stranger, "session")).user,
  ).toBeNull();
  const auth = success(
    await mutate<AuthResult>(actor, "register/verify", { response }),
  );
  actor.session = { enabled: true, ...auth };
  rejected(await mutate(actor, "register/verify", { response }));
  await logout(actor);

  const request = success(
    await mutate<PublicKeyCredentialRequestOptionsJSON>(
      actor,
      "login/options",
      {},
    ),
  );
  const assertion = await getCredential(actor, request);
  rejected(await mutate(stranger, "login/verify", { response: assertion }));
  const signedIn = success(
    await mutate<AuthResult>(actor, "login/verify", { response: assertion }),
  );
  actor.session = { enabled: true, ...signedIn };
  expect(signedIn.user).toEqual(auth.user);
  rejected(await mutate(actor, "login/verify", { response: assertion }));
});

test("real assertion signatures, client origin, and userHandle are verified before issuing a session", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  const { user } = await register(actor);
  await logout(actor);

  for (const tamper of ["signature", "origin", "userHandle"] as const) {
    const options = success(
      await mutate<PublicKeyCredentialRequestOptionsJSON>(
        actor,
        "login/options",
        {},
      ),
    );
    const response = await getCredential(actor, options);
    if (tamper === "signature") {
      const signature = Buffer.from(response.response.signature, "base64url");
      signature[signature.length - 1] ^= 1;
      response.response.signature = signature.toString("base64url");
    } else if (tamper === "origin") {
      const data = JSON.parse(
        Buffer.from(response.response.clientDataJSON, "base64url").toString(
          "utf8",
        ),
      );
      data.origin = "https://attacker.invalid";
      response.response.clientDataJSON = Buffer.from(
        JSON.stringify(data),
      ).toString("base64url");
    } else {
      response.response.userHandle = Buffer.from(
        "not-this-passkey-owner",
      ).toString("base64url");
    }
    rejected(await mutate(actor, "login/verify", { response }));
    actor.session = success(await read<SocialSession>(actor, "session"));
    expect(actor.session.user, tamper).toBeNull();
  }
  expect((await login(actor)).auth.user).toEqual(user);
});

test("server-required UV cannot be bypassed by weakening browser registration options", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  const name = username();
  const options = success(
    await mutate<PublicKeyCredentialCreationOptionsJSON>(
      actor,
      "register/options",
      {
        username: name,
      },
    ),
  );
  expect(options.authenticatorSelection?.userVerification).toBe("required");
  const nonUVProvider: Actor = {
    ...actor,
    ...(await createPasskeyProvider(actor.context, false)),
  };
  // A UV-capable provider with verification failing correctly aborts in the
  // browser. Use a distinct provider with NO UV capability to get a genuine
  // non-UV attestation, keeping the challenge and resident-key requirements.
  const response = await createCredential(nonUVProvider, {
    ...options,
    authenticatorSelection: {
      ...options.authenticatorSelection,
      userVerification: "discouraged",
    },
  });
  const authenticatorData = Buffer.from(
    response.response.authenticatorData,
    "base64url",
  );
  expect(authenticatorData.length).toBeGreaterThan(32);
  expect(
    authenticatorData[32] & 0x04,
    "The browser actually returned UV=false",
  ).toBe(0);
  expect(authenticatorData[32] & 0x01, "User presence is genuine").toBe(0x01);
  const failure = await mutate<{ error: string; code: string }>(
    actor,
    "register/verify",
    { response },
  );
  rejected(failure, [400]);
  expect(failure.body.code).toBe("PASSKEY_INVALID");
  // A failed cryptographic verification consumes its one-use challenge too.
  rejected(await mutate(actor, "register/verify", { response }));
  actor.session = success(await read<SocialSession>(actor, "session"));
  expect(actor.session.user).toBeNull();
  // Rejected registration did not reserve a username or create an account.
  expect((await register(actor, name)).user.username).toBe(name);
});

test("a second real passkey can replace the first, but the last passkey cannot be removed", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  const { user, response: firstResponse } = await register(actor);
  const initial = success(
    await read<{ passkeys: PasskeyEntry[] }>(actor, "passkeys"),
  ).passkeys;
  rejected(await mutate(actor, "passkeys", { id: initial[0].id }, "DELETE"));
  const options = success(
    await mutate<PublicKeyCredentialCreationOptionsJSON>(
      actor,
      "passkeys/options",
      {},
    ),
  );
  expect(options.excludeCredentials?.length).toBeGreaterThan(0);
  const backupProvider: Actor = {
    ...actor,
    ...(await createPasskeyProvider(actor.context)),
  };
  const response = await createCredential(backupProvider, options);
  expect(response.id).not.toBe(firstResponse.id);
  expect(
    success(
      await mutate(actor, "passkeys/verify", { response, label: "Backup E2E" }),
    ),
  ).toEqual({ ok: true });
  const listed = success(
    await read<{ passkeys: PasskeyEntry[] }>(actor, "passkeys"),
  ).passkeys;
  expect(listed).toHaveLength(2);
  const backup = listed.find((entry) => entry.label === "Backup E2E");
  expect(backup).toBeTruthy();
  expect(
    success(await mutate(actor, "passkeys", { id: initial[0].id }, "DELETE")),
  ).toEqual({ ok: true });
  rejected(await mutate(actor, "passkeys", { id: backup!.id }, "DELETE"));
  // Both providers retain their distinct credentials. Removing a server key
  // must revoke it, not merely hide it by deleting it from the authenticator.
  for (const [provider, expectedId] of [
    [actor, firstResponse.id],
    [backupProvider, response.id],
  ] as const) {
    const { credentials } = await provider.cdp.send("WebAuthn.getCredentials", {
      authenticatorId: provider.authenticatorId,
    });
    expect(credentials).toHaveLength(1);
    expect(
      Buffer.from(credentials[0].credentialId, "base64").toString("base64url"),
    ).toBe(expectedId);
  }
  await logout(actor);
  const loginOptions = success(
    await mutate<PublicKeyCredentialRequestOptionsJSON>(
      actor,
      "login/options",
      {},
    ),
  );
  const revokedAssertion = await getCredential(actor, loginOptions);
  expect(revokedAssertion.id).toBe(firstResponse.id);
  rejected(
    await mutate(actor, "login/verify", { response: revokedAssertion }),
    [400],
  );
  backupProvider.session = success(
    await read<SocialSession>(backupProvider, "session"),
  );
  expect(backupProvider.session.user).toBeNull();
  const signedIn = await login(backupProvider);
  expect(signedIn.response.id).toBe(response.id);
  expect(signedIn.auth.user).toEqual(user);
});

test("cross-device passkey login restores only its owner's cloud save with CAS and idempotent writes", async ({
  makeActor,
}) => {
  const first = await makeActor();
  const restored = await makeActor();
  const outsider = await makeActor();
  const { user } = await register(first);
  await register(outsider);
  expect(success(await read<CloudSave>(first, "save"))).toMatchObject({
    revision: 0,
    snapshot: null,
  });
  const game = newGame(219781);
  const move = nextMove(game);
  const progressed = placePiece(game, move.index, move.row, move.col)!.state;
  const snapshot: SaveSnapshot = {
    version: 1,
    mode: "classic",
    game: progressed,
  };
  const mutation = { revision: 0, mutationId: randomUUID(), snapshot };
  const saved = success(
    await mutate<CloudSave>(first, "save", mutation, "PUT"),
  );
  expect(saved).toMatchObject({ revision: 1, snapshot });
  expect(saved.updatedAt).toEqual(expect.any(Number));
  expect(
    success(await mutate<CloudSave>(first, "save", mutation, "PUT")),
  ).toEqual(saved);

  await copyPasskeys(first, restored);
  expect((await login(restored)).auth.user).toEqual(user);
  expect(success(await read<CloudSave>(restored, "save"))).toEqual(saved);
  expect(success(await read<CloudSave>(outsider, "save"))).toMatchObject({
    revision: 0,
    snapshot: null,
  });

  const conflict = await mutate<{ error: string; code: string }>(
    restored,
    "save",
    {
      revision: 0,
      mutationId: randomUUID(),
      snapshot: { version: 1, mode: "classic", game: newGame(301) },
    },
    "PUT",
  );
  rejected(conflict, [409]);
  expect(conflict.body.code).toBe("SAVE_CONFLICT");
  rejected(
    await mutate(
      first,
      "save",
      {
        ...mutation,
        snapshot: { version: 1, mode: "classic", game: newGame(302) },
      },
      "PUT",
    ),
  );
  expect(success(await read<CloudSave>(first, "save"))).toEqual(saved);

  const updated = success(
    await mutate<CloudSave>(
      restored,
      "save",
      {
        revision: saved.revision,
        mutationId: randomUUID(),
        snapshot: { version: 1, mode: "classic", game: newGame(303) },
      },
      "PUT",
    ),
  );
  expect(updated.revision).toBe(2);
  expect(success(await read<CloudSave>(first, "save"))).toEqual(updated);
  expect(success(await read<CloudSave>(outsider, "save"))).toMatchObject({
    revision: 0,
    snapshot: null,
  });
});

test("logout-all revokes independently authenticated devices without deleting cloud data", async ({
  makeActor,
}) => {
  const first = await makeActor();
  const second = await makeActor();
  await register(first);
  const snapshot: SaveSnapshot = {
    version: 1,
    mode: "classic",
    game: newGame(772),
  };
  const saved = success(
    await mutate<CloudSave>(
      first,
      "save",
      {
        revision: 0,
        mutationId: randomUUID(),
        snapshot,
      },
      "PUT",
    ),
  );
  await copyPasskeys(first, second);
  await login(second);
  expect(success(await mutate(first, "logout-all", {}))).toEqual({ ok: true });
  rejected(await read(first, "save"), [401]);
  rejected(await read(second, "save"), [401]);
  second.session = success(await read<SocialSession>(second, "session"));
  await login(second);
  expect(success(await read<CloudSave>(second, "save"))).toEqual(saved);
});

test("friend requests require explicit incoming acceptance, support removal, and respect private blocking", async ({
  makeActor,
}) => {
  const alice = await makeActor();
  const bob = await makeActor();
  const outsider = await makeActor();
  await register(alice);
  await register(bob);
  await register(outsider);
  rejected(
    await mutate(alice, "friends", { username: alice.session.user!.username }),
  );
  await sendFriendRequest(alice, bob);
  const outgoing = (await friends(alice))[0];
  expect(outgoing).toMatchObject({
    status: "outgoing",
    user: bob.session.user,
  });
  // Outgoing requests cannot be accepted by their sender or a third party.
  rejected(await mutate(alice, "friends/accept", { id: outgoing.id }));
  rejected(await mutate(outsider, "friends/accept", { id: outgoing.id }));
  rejected(await mutate(outsider, "friends", { id: outgoing.id }, "DELETE"));
  // An opposite request must not turn either side into accepted friends.
  const opposite = await mutate(bob, "friends", {
    username: alice.session.user!.username,
  });
  if (opposite.status < 300) success(opposite);
  else rejected(opposite, [400, 409]);
  expect((await friends(alice))[0].status).toBe("outgoing");
  expect((await friends(bob))[0].status).toBe("incoming");
  await acceptFriendRequest(alice, bob);
  expect((await friends(alice))[0].status).toBe("accepted");
  expect((await friends(bob))[0].status).toBe("accepted");
  expect(
    success(await mutate(alice, "friends", { id: outgoing.id }, "DELETE")),
  ).toEqual({ ok: true });
  expect(await friends(alice)).toEqual([]);
  expect(await friends(bob)).toEqual([]);

  await sendFriendRequest(alice, bob);
  await acceptFriendRequest(alice, bob);
  expect(
    success(
      await mutate(bob, "friends/block", {
        username: alice.session.user!.username,
      }),
    ),
  ).toEqual({ ok: true });
  const blocked = (await friends(bob)).find(
    (entry) => entry.user.id === alice.session.user!.id,
  );
  expect(blocked?.status).toBe("blocked");
  expect(await friends(alice)).toEqual([]);
  rejected(
    await mutate(alice, "friends", { username: bob.session.user!.username }),
  );
  rejected(
    await mutate(outsider, "friends/block", { id: blocked!.id }, "DELETE"),
  );
  expect(
    success(await mutate(bob, "friends/block", { id: blocked!.id }, "DELETE")),
  ).toEqual({ ok: true });
  await sendFriendRequest(alice, bob);
  expect((await friends(bob))[0].status).toBe("incoming");
});

test("ranked runs reject illegal, incomplete, foreign, and fabricated proofs without trusting cloud scores", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  const outsider = await makeActor();
  await register(actor);
  await register(outsider);
  const run = success(
    await mutate<RankedRun>(actor, "runs", { mode: "classic" }),
  );
  expect(run).toMatchObject({
    mode: "classic",
    rulesVersion: RULES_VERSION,
    seed: expect.any(Number),
  });
  rejected(await mutate(actor, "runs", { mode: "challenge" }));
  rejected(await mutate(actor, "scores", { runId: run.id, moves: [] }));
  rejected(
    await mutate(actor, "scores", {
      runId: run.id,
      moves: [{ index: 0, row: 7, col: 8 }],
    }),
  );
  const move = nextMove(newGame(run.seed));
  rejected(
    await mutate(actor, "scores", { runId: run.id, moves: [move, move] }),
  );
  const proof = terminalReplay(run.seed);
  rejected(
    await mutate(outsider, "scores", { runId: run.id, moves: proof.moves }),
  );
  rejected(
    await mutate(actor, "scores", { runId: randomUUID(), moves: proof.moves }),
  );
  rejected(
    await mutate(
      actor,
      "save",
      {
        revision: 0,
        mutationId: randomUUID(),
        snapshot: {
          version: 1,
          mode: "classic",
          game: {
            ...newGame(run.seed),
            board: [["not-a-cell"]],
            score: 999999999,
          },
        },
      },
      "PUT",
    ),
  );
  const entries = success(
    await read<{ entries: LeaderboardEntry[] }>(
      actor,
      "leaderboard?mode=classic&scope=friends",
    ),
  ).entries;
  expect(
    entries.some((entry) => entry.user.id === actor.session.user!.id),
  ).toBe(false);
  // Failed submissions must not consume an otherwise valid issued run.
  expect(
    success(
      await mutate(actor, "scores", { runId: run.id, moves: proof.moves }),
    ),
  ).toEqual({ ok: true, score: proof.game.score });
});

test("legal terminal replays determine immutable scores and accepted-friend leaderboard visibility", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  const friend = await makeActor();
  const guest = await makeActor();
  await register(actor);
  await register(friend);
  const run = success(
    await mutate<RankedRun>(actor, "runs", { mode: "classic" }),
  );
  const proof = terminalReplay(run.seed);
  const submission = { runId: run.id, moves: proof.moves };
  const accepted = success(await mutate(actor, "scores", submission));
  expect(accepted).toEqual({ ok: true, score: proof.game.score });
  expect(success(await mutate(actor, "scores", submission))).toEqual(accepted);
  rejected(
    await mutate(actor, "scores", {
      runId: run.id,
      moves: [...proof.moves, proof.moves[0]],
    }),
  );

  const path = "leaderboard?mode=classic&scope=friends";
  const own = success(
    await read<{ entries: LeaderboardEntry[] }>(actor, path),
  ).entries;
  expect(
    own.filter((entry) => entry.user.id === actor.session.user!.id),
  ).toHaveLength(1);
  expect(
    own.find((entry) => entry.user.id === actor.session.user!.id),
  ).toMatchObject({
    user: actor.session.user,
    score: proof.game.score,
    lines: proof.game.lines,
    moves: proof.game.moves,
  });
  expect(
    success(await read<{ entries: LeaderboardEntry[] }>(friend, path)).entries,
  ).toEqual([]);
  rejected(await read(guest, path), [401]);
  const global = success(
    await read<{ entries: LeaderboardEntry[] }>(
      guest,
      "leaderboard?mode=classic&scope=global",
    ),
  );
  expect(global.entries.length).toBeLessThanOrEqual(50);
  for (let index = 1; index < global.entries.length; index++) {
    expect(global.entries[index - 1].score).toBeGreaterThanOrEqual(
      global.entries[index].score,
    );
  }
  await sendFriendRequest(actor, friend);
  expect(
    success(await read<{ entries: LeaderboardEntry[] }>(friend, path)).entries,
  ).toEqual([]);
  await acceptFriendRequest(actor, friend);
  expect(
    success(await read<{ entries: LeaderboardEntry[] }>(friend, path)).entries,
  ).toContainEqual(
    expect.objectContaining({
      user: actor.session.user,
      score: proof.game.score,
    }),
  );
  success(
    await mutate(friend, "friends/block", {
      username: actor.session.user!.username,
    }),
  );
  expect(
    success(await read<{ entries: LeaderboardEntry[] }>(friend, path)).entries,
  ).toEqual([]);
});

test("daily runs use the UTC seed and verified terminal scores stay in the daily board", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  await register(actor);
  const before = new Date().toISOString().slice(0, 10);
  const run = success(
    await mutate<RankedRun>(actor, "runs", { mode: "daily" }),
  );
  const after = new Date().toISOString().slice(0, 10);
  const possibleSeeds = [before, after].map((day) =>
    Number(day.replaceAll("-", "")),
  );
  expect(run).toMatchObject({ mode: "daily", rulesVersion: RULES_VERSION });
  expect(possibleSeeds).toContain(run.seed);
  const proof = terminalReplay(run.seed);
  expect(
    success(
      await mutate(actor, "scores", { runId: run.id, moves: proof.moves }),
    ),
  ).toEqual({ ok: true, score: proof.game.score });
  const daily = success(
    await read<{ entries: LeaderboardEntry[]; day: string | null }>(
      actor,
      "leaderboard?mode=daily&scope=friends",
    ),
  );
  const current = new Date().toISOString().slice(0, 10);
  // An actual UTC rollover is allowed: old-day submissions must not leak into
  // the new day's board. Avoid a midnight-dependent E2E flake.
  expect(daily.day).toMatch(/^\d{4}-?\d{2}-?\d{2}$/);
  expect(
    [before, after, current].map((day) => day.replaceAll("-", "")),
  ).toContain(daily.day!.replaceAll("-", ""));
  const runDay = String(run.seed);
  const boardDay = daily.day!.replaceAll("-", "");
  if (boardDay === runDay) {
    expect(daily.entries).toContainEqual(
      expect.objectContaining({
        user: actor.session.user,
        score: proof.game.score,
        lines: proof.game.lines,
        moves: proof.game.moves,
      }),
    );
  } else {
    expect(daily.entries).toEqual([]);
  }
  expect(
    success(
      await read<{ entries: LeaderboardEntry[] }>(
        actor,
        "leaderboard?mode=classic&scope=friends",
      ),
    ).entries,
  ).toEqual([]);
});

test("ordinary play starts idempotently from its local seed and exposes only the owner's checkpoint", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  const outsider = await makeActor();
  await register(actor);
  await register(outsider);
  const request = {
    clientRunId: randomUUID(),
    mode: "classic",
    seed: 219781,
    rulesVersion: RULES_VERSION,
  };
  rejected(await api(actor.page, "play/start", "POST", request), [403]);
  rejected(
    await api(
      actor.page,
      "play/start",
      "POST",
      request,
      outsider.session.csrfToken,
    ),
    [403],
  );
  const started = success(
    await mutate<PlayCheckpoint>(actor, "play/start", request),
  );
  expect(started).toEqual({
    runId: expect.any(String),
    clientRunId: request.clientRunId,
    mode: "classic",
    seed: request.seed,
    revision: 0,
    state: newGame(request.seed),
    completed: false,
  });
  // Clients from before rules 4 omit the version and keep their dealer.
  expect(
    success(
      await mutate<PlayCheckpoint>(actor, "play/start", {
        clientRunId: randomUUID(),
        mode: "classic",
        seed: request.seed,
      }),
    ).state,
  ).toEqual(newGame(request.seed, 3));
  expect(
    success(await mutate<PlayCheckpoint>(actor, "play/start", request)),
  ).toEqual(started);
  expect(
    success(
      await read<PlayCheckpoint>(
        actor,
        `play/checkpoint?runId=${started.runId}`,
      ),
    ),
  ).toEqual(started);
  rejected(
    await read(outsider, `play/checkpoint?runId=${started.runId}`),
    [404],
  );
  rejected(
    await mutate(actor, "play/start", { ...request, seed: request.seed + 1 }),
    [409],
  );
  rejected(
    await mutate(actor, "play/start", { ...request, mode: "daily" }),
    [409],
  );
  for (const invalid of [
    { ...request, clientRunId: randomUUID(), mode: "challenge" },
    { ...request, clientRunId: randomUUID(), seed: -1 },
    { ...request, clientRunId: randomUUID(), seed: 0x1_0000_0000 },
    { ...request, clientRunId: randomUUID(), state: newGame(request.seed) },
    { ...request, clientRunId: randomUUID(), score: 999999 },
  ])
    rejected(await mutate(actor, "play/start", invalid), [400]);
  // The same local UUID is not a cross-account capability or global lock.
  const independent = success(
    await mutate<PlayCheckpoint>(outsider, "play/start", request),
  );
  expect(independent.runId).not.toBe(started.runId);
  expect(independent.state).toEqual(started.state);
});

test("incremental progress verifies bounded batches, exact retries and revision CAS without trusting a client board", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  const outsider = await makeActor();
  await register(actor);
  await register(outsider);
  const startBody = {
    clientRunId: randomUUID(),
    mode: "classic",
    seed: 219781,
  };
  const started = success(
    await mutate<PlayCheckpoint>(actor, "play/start", startBody),
  );
  const firstMove = nextMove(started.state);
  const progress = {
    runId: started.runId,
    revision: 0,
    mutationId: randomUUID(),
    moves: [firstMove],
  };
  const expected = placePiece(
    started.state,
    firstMove.index,
    firstMove.row,
    firstMove.col,
  )!.state;
  rejected(await mutate(outsider, "play/progress", progress), [404]);
  rejected(await api(actor.page, "play/progress", "POST", progress), [403]);
  for (const invalid of [
    { ...progress, moves: [] },
    {
      ...progress,
      moves: Array.from({ length: MAX_PROGRESS_MOVES + 1 }, () => firstMove),
    },
    { ...progress, moves: [{ index: 0, row: 8, col: 0 }] },
    { ...progress, revision: -1 },
    { ...progress, state: expected },
    { ...progress, score: 999999 },
  ])
    rejected(await mutate(actor, "play/progress", invalid), [400]);
  expect(
    success(
      await read<PlayCheckpoint>(
        actor,
        `play/checkpoint?runId=${started.runId}`,
      ),
    ),
  ).toEqual(started);
  const acknowledged = success(
    await mutate<PlayCheckpoint>(actor, "play/progress", progress),
  );
  expect(acknowledged).toEqual({ ...started, revision: 1, state: expected });
  const secondMove = nextMove(expected);
  const second = success(
    await mutate<PlayCheckpoint>(actor, "play/progress", {
      runId: started.runId,
      revision: 1,
      mutationId: randomUUID(),
      moves: [secondMove],
    }),
  );
  expect(second).toEqual({
    ...started,
    revision: 2,
    state: placePiece(
      expected,
      secondMove.index,
      secondMove.row,
      secondMove.col,
    )!.state,
  });
  // A lost response must replay its immutable acknowledgement, even after a
  // later packet advances the checkpoint. It must not advance it a third time.
  expect(
    success(await mutate<PlayCheckpoint>(actor, "play/progress", progress)),
  ).toEqual(acknowledged);
  const stale = await mutate<{ code: string }>(actor, "play/progress", {
    ...progress,
    mutationId: randomUUID(),
  });
  rejected(stale, [409]);
  expect(stale.body.code).toBe("PLAY_CONFLICT");
  rejected(
    await mutate(actor, "play/progress", { ...progress, revision: 1 }),
    [409],
  );
  expect(
    success(
      await read<PlayCheckpoint>(
        actor,
        `play/checkpoint?runId=${started.runId}`,
      ),
    ),
  ).toEqual(second);
  expect(
    success(await mutate<PlayCheckpoint>(actor, "play/start", startBody)),
  ).toEqual(second);
  expect(success(await read<AccountRecords>(actor, "records"))).toEqual({
    best: 0,
    games: 0,
    lines: 0,
    combo: 0,
  });
});

test("a terminal progress acknowledgement automatically ranks once and derives account records from verified play", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  await register(actor);
  const seed = 219781;
  const started = success(
    await mutate<PlayCheckpoint>(actor, "play/start", {
      clientRunId: randomUUID(),
      mode: "classic",
      seed,
      rulesVersion: RULES_VERSION,
    }),
  );
  const replay = terminalReplay(seed);
  let checkpoint = started;
  let finalPacket:
    | {
        runId: string;
        revision: number;
        mutationId: string;
        moves: ReplayMove[];
      }
    | undefined;
  for (
    let offset = 0;
    offset < replay.moves.length;
    offset += MAX_PROGRESS_MOVES
  ) {
    const packet = {
      runId: started.runId,
      revision: checkpoint.revision,
      mutationId: randomUUID(),
      moves: replay.moves.slice(offset, offset + MAX_PROGRESS_MOVES),
    };
    checkpoint = success(
      await mutate<PlayCheckpoint>(actor, "play/progress", packet),
    );
    finalPacket = packet;
  }
  expect(checkpoint).toMatchObject({ completed: true, state: replay.game });
  const records = {
    best: replay.game.score,
    games: 1,
    lines: replay.game.lines,
    combo: replay.game.bestCombo,
  };
  expect(success(await read<AccountRecords>(actor, "records"))).toEqual(
    records,
  );
  expect(
    success(
      await read<{ entries: LeaderboardEntry[] }>(
        actor,
        "leaderboard?mode=classic&scope=friends",
      ),
    ).entries,
  ).toEqual([
    expect.objectContaining({
      user: actor.session.user,
      score: replay.game.score,
      lines: replay.game.lines,
      moves: replay.game.moves,
    }),
  ]);
  expect(
    success(await mutate<PlayCheckpoint>(actor, "play/progress", finalPacket!)),
  ).toEqual(checkpoint);
  rejected(
    await mutate(actor, "play/progress", {
      ...finalPacket!,
      revision: checkpoint.revision,
      mutationId: randomUUID(),
    }),
    [409],
  );
  expect(success(await read<AccountRecords>(actor, "records"))).toEqual(
    records,
  );
  expect(
    success(
      await read<PlayCheckpoint>(
        actor,
        `play/checkpoint?runId=${started.runId}`,
      ),
    ),
  ).toEqual(checkpoint);
});

test("Classic, Daily and challenge cloud games keep independent revisions while legacy reads return the last active slot", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  await register(actor);
  for (const mode of ["classic", "daily", "challenge"] as const) {
    expect(success(await read<CloudSave>(actor, `save?mode=${mode}`))).toEqual({
      revision: 0,
      snapshot: null,
      updatedAt: null,
    });
  }
  const saved = new Map<string, CloudSave>();
  for (const [mode, seed] of [
    ["classic", 301],
    ["daily", 20261016],
    ["challenge", 711],
  ] as const) {
    const snapshot: SaveSnapshot = { version: 1, mode, game: newGame(seed) };
    const result = success(
      await mutate<CloudSave>(
        actor,
        `save?mode=${mode}`,
        { revision: 0, mutationId: randomUUID(), snapshot },
        "PUT",
      ),
    );
    expect(result).toMatchObject({ revision: 1, snapshot });
    saved.set(mode, result);
    expect(success(await read<CloudSave>(actor, "save"))).toEqual(result);
  }
  for (const [mode, result] of saved)
    expect(success(await read<CloudSave>(actor, `save?mode=${mode}`))).toEqual(
      result,
    );
  const snapshot: SaveSnapshot = {
    version: 1,
    mode: "classic",
    game: newGame(302),
  };
  const updated = success(
    await mutate<CloudSave>(
      actor,
      "save?mode=classic",
      { revision: 1, mutationId: randomUUID(), snapshot },
      "PUT",
    ),
  );
  expect(updated).toMatchObject({ revision: 2, snapshot });
  expect(success(await read<CloudSave>(actor, "save?mode=daily"))).toEqual(
    saved.get("daily"),
  );
  expect(success(await read<CloudSave>(actor, "save?mode=challenge"))).toEqual(
    saved.get("challenge"),
  );
});
