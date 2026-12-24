import { createFileRoute } from "@tanstack/react-router";
import { createClientOnlyFn } from "@tanstack/react-start";
import { lazy, Suspense } from "react";
import { loadGame } from "../games/client";
import { previousAddress } from "../moved";
import { gameOfPath } from "../navigation";
import { GameShell } from "../startup-shell";

// The compiler removes this import from the server bundle altogether. Merely
// skipping SSR would still evaluate its browser-only imports on the server.
const App = lazy(
  createClientOnlyFn(async () => {
    if (previousAddress())
      await import("../move")
        .then(({ moveToNewDevice }) => moveToNewDevice())
        .catch(() => {});
    // The shell and the game it will show download together, not in turn. The
    // shell asks for the same promise and reports a failed download.
    loadGame(gameOfPath(location.pathname)).catch(() => {});
    return import("../game.client");
  }),
);

// Every page shares this layout, so the board, its save coordinator and the
// account survive moving between pages. Child routes choose what it shows.
export const Route = createFileRoute("/_app")({
  // The server and the service worker's offline shell both send the anonymous
  // GameShell; the browser resolves every page itself.
  ssr: false,
  pendingComponent: GameShell,
  component: () => (
    <Suspense fallback={<GameShell />}>
      <App />
    </Suspense>
  ),
});
