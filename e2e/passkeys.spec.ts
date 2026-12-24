import type { PasskeyEntry, SocialSession } from "../src/social-types";
import {
  api,
  createCredential,
  createPasskeyProvider,
  getCredential,
  login,
  logout,
  mutate,
  read,
  register,
  rejected,
  success,
  test,
  type Actor,
} from "./support/account";
import { expect } from "./support/test";

// What only a real browser can prove: its authenticator, cookie jar and
// response ordering. API rules are covered in src/server/*.test.ts.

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
