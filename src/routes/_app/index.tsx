import { createFileRoute, redirect } from "@tanstack/react-router";
import { DEFAULT_GAME } from "../../games/game";
import { lastGame } from "../../games/last-game";

export const Route = createFileRoute("/_app/")({
  // The app opens on whatever was played last. Blast stays at the root.
  beforeLoad: () => {
    const game = lastGame();
    if (game !== DEFAULT_GAME)
      throw redirect({ to: "/play/$game", params: { game }, replace: true });
  },
});
