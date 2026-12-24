import { createFileRoute, redirect } from "@tanstack/react-router";
import { parseSeed } from "../../navigation";

/** Daily is gone, but shared results and bookmarks still point here. A shared
 * seed deals the same game as a challenge. */
export const Route = createFileRoute("/_app/daily")({
  validateSearch: (search: Record<string, unknown>): { seed?: number } => ({
    seed: parseSeed(search.seed),
  }),
  beforeLoad: ({ search: { seed } }) => {
    throw seed
      ? redirect({ to: "/challenge/$seed", params: { seed }, replace: true })
      : redirect({ to: "/", replace: true });
  },
});
