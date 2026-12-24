import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocialSession } from "../games/testing/blast";
import {
  authenticateAccount,
  withRecentAuthentication,
} from "./accountActions";
import { SocialError, SupersededError } from "./client";
import { SessionAccess } from "./session";

const user = { id: "owner-a", username: "player_one" };
const session = (csrfToken = "old-token", id = user.id): SocialSession => ({
  enabled: true,
  csrfToken,
  user: { ...user, id },
});
const options = { challenge: "challenge", userVerification: "required" };
const denied = () =>
  Response.json(
    {
      error: "Confirm your passkey again before this action.",
      code: "RECENT_AUTH_REQUIRED",
    },
    { status: 403 },
  );
function setup() {
  const access = new SessionAccess();
  access.adopt(session());
  const ceremonies = {
    supported: vi.fn(() => true),
    register: vi.fn(async (_options: unknown) => ({ id: "new-credential" })),
    authenticate: vi.fn(async (_options: unknown) => ({
      id: "existing-credential",
    })),
  };
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const reauthenticate = vi.fn(
    (expected: Parameters<Parameters<typeof withRecentAuthentication>[2]>[0]) =>
      authenticateAccount(access, ceremonies, undefined, undefined, expected),
  );
  return { access, ceremonies, fetch, reauthenticate };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => vi.stubGlobal("navigator", { onLine: true }));
afterEach(() => vi.unstubAllGlobals());

describe("bounded just-in-time account reauthentication", () => {
  it.each([
    ["passkeys/options", "POST", {}],
    ["passkeys", "DELETE", { id: "original-key-id" }],
    ["logout-all", "POST", {}],
  ] as const)(
    "resumes the original %s action once, using the rotated token",
    async (path, method, body) => {
      const { access, ceremonies, fetch, reauthenticate } = setup();
      fetch
        .mockResolvedValueOnce(denied())
        .mockResolvedValueOnce(Response.json(options))
        .mockResolvedValueOnce(
          Response.json({ user, csrfToken: "verified-token" }),
        )
        .mockResolvedValueOnce(Response.json({ ok: true }));
      const action = vi.fn(() => access.call(path, method, body));
      await expect(
        withRecentAuthentication(access, action, reauthenticate),
      ).resolves.toEqual({ ok: true });
      expect(action).toHaveBeenCalledTimes(2);
      expect(reauthenticate).toHaveBeenCalledTimes(1);
      expect(ceremonies.authenticate).toHaveBeenCalledTimes(1);
      expect(ceremonies.authenticate).toHaveBeenCalledWith(options);
      expect(ceremonies.register).not.toHaveBeenCalled();
      expect(fetch.mock.calls.map(([url, init]) => [url, init.method])).toEqual(
        [
          [`/api/social/${path}`, method],
          ["/api/social/login/options", "POST"],
          ["/api/social/login/verify", "POST"],
          [`/api/social/${path}`, method],
        ],
      );
      expect(fetch.mock.calls[3][1].body).toBe(fetch.mock.calls[0][1].body);
      expect(fetch.mock.calls[3][1].headers["x-csrf-token"]).toBe(
        "verified-token",
      );
      expect(access.session?.user).toEqual(user);
    },
  );

  it("does not prompt when the original action succeeds", async () => {
    const { access, fetch, reauthenticate } = setup();
    fetch.mockResolvedValueOnce(Response.json({ ok: true }));
    await withRecentAuthentication(
      access,
      () => access.call("logout-all", "POST", {}),
      reauthenticate,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(reauthenticate).not.toHaveBeenCalled();
  });

  it.each([
    new SocialError("Couldn't connect"),
    new SocialError("Try again", 500),
    new SocialError("Already changed", 409),
    new SocialError("Origin rejected", 403, "CSRF_INVALID"),
    new SocialError("Not a reauth denial", 400, "RECENT_AUTH_REQUIRED"),
    new SocialError("Not the server's recency code", 403, "REAUTH_REQUIRED"),
    new SocialError("Session expired", 401, "AUTH_REQUIRED"),
    new SupersededError(),
  ])("never retries an ambiguous/other failure: %s", async (error) => {
    const { access, reauthenticate } = setup();
    const action = vi.fn().mockRejectedValue(error);
    await expect(
      withRecentAuthentication(access, action, reauthenticate),
    ).rejects.toBe(error);
    expect(action).toHaveBeenCalledTimes(1);
    expect(reauthenticate).not.toHaveBeenCalled();
  });

  it("does not recurse when the resumed action also requires reauthentication", async () => {
    const { access, fetch, ceremonies, reauthenticate } = setup();
    fetch
      .mockResolvedValueOnce(denied())
      .mockResolvedValueOnce(Response.json(options))
      .mockResolvedValueOnce(
        Response.json({ user, csrfToken: "verified-token" }),
      )
      .mockResolvedValueOnce(denied());
    const action = vi.fn(() => access.call("logout-all", "POST", {}));
    await expect(
      withRecentAuthentication(access, action, reauthenticate),
    ).rejects.toMatchObject({ code: "RECENT_AUTH_REQUIRED" });
    expect(action).toHaveBeenCalledTimes(2);
    expect(ceremonies.authenticate).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("aborts on cancelled passkey verification without replaying the mutation", async () => {
    const { access, fetch, ceremonies, reauthenticate } = setup();
    const cancelled = new DOMException("Cancelled", "NotAllowedError");
    ceremonies.authenticate.mockRejectedValueOnce(cancelled);
    fetch
      .mockResolvedValueOnce(denied())
      .mockResolvedValueOnce(Response.json(options));
    const action = vi.fn(() =>
      access.call("passkeys", "DELETE", { id: "original-key" }),
    );
    await expect(
      withRecentAuthentication(access, action, reauthenticate),
    ).rejects.toBe(cancelled);
    expect(action).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(access.session?.csrfToken).toBe("old-token");
  });

  it("does not replay a mutation after a server-rejected wrong-account passkey", async () => {
    const { access, fetch, reauthenticate } = setup();
    fetch
      .mockResolvedValueOnce(denied())
      .mockResolvedValueOnce(Response.json(options))
      .mockResolvedValueOnce(
        Response.json(
          { error: "Use the signed-in account", code: "PASSKEY_INVALID" },
          { status: 400 },
        ),
      );
    const action = vi.fn(() => access.call("logout-all", "POST", {}));
    await expect(
      withRecentAuthentication(access, action, reauthenticate),
    ).rejects.toMatchObject({ code: "PASSKEY_INVALID" });
    expect(action).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(access.session).toEqual(session());
  });

  it("also refuses a mismatched owner in a malformed successful verification response", async () => {
    const { access, fetch, reauthenticate } = setup();
    fetch
      .mockResolvedValueOnce(denied())
      .mockResolvedValueOnce(Response.json(options))
      .mockResolvedValueOnce(
        Response.json({
          user: { ...user, id: "owner-b" },
          csrfToken: "other-token",
        }),
      );
    const action = vi.fn(() => access.call("logout-all", "POST", {}));
    await expect(
      withRecentAuthentication(access, action, reauthenticate),
    ).rejects.toThrow("another account");
    expect(action).toHaveBeenCalledTimes(1);
    expect(access.session).toEqual(session());
  });

  it.each(["owner-b", "owner-a"])(
    "aborts when the account/epoch changes to %s during the ceremony",
    async (id) => {
      const { access, fetch, ceremonies, reauthenticate } = setup();
      const pending = deferred<{ id: string }>();
      ceremonies.authenticate.mockReturnValueOnce(pending.promise);
      fetch
        .mockResolvedValueOnce(denied())
        .mockResolvedValueOnce(Response.json(options));
      const action = vi.fn(() => access.call("logout-all", "POST", {}));
      const outcome = expect(
        withRecentAuthentication(access, action, reauthenticate),
      ).rejects.toBeInstanceOf(SupersededError);
      await vi.waitFor(() =>
        expect(ceremonies.authenticate).toHaveBeenCalledTimes(1),
      );
      access.adopt(session("changed-token", id));
      pending.resolve({ id: "existing-credential" });
      await outcome;
      expect(action).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(access.session?.csrfToken).toBe("changed-token");
    },
  );

  it("checks the epoch before starting reauthentication", async () => {
    const { access, ceremonies, reauthenticate } = setup();
    const action = vi.fn(async () => {
      access.adopt(session("changed-token", "owner-b"));
      throw new SocialError("Verify", 403, "RECENT_AUTH_REQUIRED");
    });
    await expect(
      withRecentAuthentication(access, action, reauthenticate),
    ).rejects.toBeInstanceOf(SupersededError);
    expect(reauthenticate).not.toHaveBeenCalled();
    expect(ceremonies.authenticate).not.toHaveBeenCalled();
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("checks the verified epoch again before replaying the original action", async () => {
    const { access } = setup();
    const action = vi
      .fn()
      .mockRejectedValue(
        new SocialError("Verify", 403, "RECENT_AUTH_REQUIRED"),
      );
    const reauthenticate = vi.fn(async () => {
      access.adopt(session("verified-token"));
      const verified = { owner: user.id, epoch: access.epoch };
      access.adopt(session("changed-token", "owner-b"));
      return verified;
    });
    await expect(
      withRecentAuthentication(access, action, reauthenticate),
    ).rejects.toBeInstanceOf(SupersededError);
    expect(action).toHaveBeenCalledTimes(1);
  });
});

describe("shared authentication ceremony", () => {
  it.each([false, true])(
    "keeps normal guest sign-in/signup behavior (signup=%s)",
    async (signup) => {
      const { access, ceremonies, fetch } = setup();
      access.adopt({ enabled: true, user: null, csrfToken: "guest-token" });
      fetch
        .mockResolvedValueOnce(Response.json(options))
        .mockResolvedValueOnce(
          Response.json({ user, csrfToken: "signed-in-token" }),
        );
      await authenticateAccount(
        access,
        ceremonies,
        signup ? "player_one" : undefined,
        " My phone ",
      );
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        `/api/social/${signup ? "register" : "login"}/options`,
        `/api/social/${signup ? "register" : "login"}/verify`,
      ]);
      expect(ceremonies.register).toHaveBeenCalledTimes(signup ? 1 : 0);
      expect(ceremonies.authenticate).toHaveBeenCalledTimes(signup ? 0 : 1);
      expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
        response: { id: signup ? "new-credential" : "existing-credential" },
        ...(signup ? { label: "My phone" } : {}),
      });
      expect(access.session).toEqual(session("signed-in-token"));
    },
  );

  it("rejects signup while signed in without starting a ceremony", async () => {
    const { access, ceremonies, fetch } = setup();
    await expect(
      authenticateAccount(access, ceremonies, "another_player"),
    ).rejects.toThrow("Sign out before");
    expect(fetch).not.toHaveBeenCalled();
    expect(ceremonies.register).not.toHaveBeenCalled();
  });

  it("does not authenticate when passkeys are unsupported", async () => {
    const { access, ceremonies, fetch } = setup();
    ceremonies.supported.mockReturnValue(false);
    await expect(authenticateAccount(access, ceremonies)).rejects.toThrow(
      "Passkeys aren't available",
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});
