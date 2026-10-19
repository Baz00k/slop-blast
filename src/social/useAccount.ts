import { useCallback, useEffect, useRef, useState } from "react";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
  type PublicKeyCredentialCreationOptionsJSON,
} from "@simplewebauthn/browser";
import type { SocialSession } from "../social-types";
import { writeSocial, SOCIAL_PREFIX } from "./proof";
import { errorMessage, SupersededError } from "./client";
import { SessionAccess } from "./session";
import { clientId } from "./id";
import {
  authenticateAccount,
  withRecentAuthentication,
} from "./accountActions";

const ceremonies = {
  supported: browserSupportsWebAuthn,
  register: (optionsJSON: PublicKeyCredentialCreationOptionsJSON) =>
    startRegistration({ optionsJSON }),
  authenticate: (
    optionsJSON: Parameters<typeof startAuthentication>[0]["optionsJSON"],
  ) => startAuthentication({ optionsJSON }),
};

export function useAccount() {
  const [session, setSession] = useState<SocialSession | null>(null);
  const [online, setOnline] = useState(
    () => typeof navigator === "undefined" || navigator.onLine !== false,
  );
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [feedbackScope, setFeedbackScope] = useState<"account" | "friends">(
    "account",
  );
  const access = useRef<SessionAccess | null>(null);
  if (access.current === null) access.current = new SessionAccess();
  const [sessionState, setSessionState] = useState({
    ready: false,
    refreshing: false,
    epoch: 0,
  });
  const operation = useRef(false);
  const alive = useRef(true);
  const adopt = useCallback(
    (next: SocialSession | null) => access.current!.adopt(next),
    [],
  );
  const refresh = useCallback(() => access.current!.refresh(), []);
  const call = useCallback(
    <T>(
      path: string,
      method = "GET",
      body?: unknown,
      signal?: AbortSignal,
    ): Promise<T> => access.current!.call<T>(path, method, body, signal),
    [],
  );
  const run = useCallback(
    async (
      label: string,
      action: () => Promise<void>,
      scope: "account" | "friends" = "account",
    ) => {
      if (operation.current) return false;
      operation.current = true;
      setFeedbackScope(scope);
      setBusy(label);
      setError("");
      setNotice("");
      let succeeded = false;
      try {
        await action();
        succeeded = true;
      } catch (error) {
        if (alive.current) {
          setFeedbackScope(scope);
          setError(errorMessage(error));
        }
      }
      operation.current = false;
      if (alive.current) setBusy("");
      return succeeded;
    },
    [],
  );
  const authenticate = useCallback(
    (username?: string, label?: string) =>
      run(username ? "Creating account…" : "Waiting for passkey…", async () => {
        await authenticateAccount(access.current!, ceremonies, username, label);
        writeSocial("session-event", clientId());
      }),
    [run],
  );
  const protectedCall = useCallback(<T>(action: () => Promise<T>) => {
    const transport = access.current!;
    return withRecentAuthentication(transport, action, async (expected) => {
      setBusy("Confirm with your passkey…");
      const verified = await authenticateAccount(
        transport,
        ceremonies,
        undefined,
        undefined,
        expected,
      );
      writeSocial("session-event", clientId());
      return verified;
    });
  }, []);
  const addPasskey = useCallback(
    (label: string) =>
      run("Adding passkey…", async () => {
        const transport = access.current!;
        let generation = transport.epoch;
        const optionsJSON = await protectedCall(() => {
          generation = transport.epoch;
          return call<PublicKeyCredentialCreationOptionsJSON>(
            "passkeys/options",
            "POST",
            {},
          );
        });
        if (!transport.alive || generation !== transport.epoch)
          throw new SupersededError();
        setBusy("Adding passkey…");
        const response = await startRegistration({ optionsJSON });
        if (!transport.alive || generation !== transport.epoch)
          throw new SupersededError();
        await call("passkeys/verify", "POST", {
          response,
          ...(label.trim() ? { label: label.trim() } : {}),
        });
        setNotice("Passkey added. Keep another working passkey for recovery.");
      }),
    [call, run, protectedCall],
  );
  const removePasskey = useCallback(
    (id: string) =>
      run("Removing passkey…", async () => {
        await protectedCall(() => call("passkeys", "DELETE", { id }));
        setNotice("Passkey removed.");
      }),
    [call, run, protectedCall],
  );
  const logout = useCallback(
    (all = false) =>
      run(all ? "Signing out everywhere…" : "Signing out…", async () => {
        if (all) await protectedCall(() => call("logout-all", "POST", {}));
        else await call("logout", "POST", {});
        adopt(null);
        writeSocial("session-event", clientId());
        setNotice("Signed out. Games on this device remain available.");
        await refresh();
      }),
    [call, adopt, refresh, run, protectedCall],
  );
  useEffect(() => {
    const transport = access.current!;
    transport.onChange = () => {
      setSession(transport.session);
      setSessionState({
        ready: transport.ready,
        refreshing: transport.refreshing,
        epoch: transport.epoch,
      });
    };
    transport.onError = (message) => {
      setFeedbackScope("account");
      setError(message);
    };
    transport.onInvalidate = () => WebAuthnAbortService.cancelCeremony();
    alive.current = true;
    transport.alive = true;
    void refresh();
    const changed = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine && !operation.current)
        void transport.refresh(false, true);
    };
    // Window focus fires whenever the pointer/keyboard moves between desktop
    // windows; only re-check identity when the page becomes visible again.
    const visible = () => {
      if (
        document.visibilityState === "visible" &&
        navigator.onLine &&
        !operation.current
      )
        void transport.refresh(false, true);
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
    document.addEventListener("visibilitychange", visible);
    return () => {
      alive.current = false;
      transport.stop();
      window.removeEventListener("storage", storage);
      window.removeEventListener("online", changed);
      window.removeEventListener("offline", changed);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);
  return {
    session,
    ready: sessionState.ready,
    refreshing: sessionState.refreshing,
    epoch: sessionState.epoch,
    online,
    busy,
    error,
    notice,
    feedbackScope,
    call,
    run,
    refresh,
    authenticate,
    addPasskey,
    removePasskey,
    logout,
    setNotice,
    setError,
  };
}
export type AccountController = ReturnType<typeof useAccount>;
