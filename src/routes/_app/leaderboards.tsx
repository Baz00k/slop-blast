import { createFileRoute, stripSearchParams } from "@tanstack/react-router";
import { useApp } from "../../app-context";
import Screen from "../../components/Screen";
import { validateLeaderboardSearch } from "../../navigation";
import { LeaderboardsScreen } from "../../social/SocialScreens";

export const Route = createFileRoute("/_app/leaderboards")({
  validateSearch: validateLeaderboardSearch,
  search: {
    middlewares: [stripSearchParams({ mode: "classic", scope: "global" })],
  },
  head: () => ({ meta: [{ title: "Leaderboards · Slop Blast" }] }),
  component: LeaderboardsPage,
});

function LeaderboardsPage() {
  const { account } = useApp();
  const { mode, scope } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <Screen label="Leaderboards">
      <LeaderboardsScreen
        account={account}
        mode={mode}
        scope={scope}
        // Filters refine this page; Back leaves it.
        onChange={(view) =>
          void navigate({
            search: (previous) => ({ ...previous, ...view }),
            replace: true,
          })
        }
      />
    </Screen>
  );
}
