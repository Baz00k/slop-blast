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
  const owner = account.session?.user?.id ?? "guest";
  const key = JSON.stringify([owner, path, revision]);
  const available = enabled && account.online && !!account.session?.enabled;
  const [result, setResult] = useState<{
    key: string;
    data?: T;
    error: string;
    loading: boolean;
  } | null>(null);

  useEffect(() => {
    if (!available || !account.ready) return;
    const controller = new AbortController();
    setResult({ key, loading: true, error: "" });
    void account.call<T>(path, "GET", undefined, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted)
          setResult({ key, data, loading: false, error: "" });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setResult({ key, loading: false, error: errorMessage(error) });
      },
    );
    return () => controller.abort();
  }, [account.call, account.ready, available, key, path]);

  const current =
    available && account.ready && result?.key === key ? result : null;
  return {
    data: current?.data,
    error: current?.error ?? "",
    loading:
      available &&
      (account.refreshing || (account.ready && (!current || current.loading))),
    refresh: () => setRevision((value) => value + 1),
  };
}
