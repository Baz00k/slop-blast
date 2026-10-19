import { createFileRoute, notFound } from "@tanstack/react-router";
import { parseSeed, validateChallengeSearch } from "../../navigation";

export const Route = createFileRoute("/_app/challenge/$seed")({
  params: {
    parse: ({ seed }) => ({ seed: parseSeed(seed) ?? 0 }),
    stringify: ({ seed }) => ({ seed: String(seed) }),
  },
  validateSearch: validateChallengeSearch,
  beforeLoad: ({ params }) => {
    if (!params.seed) throw notFound();
  },
  head: () => ({ meta: [{ title: "Friend challenge · Slop Blast" }] }),
});
