import SocialPanel from "./SocialPanel";
import type { LeaderboardView } from "./LeaderboardPanel";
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
}: LeaderboardView & {
  account: AccountController;
  onChange: (view: LeaderboardView) => void;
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
