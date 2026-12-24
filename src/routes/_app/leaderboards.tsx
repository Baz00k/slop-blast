import { APP_NAME } from "../../app-name";
import {
  createFileRoute,
  Navigate,
  stripSearchParams,
} from "@tanstack/react-router";
import { useApp } from "../../shell/app-context";
import Screen from "../../components/Screen";
import type { GameId } from "../../games/contract";
import { DEFAULT_GAME } from "../../games/game";
import { gameMeta } from "../../games/registry";
import { leaderboardView, validateLeaderboardSearch } from "../../navigation";
import { GamePicker } from "../../shell/GamePicker";
import { LeaderboardsScreen } from "../../social/SocialScreens";

export const Route = createFileRoute("/_app/leaderboards")({
  validateSearch: validateLeaderboardSearch,
  search: {
    middlewares: [stripSearchParams({ scope: "global" as const })],
  },
  head: () => ({ meta: [{ title: `Leaderboards · ${APP_NAME}` }] }),
  component: LeaderboardsPage,
});

function LeaderboardsPage() {
  const { account, accountsEnabled, game: active } = useApp();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  if (!accountsEnabled) return <Navigate to="/" replace />;
  const { meta, mode, scope } = leaderboardView(search);
  // Filters refine this page; Back leaves it. The default view needs no search,
  // and a mode without a game is always one of Blast's.
  const show = (id: GameId, next?: string) => {
    const mode = next === gameMeta(id)!.rankedModes[0] ? undefined : next;
    void navigate({
      search: ({ scope }) => ({
        scope,
        game: id === (mode ? DEFAULT_GAME : active.id) ? undefined : id,
        mode,
      }),
      replace: true,
    });
  };
  return (
    <Screen label="Leaderboards">
      <GamePicker value={meta.id} onChange={(id) => show(id)} />
      <LeaderboardsScreen
        account={account}
        game={meta}
        mode={mode}
        scope={scope}
        onChange={(view) => {
          if (view.mode) show(meta.id, view.mode);
          else
            void navigate({
              search: (previous) => ({ ...previous, scope: view.scope }),
              replace: true,
            });
        }}
      />
    </Screen>
  );
}
