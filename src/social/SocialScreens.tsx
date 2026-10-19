import type { LeaderboardSearch } from "../navigation";
import SocialPanel from "./SocialPanel";
import type { AccountController } from "./useAccount";

export function FriendsScreen(props: {
  account: AccountController;
  onAccount: () => void;
}) {
  return <SocialPanel {...props} section="friends" />;
}

export function LeaderboardsScreen({
  account,
  onChange,
  ...leaderboard
}: LeaderboardSearch & {
  account: AccountController;
  onChange: (view: LeaderboardSearch) => void;
}) {
  return (
    <SocialPanel
      account={account}
      section="leaderboard"
      leaderboard={leaderboard}
      onLeaderboardChange={onChange}
    />
  );
}
