import { useState } from "react";
import { RefreshCw, Trophy } from "lucide-react";
import { Button } from "../components/ui/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../components/ui/tabs";
import type { LeaderboardEntry } from "../social-types";
import type { AccountController } from "./useAccount";
import DailyCountdown from "./DailyCountdown";
import { useSocialQuery } from "./useSocialQuery";

export default function LeaderboardPanel({
  account,
  initialMode = "classic",
  initialScope = "global",
}: {
  account: AccountController;
  initialMode?: "classic" | "daily";
  initialScope?: "global" | "friends";
}) {
  const user = account.session?.user;
  const [mode, setMode] = useState(initialMode);
  const [selectedScope, setScope] = useState(initialScope);
  const scope = user ? selectedScope : "global";
  const [previous, setPrevious] = useState({ initialMode, initialScope });
  if (
    previous.initialMode !== initialMode ||
    previous.initialScope !== initialScope
  ) {
    setPrevious({ initialMode, initialScope });
    if (previous.initialMode !== initialMode) setMode(initialMode);
    if (previous.initialScope !== initialScope) setScope(initialScope);
  }
  const disabled = !account.online || !account.ready || !!account.busy;
  const query = useSocialQuery<{
    entries: LeaderboardEntry[];
    day: string | null;
  }>(account, `leaderboard?mode=${mode}&scope=${scope}`);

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
          if (value === "classic" || value === "daily") setMode(value);
        }}
      >
        <TabsList
          aria-label="Leaderboard mode"
          activateOnFocus
          className="grid w-full grid-cols-2 group-data-horizontal/tabs:h-auto"
        >
          <TabsTrigger value="classic" className="min-h-11">
            Classic
          </TabsTrigger>
          <TabsTrigger value="daily" className="min-h-11">
            Daily
          </TabsTrigger>
        </TabsList>
        <div className="social-filters">
          <div className="social-scope" role="group" aria-label="Players">
            {(["global", "friends"] as const).map((value) => (
              <Button
                key={value}
                variant={scope === value ? "secondary" : "ghost"}
                aria-pressed={scope === value}
                disabled={value === "friends" && !user}
                onClick={() => setScope(value)}
              >
                {value === "global" ? "Everyone" : "Friends"}
              </Button>
            ))}
          </div>
          <Button
            variant="ghost"
            disabled={disabled || query.loading || !account.session?.enabled}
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
          <TabsContent key={value} value={value} aria-busy={query.loading}>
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
                        {entry.lines.toLocaleString()} lines ·{" "}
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
