import { APP_NAME } from "../../app-name";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { gameMeta } from "../../games/registry";
import { validatePlaySearch } from "../../navigation";

export const Route = createFileRoute("/_app/play/$game")({
  validateSearch: validatePlaySearch,
  beforeLoad: ({ params }) => {
    if (!gameMeta(params.game)) throw notFound();
  },
  head: ({ params }) => ({
    meta: [{ title: gameMeta(params.game)?.title ?? APP_NAME }],
  }),
});
