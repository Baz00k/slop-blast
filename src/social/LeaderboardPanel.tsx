import { RefreshCw, Trophy } from "lucide-react";
import { Button } from "../components/ui/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../components/ui/tabs";
import type { GameMeta } from "../games/contract";
import { defaultGame, gameQuery } from "../games/registry";
import type { LeaderboardEntry } from "../social-types";
import type { AccountController } from "./useAccount";
import DailyCountdown from "./DailyCountdown";
import type { LeaderboardScope } from "./rank-feedback";
import { useSocialQuery } from "./useSocialQuery";

export type LeaderboardView = {
  /** Whose boards these are. */
  game?: GameMeta;
  /** Undefined when the game has no boards. */
  mode?: string;
  scope?: LeaderboardScope;
};

export default function LeaderboardPanel({
  account,
  game = defaultGame,
  mode: selectedMode,
  scope: selectedScope = "global",
  onChange,
}: LeaderboardView & {
  account: AccountController;
  onChange?: (view: LeaderboardView) => void;
}) {
  const mode = selectedMode ?? game.rankedModes[0];
  const user = account.session?.user;
  const scope = user ? selectedScope : "global";
  const disabled = !account.online || !account.ready || !!account.busy;
  const query = useSocialQuery<{
    entries: LeaderboardEntry[];
    day: string | null;
  }>(
    account,
    `leaderboard?mode=${mode}&scope=${scope}${gameQuery(game.id)}`,
    !!mode,
  );
  if (!mode)
    return (
      <p className="social-empty my-3">{game.title} has no leaderboard.</p>
    );

  return (
    <>
      <div className="social-heading">
        <Trophy size={21} aria-hidden="true" />
        <div>
          <h2 className="font-bold">Leaderboards</h2>
          <p>Top 50. One best verified run per player.</p>
        </div>
      </div>
      <Tabs
        value={mode}
        onValueChange={(value) => {
          if (typeof value === "string") onChange?.({ mode: value });
        }}
      >
        {game.rankedModes.length > 1 && (
          <TabsList
            aria-label="Leaderboard mode"
            activateOnFocus
            className="grid w-full auto-cols-fr grid-flow-col group-data-horizontal/tabs:h-auto"
          >
            {game.rankedModes.map((value) => (
              <TabsTrigger key={value} value={value} className="min-h-11">
                {game.modes[value]}
              </TabsTrigger>
            ))}
          </TabsList>
        )}
        <div className="social-filters">
          <div className="social-scope" role="group" aria-label="Players">
            {(["global", "friends"] as const).map((value) => (
              <Button
                key={value}
                variant={scope === value ? "secondary" : "ghost"}
                aria-pressed={scope === value}
                disabled={value === "friends" && !user}
                onClick={() => onChange?.({ scope: value })}
              >
                {value === "global" ? "Everyone" : "Friends"}
              </Button>
            ))}
          </div>
          <Button
            variant="ghost"
            disabled={
              disabled ||
              query.loading ||
              query.refreshing ||
              !account.session?.enabled
            }
            onClick={query.refresh}
            aria-label="Refresh leaderboard"
          >
            <RefreshCw size={16} aria-hidden="true" /> Refresh
          </Button>
        </div>
        {mode === "daily" && <DailyCountdown className="social-copy" />}
        {/* Both modes share one query; Base UI keeps an outgoing panel mounted
            through its exit, which would show the new mode's state twice. */}
        {[mode].map((value) => (
          <TabsContent
            key={value}
            value={value}
            aria-busy={query.loading || query.refreshing}
          >
            {query.error && (
              <p className="social-error" role="alert">
                {query.error}{" "}
                <Button
                  variant="ghost"
                  disabled={disabled}
                  onClick={query.refresh}
                >
                  Try again
                </Button>
              </p>
            )}
            {!account.online ? null : query.loading ? (
              <p className="social-empty my-3" role="status">
                Loading leaderboard…
              </p>
            ) : query.data?.entries.length ? (
              <ol className="social-ranks" aria-label="Top 50 scores">
                {query.data.entries.map((entry) => (
                  <li
                    key={entry.user.id}
                    className={entry.user.id === user?.id ? "is-you" : ""}
                  >
                    <span className="social-rank">{entry.rank}</span>
                    <span>
                      <strong>
                        {entry.user.username}
                        {entry.user.id === user?.id ? " (you)" : ""}
                      </strong>
                      <small>
                        {Object.entries(game.stats)
                          .filter(([, { board }]) => board)
                          .map(
                            ([stat, { board }]) =>
                              `${Number(entry[stat] ?? 0).toLocaleString()} ${board} · `,
                          )}
                        {entry.moves.toLocaleString()} moves
                      </small>
                    </span>
                    <b>{entry.score.toLocaleString()}</b>
                  </li>
                ))}
              </ol>
            ) : (
              query.data &&
              !query.error && (
                <p className="social-empty my-3">No scores yet.</p>
              )
            )}
          </TabsContent>
        ))}
      </Tabs>
    </>
  );
}
