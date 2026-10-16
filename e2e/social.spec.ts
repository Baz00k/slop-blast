import { randomUUID } from "node:crypto";
import {
  expect,
  test as base,
  type BrowserContext,
  type CDPSession,
  type Page,
  type Request,
  type Route,
} from "@playwright/test";
import {
  BOARD_SIZE,
  canPlace,
  newGame,
  placePiece,
  type GameState,
} from "../src/game/engine";
import type {
  CloudSave,
  FriendEntry,
  LeaderboardEntry,
  PasskeyEntry,
  Profile,
  RankedRun,
  ReplayMove,
  RunProof,
  SaveSnapshot,
  SocialSession,
} from "../src/social-types";

// These are public-surface integration tests, not an authentication bypass.
// Chromium generates credentials and signs assertions; the application must
// verify them and issue its ordinary HttpOnly session cookies. No DB access,
// fake authentication responses, test-only endpoints, or pre-generated tokens.
// The response-loss regression delays only a genuine, already-committed save.
// Parent config must supply SLOP_PUBLIC_ORIGIN, SLOP_RP_ID and a clean DB path.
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
    "Legal replay must finish within the server's replay bound",
  ).toBe(true);
  return { game, moves };
}

const classicKey = "slop:alpha3:game:classic";

async function localGame(page: Page): Promise<GameState | null> {
  return page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
    classicKey,
  );
}

async function openGame(actor: Actor, game: GameState) {
  // Only guest game data is seeded. Authentication still comes exclusively
  // from genuine verified WebAuthn ceremonies and the server's cookies.
  await actor.page.evaluate(
    ({ key, game }) => localStorage.setItem(key, JSON.stringify(game)),
    {
      key: classicKey,
      game,
    },
  );
  await actor.page.goto("/");
  await expect(actor.page.getByRole("grid")).toBeVisible();
  await expect.poll(() => localGame(actor.page)).toEqual(game);
}

async function playGameMove(
  page: Page,
  before: GameState,
  move = nextMove(before),
) {
  const piece = page.getByRole("button", {
    name: new RegExp(`^Piece ${move.index + 1},`),
  });
  await piece.click();
  await expect(piece).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("gridcell", {
      // Sparse pieces can legally anchor over an occupied cell when their
      // top-left shape cell is empty; only filled shape cells must fit.
      name: `Row ${move.row + 1}, column ${move.col + 1}, ${before.board[move.row][move.col] ? "occupied" : "empty"}`,
      exact: true,
    })
    .click();
  const next = placePiece(before, move.index, move.row, move.col)!.state;
  await expect.poll(() => localGame(page)).toEqual(next);
  await expect(page.locator(".current-score strong")).toHaveAccessibleName(
    `Score ${next.score}`,
  );
  return next;
}

async function assertNoStoredSecrets(actor: Actor) {
  const session = success(await read<SocialSession>(actor, "session"));
  const stored = await actor.page.evaluate(() =>
    JSON.stringify({ ...localStorage, ...sessionStorage }),
  );
  expect(stored).not.toContain(session.csrfToken);
  const cookies = await actor.context.cookies();
  const authCookies = cookies.filter((cookie) => cookie.httpOnly);
  expect(authCookies.length).toBeGreaterThan(0);
  for (const cookie of authCookies) expect(stored).not.toContain(cookie.value);
  const cacheEntries = await actor.page.evaluate(async () => {
    const entries: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      entries.push(...(await cache.keys()).map((request) => request.url));
    }
    return entries;
  });
  expect(
    cacheEntries.filter((url) =>
      new URL(url).pathname.startsWith("/api/social/"),
    ),
  ).toEqual([]);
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
  expect(run.rulesVersion).toBe(3);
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
    rulesVersion: 3,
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
  expect(run).toMatchObject({ mode: "daily", rulesVersion: 3 });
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

// Keep UI interactions semantic: the Account entry point and dialog controls
// must remain keyboard/screen-reader accessible on both configured viewports.
async function openAccount(actor: Actor) {
  await actor.page
    .getByRole("button", {
      name: "Account, friends and leaderboard",
      exact: true,
    })
    .click();
  const dialog = actor.page.getByRole("dialog");
  await expect(dialog).toHaveCount(1);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function accountView(actor: Actor, name: RegExp) {
  const dialog = actor.page.getByRole("dialog");
  await dialog
    .getByRole("navigation", { name: "Account sections" })
    .getByRole("button", { name })
    .click();
  return dialog;
}

async function closeAccount(actor: Actor) {
  await actor.page
    .getByRole("button", { name: "Close dialog", exact: true })
    .click();
  await expect(actor.page.getByRole("dialog")).toHaveCount(0);
}

async function registerThroughUI(actor: Actor, name: string) {
  const dialog = actor.page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: /username/i }).fill(name);
  await dialog
    .getByRole("button", { name: "Create account with a passkey", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        success(await read<SocialSession>(actor, "session")).user?.username,
    )
    .toBe(name);
  await expect(
    dialog.getByRole("button", {
      name: "Sign out on this device",
      exact: true,
    }),
  ).toBeVisible();
  actor.session = success(await read<SocialSession>(actor, "session"));
  await assertNoStoredSecrets(actor);
}

function isSaveWrite(request: { method(): string; url(): string }) {
  return (
    request.method() === "PUT" &&
    new URL(request.url()).pathname === "/api/social/save"
  );
}

async function noImplicitUpload(page: Page, action: () => Promise<void>) {
  const writes: string[] = [];
  const record = (request: { method(): string; url(): string }) => {
    if (isSaveWrite(request)) writes.push(request.url());
  };
  page.on("request", record);
  try {
    await action();
    // A negative network assertion must cover more than the 900ms autosave
    // debounce, not just inspect the revision immediately after sign-in.
    await page.waitForRequest(isSaveWrite, { timeout: 1600 }).then(
      () => undefined,
      (error: unknown) => {
        if (!(error instanceof Error) || error.name !== "TimeoutError")
          throw error;
      },
    );
    expect(
      writes,
      "No cloud PUT is allowed before this user's explicit choice",
    ).toEqual([]);
  } finally {
    page.off("request", record);
  }
}

async function cloudOwnership(actor: Actor) {
  return actor.page.evaluate(
    ({ owner, bindingKey }) => ({
      binding: JSON.parse(localStorage.getItem(bindingKey) ?? "null") as {
        owner: string;
        writer: string;
        seed: number;
      } | null,
      consent: JSON.parse(
        localStorage.getItem(`slop:social:v1:consent:${owner}`) ?? "null",
      ) as boolean | null,
    }),
    {
      owner: actor.session.user!.id,
      bindingKey: "slop:social:v1:binding:classic",
    },
  );
}

async function chooseDeviceCloud(actor: Actor, game: GameState) {
  const dialog = await accountView(actor, /^cloud\b/i);
  await dialog
    .getByRole("button", { name: "Refresh cloud copy", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Use this device's game", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Confirm upload this game", exact: true })
    .click();
  await expect
    .poll(async () => success(await read<CloudSave>(actor, "save")))
    .toMatchObject({ revision: 1, snapshot: { game } });
  await expectCloudSaved(actor);
  const ownership = await cloudOwnership(actor);
  expect(ownership).toEqual({
    binding: {
      owner: actor.session.user!.id,
      writer: expect.any(String),
      seed: game.seed,
    },
    consent: true,
  });
  return ownership;
}

async function expectCloudSaved(actor: Actor) {
  const dialog = actor.page.getByRole("dialog");
  await expect(
    dialog.getByRole("status").filter({
      hasText: "Cloud saving is on. Your game is saved.",
    }),
  ).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
}

async function reverifyThroughUI(actor: Actor) {
  const previous = success(await read<SocialSession>(actor, "session"));
  await actor.page.bringToFront();
  const dialog = await accountView(actor, /^(?:profile|account)$/i);
  const verified = actor.page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/social/login/verify",
  );
  // The click is the user gesture for the real discoverable-passkey picker.
  await dialog
    .getByRole("button", { name: "Verify my passkey again", exact: true })
    .click();
  const response = await verified;
  expect(response.status()).toBe(200);
  const auth = (await response.json()) as AuthResult;
  expect(auth.user).toEqual(previous.user);
  expect(auth.csrfToken).not.toBe(previous.csrfToken);
  await expect(
    dialog.getByRole("status").filter({ hasText: /Passkey verified/i }),
  ).toBeVisible();
  actor.session = success(await read<SocialSession>(actor, "session"));
  expect(actor.session).toMatchObject(auth);
  return { previous, auth };
}

test("ranked UI records every move, resumes its proof after reload, and explicitly submits a verified score", async ({
  makeActor,
}) => {
  test.setTimeout(60_000);
  const actor = await makeActor();
  const { user } = await register(actor);
  const guest = newGame(219781);
  const guestMove = nextMove(guest);
  const initial = placePiece(
    guest,
    guestMove.index,
    guestMove.row,
    guestMove.col,
  )!.state;
  await openGame(actor, initial);
  await openAccount(actor);
  const dialog = await accountView(actor, /^(?:ranks|leaderboard)$/i);
  await dialog
    .getByRole("button", { name: "Start ranked classic game", exact: true })
    .click();
  await expect(
    dialog.getByText("Replace your current game?", { exact: true }),
  ).toBeVisible();
  expect(await localGame(actor.page)).toEqual(initial);

  const runResponse = actor.page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/social/runs",
  );
  await dialog
    .getByRole("button", { name: "Confirm start ranked classic", exact: true })
    .click();
  const issued = await runResponse;
  expect(issued.status()).toBe(200);
  const run = (await issued.json()) as RankedRun;
  expect(run).toMatchObject({ mode: "classic", rulesVersion: 3 });
  let game = newGame(run.seed);
  await expect.poll(() => localGame(actor.page)).toEqual(game);
  const proofKey = `slop:social:v1:proof:classic:${game.seed}`;
  const localProof = () =>
    actor.page.evaluate(
      (key) =>
        JSON.parse(localStorage.getItem(key) ?? "null") as {
          owner: string;
          mode: "classic";
          seed: number;
          expiresAt: number;
          proof: RunProof;
        } | null,
      proofKey,
    );
  const moves: ReplayMove[] = [];
  const expectedProof = () => ({
    owner: user.id,
    mode: "classic",
    seed: run.seed,
    expiresAt: run.expiresAt,
    proof: { runId: run.id, moves: [...moves] },
  });
  await expect.poll(localProof).toEqual(expectedProof());
  const archives = await actor.page.evaluate(() =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith("slop:social:v1:archive:"))
      .map((key) => JSON.parse(localStorage.getItem(key)!)),
  );
  expect(archives).toContainEqual(
    expect.objectContaining({
      snapshot: expect.objectContaining({ mode: "classic", game: initial }),
    }),
  );
  await closeAccount(actor);

  const submissions: unknown[] = [];
  actor.page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/social/scores"
    )
      submissions.push(request.postDataJSON());
  });
  // Greedy play is bounded and performed entirely through real piece/cell UI
  // commits. Never inject a ranked board or write its proof into storage.
  while (!game.over && moves.length < 200) {
    const move = nextMove(game);
    game = await playGameMove(actor.page, game, move);
    moves.push(move);
    await expect.poll(localProof).toEqual(expectedProof());
    if (moves.length === 3) {
      expect(game.over).toBe(false);
      await actor.page.reload();
      await expect(actor.page.getByRole("grid")).toBeVisible();
      await expect.poll(() => localGame(actor.page)).toEqual(game);
      await expect.poll(localProof).toEqual(expectedProof());
      await expect(
        actor.page.getByText("Ranked · submit at finish", { exact: true }),
      ).toBeVisible();
    }
  }
  expect(
    game.over,
    "Greedy UI play must reach game over within 200 moves",
  ).toBe(true);
  expect(moves.length).toBeGreaterThan(3);
  expect(
    submissions,
    "Finishing a run never submits its proof automatically",
  ).toEqual([]);
  const submit = actor.page.getByRole("button", {
    name: "Submit verified score",
    exact: true,
  });
  // In particular, the phone game-over overlay must expose this actual button.
  await expect(submit).toBeVisible();
  await expect(submit).toBeInViewport();
  const scoreResponse = actor.page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/social/scores",
  );
  await submit.click();
  const verified = await scoreResponse;
  expect(verified.status()).toBe(200);
  expect(await verified.json()).toEqual({ ok: true, score: game.score });
  expect(submissions).toEqual([{ runId: run.id, moves }]);
  await expect(actor.page.getByRole("dialog")).toBeVisible();
  await expect(
    actor.page.getByText(
      `Score submitted: ${game.score.toLocaleString()}. Your best verified run appears on the Classic leaderboard.`,
      { exact: true },
    ),
  ).toBeVisible();
  await expect.poll(localProof).toBeNull();
  const ranks = actor.page.getByRole("dialog");
  await ranks
    .getByRole("combobox", { name: "Players", exact: true })
    .selectOption("friends");
  const ownEntry = ranks
    .getByRole("list", { name: "Top 50 scores" })
    .getByRole("listitem")
    .filter({ hasText: `${user.username} (you)` });
  await expect(ownEntry).toHaveCount(1);
  await expect(ownEntry.locator("b")).toHaveText(game.score.toLocaleString());
  await expect(ownEntry.locator("small")).toHaveText(
    `${game.lines.toLocaleString()} lines · ${game.moves.toLocaleString()} moves`,
  );
  await expect.poll(localProof).toBeNull();
});

test("Account UI preserves divergent games on real cloud CAS conflict and never uploads on account switch", async ({
  makeActor,
}) => {
  test.setTimeout(60_000);
  const first = await makeActor();
  const second = await makeActor();
  const initial = newGame(219781);
  await openGame(first, initial);
  await openAccount(first);
  await noImplicitUpload(first.page, async () => {
    await registerThroughUI(first, username());
  });
  const owner = first.session.user!;
  expect(success(await read<CloudSave>(first, "save"))).toMatchObject({
    revision: 0,
    snapshot: null,
  });

  await accountView(first, /^cloud\b/i);
  const firstDialog = first.page.getByRole("dialog");
  await firstDialog
    .getByRole("button", { name: "Refresh cloud copy", exact: true })
    .click();
  await firstDialog
    .getByRole("button", { name: "Use this device's game", exact: true })
    .click();
  await firstDialog
    .getByRole("button", { name: "Confirm upload this game", exact: true })
    .click();
  await expect
    .poll(async () => success(await read<CloudSave>(first, "save")).revision)
    .toBe(1);
  expect(success(await read<CloudSave>(first, "save")).snapshot?.game).toEqual(
    initial,
  );
  await closeAccount(first);

  await copyPasskeys(first, second);
  expect((await login(second)).auth.user).toEqual(owner);
  const secondGuest = newGame(99182);
  await openGame(second, secondGuest);
  await openAccount(second);
  await accountView(second, /^cloud\b/i);
  const secondDialog = second.page.getByRole("dialog");
  await secondDialog
    .getByRole("button", { name: "Refresh cloud copy", exact: true })
    .click();
  await secondDialog
    .getByRole("button", { name: "Resume cloud game", exact: true })
    .click();
  await secondDialog
    .getByRole("button", { name: "Confirm resume cloud", exact: true })
    .click();
  await expect.poll(() => localGame(second.page)).toEqual(initial);
  await closeAccount(second);

  const firstMove = nextMove(initial);
  const remoteProgress = await playGameMove(first.page, initial, firstMove);
  await expect
    .poll(async () => success(await read<CloudSave>(first, "save")).revision)
    .toBe(2);
  const remote = success(await read<CloudSave>(first, "save"));
  expect(remote.snapshot?.game).toEqual(remoteProgress);

  const conflictResponse = second.page.waitForResponse(
    (response) => isSaveWrite(response.request()) && response.status() === 409,
  );
  const localProgress = await playGameMove(
    second.page,
    initial,
    nextMove(initial, firstMove),
  );
  expect(localProgress).not.toEqual(remoteProgress);
  const conflict = await conflictResponse;
  expect(await conflict.json()).toMatchObject({ code: "SAVE_CONFLICT" });
  await openAccount(second);
  await accountView(second, /^cloud\b/i);
  await expect(
    secondDialog
      .getByRole("alert")
      .filter({ hasText: /two copies changed|neither was overwritten/i }),
  ).toBeVisible();
  await expect.poll(() => localGame(second.page)).toEqual(localProgress);
  expect(success(await read<CloudSave>(first, "save"))).toEqual(remote);

  // Explicit conflict resolution must archive the losing local copy BEFORE
  // replacing the board; it must not overwrite the winning remote revision.
  await secondDialog
    .getByRole("button", { name: "Resume cloud game", exact: true })
    .click();
  await secondDialog
    .getByRole("button", { name: "Confirm resume cloud", exact: true })
    .click();
  await expect.poll(() => localGame(second.page)).toEqual(remoteProgress);
  const archived = await second.page.evaluate(() => {
    const copies: unknown[] = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index)!;
      if (key.startsWith("slop:social:v1:archive:")) {
        copies.push(JSON.parse(localStorage.getItem(key)!));
      }
    }
    return copies;
  });
  expect(archived).toContainEqual(
    expect.objectContaining({
      snapshot: expect.objectContaining({ game: localProgress }),
    }),
  );
  expect(success(await read<CloudSave>(first, "save"))).toEqual(remote);

  await accountView(second, /^(?:profile|account)$/i);
  await secondDialog
    .getByRole("button", { name: "Sign out on this device", exact: true })
    .click();
  await expect(
    secondDialog.getByRole("textbox", { name: /username/i }),
  ).toBeVisible();
  expect(await localGame(second.page)).toEqual(remoteProgress);
  // Remove only this emulator's key so the next discoverable sign-in cannot
  // accidentally select the previous account. No server-side key is deleted.
  await second.cdp.send("WebAuthn.clearCredentials", {
    authenticatorId: second.authenticatorId,
  });
  const nextUsername = username();
  await noImplicitUpload(second.page, async () => {
    await registerThroughUI(second, nextUsername);
  });
  expect(second.session.user?.id).not.toBe(owner.id);
  expect(await localGame(second.page)).toEqual(remoteProgress);
  expect(success(await read<CloudSave>(second, "save"))).toMatchObject({
    revision: 0,
    snapshot: null,
  });
  expect(success(await read<CloudSave>(first, "save"))).toEqual(remote);

  // Exercise the actual existing-passkey sign-in control too, not just API
  // authentication. The new user's earlier consent must not be inherited.
  const nextUser = second.session.user!;
  await secondDialog
    .getByRole("button", { name: "Sign out on this device", exact: true })
    .click();
  await expect(
    secondDialog.getByRole("textbox", { name: /username/i }),
  ).toBeVisible();
  await noImplicitUpload(second.page, async () => {
    await secondDialog
      .getByRole("button", { name: "Sign in with a passkey", exact: true })
      .click();
    await expect
      .poll(
        async () => success(await read<SocialSession>(second, "session")).user,
      )
      .toEqual(nextUser);
    await expect(
      secondDialog.getByRole("button", {
        name: "Sign out on this device",
        exact: true,
      }),
    ).toBeVisible();
    second.session = success(await read<SocialSession>(second, "session"));
  });
  expect(await localGame(second.page)).toEqual(remoteProgress);
  expect(success(await read<CloudSave>(second, "save"))).toMatchObject({
    revision: 0,
    snapshot: null,
  });
  expect(success(await read<CloudSave>(first, "save"))).toEqual(remote);
  await assertNoStoredSecrets(second);
});

test("same-user passkey re-verification retries an ambiguously committed autosave with its original mutation ID", async ({
  makeActor,
}) => {
  test.setTimeout(60_000);
  const actor = await makeActor();
  const { user } = await register(actor);
  const passkeys = success(
    await read<{ passkeys: PasskeyEntry[] }>(actor, "passkeys"),
  );
  const initial = newGame(219781);
  await openGame(actor, initial);
  await openAccount(actor);
  const ownership = await chooseDeviceCloud(actor, initial);
  await closeAccount(actor);

  type Attempt = {
    request: Request;
    payload: string;
    body: { revision: number; mutationId: string; snapshot: SaveSnapshot };
    csrfToken: string | undefined;
    status?: number;
    result?: CloudSave;
  };
  const attempts: Attempt[] = [];
  const routeErrors: string[] = [];
  let releaseResponse!: () => void;
  const heldResponse = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  const saveRoute = async (route: Route) => {
    const request = route.request();
    if (!isSaveWrite(request)) {
      await route.continue();
      return;
    }
    const attempt: Attempt = {
      request,
      payload: request.postData()!,
      body: request.postDataJSON(),
      csrfToken: request.headers()["x-csrf-token"],
    };
    attempts.push(attempt);
    try {
      // Forward the unmodified cookie/CSRF/body to the real server BEFORE
      // holding the response. This is committed-but-unacknowledged, not a
      // mocked success, delayed pre-auth request, or authentication bypass.
      const response = await route.fetch({ timeout: 10_000 });
      attempt.status = response.status();
      attempt.result = (await response.json()) as CloudSave;
      if (attempts[0] === attempt) await heldResponse;
      await route.fulfill({ response });
    } catch (error) {
      // Rotation should abort the first browser fetch. A late fulfillment
      // may then fail, but no other routing/HTTP error is expected.
      if (attempts[0] !== attempt || !request.failure())
        routeErrors.push(String(error));
    }
  };
  await actor.page.route("**/api/social/save", saveRoute);
  try {
    const progress = await playGameMove(actor.page, initial);
    await expect
      .poll(() => attempts[0]?.result, { timeout: 10_000 })
      .toMatchObject({ revision: 2, snapshot: { game: progress } });
    const first = attempts[0];
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      revision: 1,
      mutationId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      ),
      snapshot: { version: 1, mode: "classic", game: progress },
    });
    expect(first.csrfToken).toBe(actor.session.csrfToken);
    expect(success(await read<CloudSave>(actor, "save"))).toEqual(first.result);

    await openAccount(actor);
    const { previous, auth } = await reverifyThroughUI(actor);
    expect(previous.user).toEqual(user);
    expect(auth.user).toEqual(user);
    await expect
      .poll(() => first.request.failure()?.errorText ?? "")
      .toMatch(/abort|cancel/i);
    releaseResponse();

    // An ambiguous commit must replay the ORIGINAL revision, UUID and body
    // with the rotated CSRF token before attempting any newer save.
    await expect
      .poll(() => attempts[1]?.result, { timeout: 10_000 })
      .toEqual(first.result);
    expect(attempts[1].status).toBe(200);
    expect(attempts[1].payload).toBe(first.payload);
    expect(attempts[1].body.mutationId).toBe(first.body.mutationId);
    expect(attempts[1].csrfToken).toBe(auth.csrfToken);
    expect(attempts).toHaveLength(2);
    await accountView(actor, /^cloud\b/i);
    await expectCloudSaved(actor);
    expect(await cloudOwnership(actor)).toEqual(ownership);
    expect(await localGame(actor.page)).toEqual(progress);
    await closeAccount(actor);

    const next = await playGameMove(actor.page, progress);
    await expect
      .poll(async () => success(await read<CloudSave>(actor, "save")), {
        timeout: 10_000,
      })
      .toMatchObject({ revision: 3, snapshot: { game: next } });
    await expect.poll(() => attempts[2]?.result?.revision).toBe(3);
    expect(attempts).toHaveLength(3);
    expect(attempts[2].status).toBe(200);
    expect(attempts[2].body).toEqual({
      revision: 2,
      mutationId: expect.any(String),
      snapshot: { version: 1, mode: "classic", game: next },
    });
    expect(attempts[2].body.mutationId).not.toBe(first.body.mutationId);
    expect(attempts[2].csrfToken).toBe(auth.csrfToken);
    expect(attempts.map((attempt) => attempt.status)).toEqual([200, 200, 200]);
    expect(routeErrors).toEqual([]);
    await openAccount(actor);
    await accountView(actor, /^cloud\b/i);
    await expectCloudSaved(actor);
    expect(await cloudOwnership(actor)).toEqual(ownership);
    expect(success(await read<SocialSession>(actor, "session")).user).toEqual(
      user,
    );
    expect(
      success(await read<{ passkeys: PasskeyEntry[] }>(actor, "passkeys")),
    ).toEqual(passkeys);
    await assertNoStoredSecrets(actor);
  } finally {
    releaseResponse();
    await actor.page.unroute("**/api/social/save", saveRoute);
  }
});

test("same-user passkey re-verification in a second tab preserves the first tab's cloud consent and autosave", async ({
  makeActor,
}) => {
  test.setTimeout(60_000);
  const first = await makeActor();
  const { user } = await register(first);
  const initial = newGame(219781);
  await openGame(first, initial);

  // This is a second real page/authenticator in the SAME cookie/storage jar,
  // not a second device. Copy the actual resident credential to model a
  // synced passkey; its assertion is still verified by the real server.
  const second: Actor = {
    context: first.context,
    ...(await createPasskeyProvider(first.context)),
    session: first.session,
  };
  await copyPasskeys(first, second);
  await second.page.goto("/");
  await expect(second.page.getByRole("grid")).toBeVisible();
  await expect.poll(() => localGame(second.page)).toEqual(initial);
  await openAccount(second);
  await expect(
    second.page.getByRole("button", {
      name: "Verify my passkey again",
      exact: true,
    }),
  ).toBeEnabled();

  // Mount the second App BEFORE claiming the first tab's save. Its initial
  // legacy game-storage effect is unrelated to session rotation and must not
  // be confused with a failure to retain same-user cloud ownership.
  await first.page.bringToFront();
  await openAccount(first);
  const ownership = await chooseDeviceCloud(first, initial);
  await first.page.evaluate(() => {
    const observed = window as typeof window & {
      socialSessionEvents?: {
        oldValue: string | null;
        newValue: string | null;
      }[];
    };
    observed.socialSessionEvents = [];
    window.addEventListener("storage", (event) => {
      if (event.key === "slop:social:v1:session-event")
        observed.socialSessionEvents!.push({
          oldValue: event.oldValue,
          newValue: event.newValue,
        });
    });
  });
  const { auth } = await reverifyThroughUI(second);
  expect(auth.user).toEqual(user);
  await expect
    .poll(() =>
      first.page.evaluate(
        () =>
          (
            window as typeof window & {
              socialSessionEvents?: unknown[];
            }
          ).socialSessionEvents?.length ?? 0,
      ),
    )
    .toBe(1);
  await expectCloudSaved(first);
  expect(await cloudOwnership(first)).toEqual(ownership);
  expect(await localGame(first.page)).toEqual(initial);
  expect(success(await read<CloudSave>(first, "save"))).toMatchObject({
    revision: 1,
    snapshot: { game: initial },
  });

  // Do not reload or choose a cloud copy again: that would hide the regression
  // by granting fresh consent instead of retaining the first tab's link.
  await first.page.bringToFront();
  await closeAccount(first);
  const saveResponse = first.page.waitForResponse((response) =>
    isSaveWrite(response.request()),
  );
  const progress = await playGameMove(first.page, initial);
  const saved = await saveResponse;
  expect(saved.status()).toBe(200);
  expect(saved.request().headers()["x-csrf-token"]).toBe(auth.csrfToken);
  expect(await saved.json()).toMatchObject({
    revision: 2,
    snapshot: { game: progress },
  });
  await expect
    .poll(async () => success(await read<CloudSave>(first, "save")))
    .toMatchObject({ revision: 2, snapshot: { game: progress } });
  expect(await cloudOwnership(first)).toEqual(ownership);
  expect(success(await read<SocialSession>(first, "session")).user).toEqual(
    user,
  );
  await openAccount(first);
  await accountView(first, /^cloud\b/i);
  await expectCloudSaved(first);
  await assertNoStoredSecrets(first);
});
