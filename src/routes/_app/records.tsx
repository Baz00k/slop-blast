import { APP_NAME } from "../../app-name";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";
import Screen from "../../components/Screen";
import type { GameMeta } from "../../games/contract";
import { gameKey, read } from "../../storage";
import { emptyRecords, validRecords, type Records } from "../../games/records";
import { gameMeta } from "../../games/registry";
import { validateGameSearch } from "../../navigation";
import { useApp } from "../../shell/app-context";
import { GamePicker } from "../../shell/GamePicker";
import RecordsScreen from "../../shell/RecordsScreen";
import { useSocialQuery } from "../../social/useSocialQuery";

export const Route = createFileRoute("/_app/records")({
  validateSearch: validateGameSearch,
  head: () => ({ meta: [{ title: `Records · ${APP_NAME}` }] }),
  component: RecordsPage,
});

function RecordsPage() {
  const app = useApp();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const game = gameMeta(search.game) ?? app.game;
  return (
    <Screen label="Records">
      <GamePicker
        value={game.id}
        onChange={(id) =>
          void navigate({ search: { game: id }, replace: true })
        }
      />
      {game.id === app.game.id ? (
        <RecordsScreen
          game={game}
          records={app.records}
          accountRecords={
            !!app.account.session?.user && !!game.rankedModes.length
          }
          unavailableReason={app.recordsUnavailable}
        />
      ) : (
        <OtherGame key={game.id} game={game} />
      )}
    </Screen>
  );
}

/** Records of a game that is not loaded: only its totals are read. */
function OtherGame({ game }: { game: GameMeta }) {
  const { account } = useApp();
  const accountRecords = !!account.session?.user && !!game.rankedModes.length;
  const query = useSocialQuery<Records>(
    account,
    `records?game=${game.id}`,
    accountRecords,
  );
  const device = useMemo(
    () =>
      read<Records>(
        gameKey(game.id, "stats"),
        emptyRecords(game),
        (value): value is Records => validRecords(game, value),
      ),
    [game],
  );
  return (
    <RecordsScreen
      game={game}
      records={accountRecords ? (query.data ?? null) : device}
      accountRecords={accountRecords}
      unavailableReason={
        !account.online ? "offline" : query.error ? "sync" : null
      }
    />
  );
}
