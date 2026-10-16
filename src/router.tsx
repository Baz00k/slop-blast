import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";
import { GameShell, PageNotFound, StartupError } from "./startup-shell";

export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    defaultPendingComponent: GameShell,
    defaultErrorComponent: StartupError,
    defaultNotFoundComponent: PageNotFound,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
