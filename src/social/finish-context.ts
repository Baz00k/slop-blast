import type { GameMeta } from "../games/contract";
import { defaultGame } from "../games/registry";
import {
  visibleEntries,
  type FinishLeaderboard,
  type RankedFinish,
} from "./rank-feedback";

export type FinishedRun = Pick<RankedFinish, "mode" | "seed" | "score">;

const format = (value: number) => value.toLocaleString();

/** Compares a final score with the best shown before the game ended. A first
 * game has nothing to compare, so it gets no note rather than a fake gap. */
export function bestNote(
  score: number,
  previous: number | null,
): string | null {
  if (previous === null || previous <= 0) return null;
  if (score > previous)
    return `+${format(score - previous)} over your previous best.`;
  if (score === previous) return "Tied your best.";
  return `${format(previous - score)} short of your best of ${format(previous)}.`;
}

/** Friends boards hold personal bests. Compare from wherever the player now
 * stands (this run, or an older higher best) and say which one it is. */
export function friendNote(
  run: FinishedRun,
  owner: string,
  board: FinishLeaderboard | null,
  game: GameMeta = defaultGame,
): string | null {
  const entries = visibleEntries(run, board).toSorted(
    (a, b) => a.rank - b.rank,
  );
  const friends = entries.filter((entry) => entry.user.id !== owner);
  if (!friends.length) return null;
  const mine = entries.find((entry) => entry.user.id === owner);
  const fromRun = !mine || run.score >= mine.score;
  const standing = fromRun ? run.score : mine.score;
  // A full top 50 may hide friends between the standing and its last row.
  const full = (board?.entries.length ?? 0) >= 50;
  if (full && standing <= entries[entries.length - 1].score) return null;
  const subject = fromRun
    ? "this score"
    : run.mode === "daily"
      ? "your best today"
      : `your ${game.modes[run.mode]} best`;
  const next = friends
    .filter((entry) => entry.score > standing)
    .reduce<(typeof friends)[number] | null>(
      (closest, entry) =>
        !closest || entry.score <= closest.score ? entry : closest,
      null,
    );
  if (next)
    return `Next friend up: ${next.user.username}, ${format(next.score - standing)} ahead of ${subject}.`;
  const Subject = subject[0].toUpperCase() + subject.slice(1);
  const level = friends.find((entry) => entry.score === standing);
  return level
    ? `${Subject} ties ${level.user.username} at the top of your friends' board.`
    : `${Subject} tops your friends' board.`;
}
