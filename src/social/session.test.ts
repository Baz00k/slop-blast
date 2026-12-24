import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocialSession } from "../games/testing/blast";
import { SupersededError } from "./client";
import { SessionAccess } from "./session";

const session = (csrfToken = "old-token", id = "owner-a"): SocialSession => ({
  enabled: true,
  csrfToken,
  user: { id, username: id },
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function abortable(options: RequestInit) {
  return new Promise<Response>((_resolve, reject) => {
    options.signal!.addEventListener("abort", () =>
      reject(new DOMException("Aborted", "AbortError")),
    );
  });
}
beforeEach(() => vi.stubGlobal("navigator", { onLine: true }));
afterEach(() => vi.unstubAllGlobals());

describe("in-memory session authority and pending CAS retries", () => {
  it("cancels an abandoned view without invalidating the shared session or other reads", async () => {
    const access = new SessionAccess();
    access.adopt(session());
    const fetch = vi
      .fn()
      .mockImplementationOnce((_url, options) => abortable(options))
      .mockResolvedValueOnce(Response.json({ friends: [] }));
    vi.stubGlobal("fetch", fetch);
    const abort = new AbortController();
    const abandoned = expect(
      access.call("passkeys", "GET", undefined, abort.signal),
    ).rejects.toBeInstanceOf(SupersededError);
    abort.abort();
    await abandoned;
    await expect(access.call("friends")).resolves.toEqual({ friends: [] });
    expect(access.ready).toBe(true);
    expect(access.session).toEqual(session());
  });

  it("does not send an abandoned view after waiting for session refresh", async () => {
    const access = new SessionAccess();
    access.adopt(session());
    const response = deferred<Response>();
    const fetch = vi.fn().mockReturnValueOnce(response.promise);
    vi.stubGlobal("fetch", fetch);
    const refresh = access.refresh();
    const abort = new AbortController();
    const abandoned = expect(
      access.call("friends", "GET", undefined, abort.signal),
    ).rejects.toBeInstanceOf(SupersededError);
    abort.abort();
    response.resolve(Response.json(session()));
    await refresh;
    await abandoned;
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps guest refresh read-only and bootstraps only when explicit authentication prepares it", async () => {
    const access = new SessionAccess();
    const guest = { enabled: true, csrfToken: "", user: null };
    const prepared = { ...guest, csrfToken: "preauth-token" };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(guest))
      .mockResolvedValueOnce(Response.json(guest))
      .mockResolvedValueOnce(Response.json(prepared))
      .mockResolvedValueOnce(Response.json({ challenge: "real-options" }));
    vi.stubGlobal("fetch", fetch);
    await access.refresh();
    await access.refresh(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(
      fetch.mock.calls.every(([, options]) => options.method === "GET"),
    ).toBe(true);
    await access.prepareAuthentication();
    expect(fetch.mock.calls[2]).toEqual([
      "/api/social/session",
      expect.objectContaining({
        method: "POST",
        body: "{}",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "x-csrf-token": "",
        },
      }),
    ]);
    expect(access.session).toEqual(prepared);
    await access.prepareAuthentication();
    expect(fetch).toHaveBeenCalledTimes(3);
    await access.call("register/options", "POST", { username: "Alice" });
    expect(fetch.mock.calls[3][1].headers["x-csrf-token"]).toBe(
      "preauth-token",
    );
  });
  it("does not bootstrap on expired private actions or CSRF-error refreshes", async () => {
    const access = new SessionAccess();
    access.adopt(session());
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { error: "Session expired", code: "AUTH_REQUIRED" },
          { status: 401 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({ enabled: true, csrfToken: "", user: null }),
      );
    vi.stubGlobal("fetch", fetch);
    await expect(access.call("save")).rejects.toBeInstanceOf(SupersededError);
    expect(
      fetch.mock.calls.map(([url, options]) => [url, options.method]),
    ).toEqual([
      ["/api/social/save", "GET"],
      ["/api/social/session", "GET"],
    ]);
    expect(access.session).toEqual({
      enabled: true,
      csrfToken: "",
      user: null,
    });
  });
  it("reuses existing preauth and authenticated sessions without a bootstrap request", async () => {
    const access = new SessionAccess();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    access.adopt({ enabled: true, csrfToken: "preauth", user: null });
    await access.prepareAuthentication();
    access.adopt(session());
    await access.prepareAuthentication();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("retries a possibly committed mutation with identical payload/UUID after same-owner reverify", async () => {
    const access = new SessionAccess();
    access.adopt(session());
    const owners: (string | undefined)[] = [];
    access.onChange = () => owners.push(access.session?.user?.id);
    const fetch = vi
      .fn()
      .mockImplementationOnce((_url, options) => abortable(options))
      .mockResolvedValueOnce(Response.json({ revision: 2 }));
    vi.stubGlobal("fetch", fetch);
    const pending = {
      revision: 1,
      mutationId: "exact-original-uuid",
      snapshot: { game: { moves: 7 } },
    };
    const aborted = expect(
      access.call("save", "PUT", pending),
    ).rejects.toBeInstanceOf(SupersededError);
    access.adopt(session("rotated-token"));
    await aborted;
    await expect(access.call("save", "PUT", pending)).resolves.toEqual({
      revision: 2,
    });
    expect(fetch.mock.calls[0][1].body).toBe(fetch.mock.calls[1][1].body);
    expect(fetch.mock.calls[1][1].headers["x-csrf-token"]).toBe(
      "rotated-token",
    );
    expect(owners).toEqual(["owner-a"]);
  });
  it("gates calls through a cross-tab refresh without transiently signing out the same owner", async () => {
    const access = new SessionAccess();
    access.adopt(session());
    const response = deferred<Response>();
    const fetch = vi
      .fn()
      .mockReturnValueOnce(response.promise)
      .mockResolvedValueOnce(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetch);
    const refresh = access.refresh(true);
    const write = access.call("save", "PUT", { mutationId: "pending" });
    expect(access.session?.user?.id).toBe("owner-a");
    expect(access.ready).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    response.resolve(Response.json(session("new-token")));
    await refresh;
    await write;
    expect(access.ready).toBe(true);
    expect(fetch.mock.calls[1][1].headers["x-csrf-token"]).toBe("new-token");
  });
  it("cancels old-owner writes and never sends a waiting payload with the next user's session", async () => {
    const access = new SessionAccess();
    access.adopt(session());
    const response = deferred<Response>();
    const fetch = vi
      .fn()
      .mockImplementationOnce((_url, options) => abortable(options))
      .mockReturnValueOnce(response.promise);
    vi.stubGlobal("fetch", fetch);
    const oldWrite = expect(
      access.call("save", "PUT", { mutationId: "old" }),
    ).rejects.toBeInstanceOf(SupersededError);
    const refresh = access.refresh(true);
    const waiting = expect(
      access.call("save", "PUT", { mutationId: "never-next-owner" }),
    ).rejects.toBeInstanceOf(SupersededError);
    response.resolve(Response.json(session("other-token", "owner-b")));
    await refresh;
    await oldWrite;
    await waiting;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(access.session?.user?.id).toBe("owner-b");
  });
  it("refreshes a stale CSRF response without clearing ownership or altering the retry body", async () => {
    const access = new SessionAccess();
    access.adopt(session());
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { error: "Invalid CSRF token", code: "CSRF" },
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(Response.json(session("new-token")))
      .mockResolvedValueOnce(Response.json({ revision: 2 }));
    vi.stubGlobal("fetch", fetch);
    const changes: (string | undefined)[] = [];
    access.onChange = () => changes.push(access.session?.user?.id);
    const body = {
      revision: 1,
      mutationId: "stable",
      snapshot: { game: "original" },
    };
    await expect(access.call("save", "PUT", body)).rejects.toBeInstanceOf(
      SupersededError,
    );
    await access.call("save", "PUT", body);
    expect(changes.every((owner) => owner === "owner-a")).toBe(true);
    expect(fetch.mock.calls[0][1].body).toBe(fetch.mock.calls[2][1].body);
  });
  it("does not loop when refresh fails or when a 403 returns the same token", async () => {
    const access = new SessionAccess();
    access.adopt(session());
    const fetch = vi.fn().mockRejectedValue(new TypeError("Offline"));
    vi.stubGlobal("fetch", fetch);
    await expect(access.refresh(true)).resolves.toBe(false);
    await expect(access.call("save", "PUT", {})).rejects.toThrow(
      "refresh Account",
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    access.adopt(session());
    fetch
      .mockResolvedValueOnce(
        Response.json({ error: "CSRF rejected" }, { status: 403 }),
      )
      .mockResolvedValueOnce(Response.json(session()));
    await expect(access.call("save", "PUT", {})).rejects.toThrow(
      "CSRF rejected",
    );
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it("ignores a stale refresh after successful reverify, including its errors", async () => {
    const access = new SessionAccess();
    access.adopt(session());
    const response = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(response.promise));
    const error = vi.fn();
    access.onError = error;
    const oldRefresh = access.refresh();
    access.adopt(session("verified-token"));
    response.resolve(Response.json(session("stale-token")));
    await expect(oldRefresh).resolves.toBe(false);
    expect(access.session?.csrfToken).toBe("verified-token");
    expect(access.ready).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });
  it("supersedes an older in-flight refresh when a newer storage event arrives", async () => {
    const access = new SessionAccess();
    access.adopt(session());
    const old = deferred<Response>();
    const next = deferred<Response>();
    const fetch = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(next.promise)
      .mockResolvedValueOnce(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetch);
    const first = access.refresh();
    const second = access.refresh(true);
    const write = access.call("save", "PUT", { mutationId: "held" });
    next.resolve(Response.json(session("latest-token")));
    await second;
    await write;
    old.resolve(Response.json(session("obsolete-token")));
    await first;
    expect(access.session?.csrfToken).toBe("latest-token");
    expect(fetch.mock.calls[2][1].headers["x-csrf-token"]).toBe("latest-token");
  });
});
