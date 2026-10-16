import SocialPanel from "./SocialPanel";
import type { AccountController } from "./useAccount";

type ScreenProps = {
  account: AccountController;
  onAccount: () => void;
};

export function FriendsScreen(props: ScreenProps) {
  return <SocialPanel {...props} section="friends" />;
}

export function LeaderboardsScreen({
  initialMode,
  initialScope,
  ...props
}: ScreenProps & {
  initialMode: "classic" | "daily";
  initialScope?: "global" | "friends";
}) {
  return (
    <SocialPanel
      {...props}
      section="leaderboard"
      initialMode={initialMode}
      initialScope={initialScope}
    />
  );
}
