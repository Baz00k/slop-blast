import type { SaveSnapshot } from "../social-types";
import { bestNote, friendNote } from "./finish-context";
import type { FinishLeaderboard } from "./rank-feedback";
import type { AccountController } from "./useAccount";
import { useSocialQuery } from "./useSocialQuery";

type Props = {
  account: AccountController;
  mode: SaveSnapshot["mode"];
  seed: number;
  score: number;
  /** The best shown before this game ended, or null when unknown. */
  previousBest: number | null;
};

/** Game-over context: the gap to the player's best and, when signed in, the
 * next friend up. Mounted once per game over, so the board is read once. */
export default function FinishContext({
  account,
  mode,
  seed,
  score,
  previousBest,
}: Props) {
  const owner = account.session?.user?.id ?? null;
  // Friend challenges have no board; Daily boards cover today only.
  const ranked = mode === "classic" || mode === "daily" ? mode : null;
  const board = useSocialQuery<FinishLeaderboard>(
    account,
    `leaderboard?mode=${ranked ?? "classic"}&scope=friends`,
    !!ranked && !!owner,
  );
  const best = bestNote(score, previousBest);
  const friend =
    ranked && owner && board.data
      ? friendNote({ mode: ranked, seed, score }, owner, board.data)
      : null;
  if (!best && !friend) return null;
  return (
    <div className="grid gap-1 text-xs/relaxed text-muted-foreground">
      {best && <p>{best}</p>}
      {friend && <p role="status">{friend}</p>}
    </div>
  );
}
