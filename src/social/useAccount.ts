import { useCallback, useEffect, useRef, useState } from "react";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import type { Profile, SocialSession } from "../social-types";
import { writeSocial, SOCIAL_PREFIX } from "./proof";
import { errorMessage, SocialError, SupersededError } from "./client";
import { SessionAccess } from "./session";
import { clientId } from "./id";

export function useAccount() {
  const [session, setSession] = useState<SocialSession | null>(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const access = useRef<SessionAccess | null>(null);
  if (!access.current) access.current = new SessionAccess();
  const transport = access.current;
  const [sessionState, setSessionState] = useState({
    ready: false,
    refreshing: false,
  });
  transport.onChange = () => {
    setSession(transport.session);
    setSessionState({
      ready: transport.ready,
      refreshing: transport.refreshing,
    });
  };
  transport.onError = setError;
  transport.onInvalidate = () => WebAuthnAbortService.cancelCeremony();
  const operation = useRef(false);
  const alive = useRef(true);
  const adopt = useCallback(
    (next: SocialSession | null) => transport.adopt(next),
    [transport],
  );
  const refresh = useCallback(() => transport.refresh(), [transport]);
  const call = useCallback(
    <T>(path: string, method = "GET", body?: unknown): Promise<T> =>
      transport.call<T>(path, method, body),
    [transport],
  );
  const run = useCallback(
    async (label: string, action: () => Promise<void>) => {
      if (operation.current) return false;
      operation.current = true;
      setBusy(label);
      setError("");
      setNotice("");
      try {
        await action();
        return true;
      } catch (error) {
        if (alive.current) setError(errorMessage(error));
        return false;
      } finally {
        operation.current = false;
        if (alive.current) setBusy("");
      }
    },
    [],
  );
  const authenticate = useCallback(
    (username?: string, label?: string) =>
      run(username ? "Creating account…" : "Waiting for passkey…", async () => {
        if (!browserSupportsWebAuthn())
          throw new SocialError(
            "Passkeys aren't available here. Use a recent browser over HTTPS (or localhost).",
          );
        await transport.prepareAuthentication();
        const generation = transport.epoch;
        const existing = transport.session?.user;
        if (username && existing)
          throw new SocialError("Sign out before creating another account.");
        const response = username
          ? await startRegistration({
              optionsJSON: await call<PublicKeyCredentialCreationOptionsJSON>(
                "register/options",
                "POST",
                { username },
              ),
            })
          : await startAuthentication({
              optionsJSON: await call<PublicKeyCredentialRequestOptionsJSON>(
                "login/options",
                "POST",
                {},
              ),
            });
        if (generation !== transport.epoch) throw new SupersededError();
        const result = await call<{ user: Profile; csrfToken: string }>(
          username ? "register/verify" : "login/verify",
          "POST",
          {
            response,
            ...(username && label?.trim() ? { label: label.trim() } : {}),
          },
        );
        // The server refuses cross-account reauthentication; never silently relabel an owned game.
        adopt({ enabled: true, ...result });
        writeSocial("session-event", clientId());
        setNotice(
          existing
            ? "Passkey verified. You can retry the protected action."
            : `You're signed in as ${result.user.username}. Cloud saving stays off until you choose it.`,
        );
      }),
    [call, adopt, run, transport],
  );
  const addPasskey = useCallback(
    (label: string) =>
      run("Adding passkey…", async () => {
        const generation = transport.epoch;
        const optionsJSON = await call<PublicKeyCredentialCreationOptionsJSON>(
          "passkeys/options",
          "POST",
          {},
        );
        const response = await startRegistration({ optionsJSON });
        if (generation !== transport.epoch) throw new SupersededError();
        await call("passkeys/verify", "POST", {
          response,
          ...(label.trim() ? { label: label.trim() } : {}),
        });
        setNotice("Passkey added. Keep another working passkey for recovery.");
      }),
    [call, run, transport],
  );
  const logout = useCallback(
    (all = false) =>
      run(all ? "Signing out everywhere…" : "Signing out…", async () => {
        await call(all ? "logout-all" : "logout", "POST", {});
        adopt(null);
        writeSocial("session-event", clientId());
        setNotice(
          "Signed out. Your local game is still here. Cloud saving is off.",
        );
        await refresh();
      }),
    [call, adopt, refresh, run],
  );
  useEffect(() => {
    alive.current = true;
    transport.alive = true;
    void refresh();
    const changed = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine && !operation.current) void refresh();
    };
    const focused = () => {
      if (navigator.onLine && !operation.current) void refresh();
    };
    const storage = (event: StorageEvent) => {
      if (event.key === `${SOCIAL_PREFIX}session-event` || event.key === null) {
        // Gate calls and abort old-token requests, but retain the owner until
        // the server confirms whether this was a rotation or an account change.
        if (navigator.onLine) void transport.refresh(true);
        else {
          transport.stop();
          transport.alive = true;
        }
      }
    };
    window.addEventListener("storage", storage);
    window.addEventListener("online", changed);
    window.addEventListener("offline", changed);
    window.addEventListener("focus", focused);
    return () => {
      alive.current = false;
      transport.stop();
      window.removeEventListener("storage", storage);
      window.removeEventListener("online", changed);
      window.removeEventListener("offline", changed);
      window.removeEventListener("focus", focused);
    };
  }, [refresh, transport]);
  return {
    session,
    ready: sessionState.ready,
    refreshing: sessionState.refreshing,
    online,
    busy,
    error,
    notice,
    call,
    run,
    refresh,
    authenticate,
    addPasskey,
    logout,
    setNotice,
    setError,
  };
}
export type AccountController = ReturnType<typeof useAccount>;
