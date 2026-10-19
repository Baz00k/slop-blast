import { useEffect, useState } from "react";
import { errorMessage } from "./client";
import type { AccountController } from "./useAccount";

/** One read per visible view. Never retain another owner's or filter's result. */
export function useSocialQuery<T>(
  account: AccountController,
  path: string,
  enabled = true,
) {
  const [revision, setRevision] = useState(0);
  const call = account.call;
  const owner = account.session?.user?.id ?? "guest";
  // Identity excludes the revision: re-reading the same view may keep showing
  // its previous result until the new one arrives, instead of flashing a
  // loading state and shifting the layout.
  const identity = JSON.stringify([owner, account.epoch, path]);
  const key = JSON.stringify([identity, revision]);
  const available = enabled && account.online && !!account.session?.enabled;
  // A background identity check can keep an already verified view mounted.
  // Calls started during that check wait on SessionAccess.refresh(); a failed
  // check hides the result until the connection has been verified again.
  const connected = available && (account.ready || account.refreshing);
  const [result, setResult] = useState<{
    key: string;
    identity: string;
    data?: T;
    error: string;
  } | null>(null);
  // Drop results on every filter/identity change, including A → B → A while B
  // is pending. Reconnecting must also start a fresh read for an unchanged key.
  if (result !== null && (!connected || result.identity !== identity))
    setResult(null);

  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    void call<T>(path, "GET", undefined, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted)
          setResult({ key, identity, data, error: "" });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setResult({ key, identity, error: errorMessage(error) });
      },
    );
    return () => controller.abort();
  }, [call, connected, key, identity, path]);

  const current = connected && result?.identity === identity ? result : null;
  const fresh = current?.key === key;
  return {
    data: current?.data,
    error: fresh ? current.error : "",
    loading: connected && !current,
    refreshing: connected && !!current && !fresh,
    refresh: () => setRevision((value) => value + 1),
  };
}
