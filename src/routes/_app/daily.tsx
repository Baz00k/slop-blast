import { createFileRoute } from "@tanstack/react-router";
import { validateDailySearch } from "../../navigation";

export const Route = createFileRoute("/_app/daily")({
  validateSearch: validateDailySearch,
  head: () => ({ meta: [{ title: "Daily challenge · Slop Blast" }] }),
});
