import { StartClient } from "@tanstack/react-start/client";
import { startTransition, StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";
import { StartupBoundary } from "./startup-boundary";

// Match Start's default entry: hydration should not block urgent input.
startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <StartupBoundary>
        <StartClient />
      </StartupBoundary>
    </StrictMode>,
  );
});
