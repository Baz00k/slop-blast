import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { APP_NAME } from "../app-name";
import { moveSaves, type Choice } from "../move";
import { previousAddress } from "../moved";
import { GameShell } from "../startup-shell";

/** The old address sends everyone here. Offline copies of the app never answer
 * for this page, so it always comes from the server, which names that address. */
export const Route = createFileRoute("/move")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): { to?: string } => ({
    to: typeof search.to === "string" ? search.to : undefined,
  }),
  head: () => ({ meta: [{ title: `Moving your games · ${APP_NAME}` }] }),
  pendingComponent: GameShell,
  component: MovePage,
});

/** Only pages of this app; the address bar can hold anything. */
function destination(to = "/") {
  try {
    const url = new URL(to, location.origin);
    if (url.origin === location.origin && url.pathname !== "/move")
      return url.href;
  } catch {
    // Not an address at all.
  }
  return "/";
}

function MovePage() {
  const { to } = Route.useSearch();
  const [state, setState] = useState<"moving" | "failed" | Choice>("moving");
  const address = previousAddress();
  const host = address && new URL(address).host;
  // A fresh document, so the app starts from the saves that just arrived.
  const leave = () => location.replace(destination(to));
  useEffect(() => {
    let live = true;
    const next = () => location.replace(destination(to));
    if (!address) next();
    else
      moveSaves(address).then(
        (result) => {
          if (!live) return;
          if (result === "done") next();
          else setState(result === "unreachable" ? "failed" : result);
        },
        () => live && setState("failed"),
      );
    return () => {
      live = false;
    };
  }, [address, to]);

  if (state === "moving") return <GameShell />;
  if (state === "failed")
    return (
      <main className="startup-message flex flex-col gap-4" role="alert">
        <h1>Your games couldn't be moved.</h1>
        <p>
          They're still safe at {host}. Check your connection, then try again.
        </p>
        <button type="button" onClick={() => location.reload()}>
          Try again
        </button>
        <button type="button" onClick={leave}>
          Continue without them
        </button>
      </main>
    );
  const choose = (action: () => Promise<void>) =>
    void action().then(leave, () => setState("failed"));
  return (
    <main className="startup-message flex flex-col gap-4">
      <h1>Which games do you want to keep?</h1>
      <p>
        You've played here and at {host} since your games moved. This device can
        keep one set. Scores already saved to an account are safe either way.
      </p>
      <button type="button" onClick={() => choose(state.takeOld)}>
        Games from {host} (best {state.best.old.toLocaleString()})
      </button>
      <button type="button" onClick={() => choose(state.keepHere)}>
        Games from here (best {state.best.here.toLocaleString()})
      </button>
    </main>
  );
}
