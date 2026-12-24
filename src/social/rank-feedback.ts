import type { GameMeta } from "../games/contract";
import { defaultGame, gameQuery } from "../games/registry";
import type { LeaderboardEntry } from "../social-types";

/** A completed checkpoint proved by automation, never a local game-over claim. */
export type RankedFinish = {
  runId: string;
  owner: string;
  mode: string;
  seed: number;
  score: number;
};
export type LeaderboardScope = "global" | "friends";
export type FinishLeaderboard = {
  entries: LeaderboardEntry[];
  day: string | null;
};
export type RankFeedback = {
  detail: string;
  scope: LeaderboardScope;
  milestone: boolean;
};
const MILESTONE_RANK = 10;
export const savedScoreLabel = (
  finish: RankedFinish,
  game: GameMeta = defaultGame,
): string =>
  `${game.modes[finish.mode]} score saved: ${finish.score.toLocaleString()}.`;

/** Valid rows of the returned top 50, or none when a Daily board is for
 * another day than the run's seed. */
export function visibleEntries(
  finish: Pick<RankedFinish, "mode" | "seed">,
  board: FinishLeaderboard | null,
): LeaderboardEntry[] {
  if (
    !board ||
    !Array.isArray(board.entries) ||
    (finish.mode === "daily" &&
      (typeof board.day !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(board.day) ||
        Number(board.day.replaceAll("-", "")) !== finish.seed))
  )
    return [];
  // Use actual returned top-50 positions, never an array index or estimated rank.
  return board.entries
    .slice(0, 50)
    .filter(
      (entry) =>
        entry?.user?.id &&
        Number.isSafeInteger(entry.rank) &&
        entry.rank >= 1 &&
        entry.rank <= 50 &&
        Number.isSafeInteger(entry.score) &&
        entry.score >= 0,
    );
}

/** Boards contain personal bests, not every run. An older/higher best must not
 * be presented as the rank this just-finished score earned. */
export function rankFeedback(
  finish: RankedFinish,
  global: FinishLeaderboard | null = null,
  friends: FinishLeaderboard | null = null,
): RankFeedback {
  const globalEntries = visibleEntries(finish, global);
  const friendEntries = visibleEntries(finish, friends);
  const competingFriends = friendEntries.some(
    (entry) => entry.user.id !== finish.owner,
  );
  const self = (entries: LeaderboardEntry[]) =>
    entries.find(
      (entry) => entry.user.id === finish.owner && entry.score >= finish.score,
    );
  const friendRank = competingFriends ? self(friendEntries) : undefined;
  const overallRank = self(globalEntries);
  const ranks: string[] = [];
  const placement = (entry: LeaderboardEntry, scope: string) =>
    `${entry.score > finish.score ? "Your best: " : ""}#${entry.rank} ${scope}`;
  if (friendRank) ranks.push(placement(friendRank, "among friends"));
  if (overallRank) ranks.push(placement(overallRank, "overall"));
  // An older, higher personal best is not a milestone earned by this run.
  const earned = (entry: LeaderboardEntry | undefined) =>
    !!entry && entry.score === finish.score && entry.rank <= MILESTONE_RANK;
  return {
    detail: ranks.length ? `${ranks.join(" · ")}.` : "",
    scope: competingFriends ? "friends" : "global",
    milestone: earned(friendRank) || earned(overallRank),
  };
}

/** Two bounded GETs, deliberately independent of the sync mutation pipeline.
 * A failed board is optional enrichment; the completion remains acknowledged. */
export async function readRankFeedback(
  finish: RankedFinish,
  call: (path: string) => Promise<FinishLeaderboard>,
  game: GameMeta = defaultGame,
): Promise<RankFeedback> {
  const [global, friends] = await Promise.allSettled(
    (["global", "friends"] as const).map((scope) =>
      call(
        `leaderboard?mode=${finish.mode}&scope=${scope}${gameQuery(game.id)}`,
      ),
    ),
  );
  return rankFeedback(
    finish,
    global.status === "fulfilled" ? global.value : null,
    friends.status === "fulfilled" ? friends.value : null,
  );
}
