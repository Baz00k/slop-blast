import { ClientOnly, createFileRoute } from "@tanstack/react-router";
import { createClientOnlyFn } from "@tanstack/react-start";
import { lazy, Suspense } from "react";
import { validateAppSearch } from "../navigation";

// The compiler removes this import from the server bundle altogether. Merely
// hiding <App> behind ClientOnly would still evaluate its browser-only imports.
const Game = lazy(createClientOnlyFn(() => import("../game.client")));

export const Route = createFileRoute("/")({
  validateSearch: validateAppSearch,
  component: GameRoute,
});

export function GameRoute() {
  return (
    <ClientOnly fallback={<GameShell />}>
      <Suspense fallback={<GameShell />}>
        <Game />
      </Suspense>
    </ClientOnly>
  );
}

function GameShell() {
  return (
    <div data-game-shell="" aria-busy="true">
      <span className="game-shell-mark" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="game-shell-status" role="status">
        Getting your board ready.
      </span>
    </div>
  );
}
