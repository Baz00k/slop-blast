import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SocialError,
  SupersededError,
  errorMessage,
  socialRequest,
} from "./client";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("social API boundary", () => {
  it("retains Retry-After for quiet automatic rate-limit and midnight-grace retries", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { error: "Wait", code: "RUN_NOT_READY" },
            { status: 503, headers: { "Retry-After": "123" } },
          ),
        ),
    );
    await expect(
      socialRequest("play/start", "csrf", "POST", {}),
    ).rejects.toMatchObject({
      status: 503,
      code: "RUN_NOT_READY",
      retryAfterMs: 123000,
    });
  });
  it("always uses same-origin cookies and no-store, without putting CSRF on GET", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ enabled: true }));
    vi.stubGlobal("fetch", fetch);
    await socialRequest("session", "private-csrf");
    expect(fetch).toHaveBeenCalledWith(
      "/api/social/session",
      expect.objectContaining({
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        body: undefined,
      }),
    );
  });
  it("sends JSON and session CSRF for every mutation including DELETE", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetch);
    await socialRequest("passkeys", "csrf", "DELETE", { id: "key" });
    expect(fetch).toHaveBeenCalledWith(
      "/api/social/passkeys",
      expect.objectContaining({
        method: "DELETE",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "x-csrf-token": "csrf",
        },
        body: JSON.stringify({ id: "key" }),
        cache: "no-store",
        credentials: "same-origin",
      }),
    );
  });
  it("preserves CAS conflicts and recent-auth errors for explicit UI handling", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { error: "Choose a copy", code: "SAVE_CONFLICT" },
            { status: 409 },
          ),
        ),
    );
    await expect(
      socialRequest("save", "csrf", "PUT", {}),
    ).rejects.toMatchObject({
      status: 409,
      code: "SAVE_CONFLICT",
      message: "Choose a copy",
    });
    expect(
      errorMessage(new SocialError("Auth", 403, "RECENT_AUTH_REQUIRED")),
    ).toContain("verify your passkey again");
  });
  it("provides actionable errors for unreadable responses and network failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("<html>proxy error</html>")),
    );
    await expect(socialRequest("session")).rejects.toThrow(
      "unreadable response",
    );
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Network")));
    await expect(socialRequest("session")).rejects.toThrow(
      "Keep playing locally",
    );
  });
  it("bounds fetch and response reading with an abortable timeout", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, options: RequestInit) =>
          new Promise((_resolve, reject) =>
            options.signal!.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            ),
          ),
      ),
    );
    const pending = expect(socialRequest("save")).rejects.toThrow(
      "took too long",
    );
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
    expect(vi.getTimerCount()).toBe(0);
  });
  it("silently supersedes work cancelled on account change", async () => {
    const abort = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, options: RequestInit) =>
          new Promise((_resolve, reject) =>
            options.signal!.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            ),
          ),
      ),
    );
    const pending = expect(
      socialRequest("save", "", "GET", undefined, abort.signal),
    ).rejects.toBeInstanceOf(SupersededError);
    abort.abort();
    await pending;
    expect(errorMessage(new SupersededError())).toBe("");
  });
  it("does not allocate a request for an already cancelled view", async () => {
    const abort = new AbortController();
    abort.abort();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      socialRequest("friends", "", "GET", undefined, abort.signal),
    ).rejects.toBeInstanceOf(SupersededError);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("treats cancelled ceremonies as retryable rather than failed accounts", () => {
    expect(
      errorMessage(new DOMException("User denied", "NotAllowedError")),
    ).toContain("cancelled or timed out");
  });
});
