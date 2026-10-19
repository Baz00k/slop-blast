import { createFileRoute } from "@tanstack/react-router";
import { createClientOnlyFn } from "@tanstack/react-start";
import { lazy, Suspense } from "react";
import { GameShell } from "../startup-shell";

// The compiler removes this import from the server bundle altogether. Merely
// skipping SSR would still evaluate its browser-only imports on the server.
const Game = lazy(createClientOnlyFn(() => import("../game.client")));

// Every page shares this layout, so the board, its save coordinator and the
// account survive moving between pages. Child routes choose what it shows.
export const Route = createFileRoute("/_app")({
  // The server and the service worker's offline shell both send the anonymous
  // GameShell; the browser resolves every page itself.
  ssr: false,
  pendingComponent: GameShell,
  component: () => (
    <Suspense fallback={<GameShell />}>
      <Game />
    </Suspense>
  ),
});
