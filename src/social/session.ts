import type { SocialSession } from "../social-types";
import {
  SocialError,
  SupersededError,
  errorMessage,
  socialRequest,
} from "./client";

/** In-memory authority only: neither cookies nor CSRF tokens enter storage.
 * Refresh gates calls without pretending that the current owner signed out.
 */
export class SessionAccess {
  session: SocialSession | null = null;
  epoch = 0;
  ready = false;
  refreshing = false;
  alive = true;
  onChange = () => {};
  onError = (_message: string) => {};
  onInvalidate = () => {};
  private controllers = new Set<AbortController>();
  private serial = 0;
  private refreshWork: Promise<boolean> | null = null;

  private invalidate() {
    this.epoch++;
    this.controllers.forEach((controller) => controller.abort());
    this.controllers.clear();
    this.onInvalidate();
  }
  private commit(next: SocialSession | null) {
    if (
      this.session?.user?.id !== next?.user?.id ||
      this.session?.csrfToken !== next?.csrfToken
    )
      this.invalidate();
    this.session = next;
    this.ready = true;
  }
  adopt(next: SocialSession | null) {
    // A verified ceremony/sign-out supersedes any older session read.
    this.serial++;
    this.refreshWork = null;
    this.refreshing = false;
    this.commit(next);
    this.onChange();
  }
  /** A background check keeps a verified session usable (and the UI stable)
   * while it runs; calls still wait for it, and a failure gates them. */
  refresh(invalidate = false, background = false): Promise<boolean> {
    if (invalidate) {
      this.invalidate();
      this.serial++;
      this.refreshWork = null;
    }
    if (this.refreshWork) return this.refreshWork;
    const serial = ++this.serial;
    const silent = background && !invalidate && this.ready;
    if (!silent) {
      this.ready = false;
      this.refreshing = true;
      this.onChange();
    }
    const work = (async () => {
      try {
        const next = await socialRequest<SocialSession>("session");
        if (!this.alive || serial !== this.serial) return false;
        this.commit(next);
        this.onError("");
        return true;
      } catch (error) {
        if (this.alive && serial === this.serial) {
          this.ready = false;
          this.onError(errorMessage(error));
        }
        return false;
      } finally {
        if (this.alive && serial === this.serial) {
          this.refreshWork = null;
          this.refreshing = false;
          this.onChange();
        }
      }
    })();
    this.refreshWork = work;
    return work;
  }
  /** Only explicit sign-in/registration calls this; refreshes stay read-only. */
  async prepareAuthentication(): Promise<void> {
    while (this.refreshWork) await this.refreshWork;
    if (this.session?.csrfToken) return;
    const next = await this.call<SocialSession>("session", "POST", {});
    this.adopt(next);
  }
  async call<T>(
    path: string,
    method = "GET",
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!navigator.onLine)
      throw new SocialError(
        "You're offline. Your game still saves on this device; reconnect for account actions.",
      );
    const owner = this.session?.user?.id;
    while (this.refreshWork) await this.refreshWork;
    if (!this.alive || signal?.aborted || owner !== this.session?.user?.id)
      throw new SupersededError();
    if (!this.ready)
      throw new SocialError(
        "Sign-in couldn't be refreshed. Your local game is safe; refresh Account, then retry the pending save.",
      );
    const generation = this.epoch;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    this.controllers.add(controller);
    try {
      const result = await socialRequest<T>(
        path,
        this.session?.csrfToken,
        method,
        body,
        controller.signal,
      );
      if (!this.alive || signal?.aborted || generation !== this.epoch)
        throw new SupersededError();
      return result;
    } catch (error) {
      if (!this.alive || signal?.aborted || generation !== this.epoch)
        throw new SupersededError();
      if (
        error instanceof SocialError &&
        (error.status === 401 ||
          (error.status === 403 &&
            /csrf|origin|session/i.test(`${error.code} ${error.message}`)))
      ) {
        const csrf = this.session?.csrfToken;
        // A failed CSRF check may be another tab's same-owner rotation. Keep the
        // game binding and pending mutation until the refreshed identity is known.
        const refreshed = await this.refresh(true);
        if (
          refreshed &&
          (owner !== this.session?.user?.id || csrf !== this.session?.csrfToken)
        )
          throw new SupersededError();
      }
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
      this.controllers.delete(controller);
    }
  }
  stop() {
    this.alive = false;
    this.serial++;
    this.refreshWork = null;
    this.ready = false;
    this.invalidate();
  }
}
