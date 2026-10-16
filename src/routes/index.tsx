import { ClientOnly, createFileRoute } from "@tanstack/react-router";
import { createClientOnlyFn } from "@tanstack/react-start";
import { lazy, Suspense } from "react";

// The compiler removes this import from the server bundle altogether. Merely
// hiding <App> behind ClientOnly would still evaluate its browser-only imports.
const Game = lazy(createClientOnlyFn(() => import("../game.client")));

export const Route = createFileRoute("/")({ component: GameRoute });

function GameRoute() {
  return (
    <ClientOnly fallback={<GameLoading />}>
      <Suspense fallback={<GameLoading />}>
        <Game />
      </Suspense>
    </ClientOnly>
  );
}

function GameLoading() {
  return <p role="status">Loading Slop Blast…</p>;
}
