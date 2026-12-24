/** Same-origin only; cookies and CSRF tokens never enter persistent storage. */
export class SocialError extends Error {
  constructor(
    message: string,
    public status = 0,
    public code = "",
    public retryAfterMs?: number,
  ) {
    super(message);
    this.name = "SocialError";
  }
}
export class SupersededError extends Error {}
export async function socialRequest<T>(
  path: string,
  csrfToken = "",
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw new SupersededError();
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) controller.abort();
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 15_000);
  try {
    const response = await fetch(`/api/social/${path}`, {
      method,
      cache: "no-store",
      credentials: "same-origin",
      headers:
        method === "GET"
          ? { Accept: "application/json" }
          : {
              Accept: "application/json",
              "Content-Type": "application/json",
              "x-csrf-token": csrfToken,
            },
      // The dynamic method and explicit undefined are valid fetch options.
      // oxlint-disable-next-line unicorn/no-invalid-fetch-options
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const retry = response.headers.get("Retry-After");
      const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : NaN;
      const retryAfterMs = retry
        ? Number.isFinite(seconds)
          ? seconds * 1000
          : Math.max(0, Date.parse(retry) - Date.now())
        : undefined;
      throw new SocialError(
        typeof data?.error === "string"
          ? data.error
          : `Request failed (${response.status}). Try again.`,
        response.status,
        typeof data?.code === "string" ? data.code : "",
        Number.isFinite(retryAfterMs) ? retryAfterMs : undefined,
      );
    }
    if (data === null)
      throw new SocialError(
        "The server returned an unreadable response. Try again.",
      );
    return data as T;
  } catch (error) {
    if (signal?.aborted) throw new SupersededError();
    if (timedOut)
      throw new SocialError(
        "The server took too long. Your local game is safe; try again.",
      );
    if (error instanceof SocialError) throw error;
    throw new SocialError(
      "Couldn't connect. Keep playing locally and reconnect to try again.",
    );
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}
export function errorMessage(error: unknown): string {
  if (error instanceof SupersededError) return "";
  if (error instanceof SocialError && error.code === "RECENT_AUTH_REQUIRED")
    return "Please verify your passkey again, then retry this action.";
  if (
    error instanceof Error &&
    ["NotAllowedError", "AbortError"].includes(error.name)
  )
    return "Passkey request cancelled or timed out. You can try again when you're ready.";
  // A moved app keeps its passkeys on the old hostname, which takes a browser
  // with Related Origin Requests.
  if (
    error instanceof Error &&
    Reflect.get(error, "code") === "ERROR_INVALID_RP_ID"
  )
    return "This browser is too old to use your passkey here. Update it, or sign in with Chrome 128, Safari 18, Firefox 152 or newer.";
  return error instanceof Error
    ? error.message
    : "Something went wrong. Please try again.";
}
