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
  const key = JSON.stringify([owner, account.epoch, path, revision]);
  const available = enabled && account.online && !!account.session?.enabled;
  // A background identity check can keep an already verified view mounted.
  // Calls started during that check wait on SessionAccess.refresh(); a failed
  // check hides the result until the connection has been verified again.
  const connected = available && (account.ready || account.refreshing);
  const [result, setResult] = useState<{
    key: string;
    data?: T;
    error: string;
  } | null>(null);
  // Drop results on every filter/identity change, including A → B → A while B
  // is pending. Reconnecting must also start a fresh read for an unchanged key.
  if (result !== null && (!connected || result.key !== key)) setResult(null);

  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    void call<T>(path, "GET", undefined, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ key, data, error: "" });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setResult({ key, error: errorMessage(error) });
      },
    );
    return () => controller.abort();
  }, [call, connected, key, path]);

  const current = connected && result?.key === key ? result : null;
  return {
    data: current?.data,
    error: current?.error ?? "",
    loading: connected && !current,
    refresh: () => setRevision((value) => value + 1),
  };
}
