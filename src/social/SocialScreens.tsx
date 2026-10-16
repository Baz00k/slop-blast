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
  ...props
}: ScreenProps & { initialMode: "classic" | "daily" }) {
  return (
    <SocialPanel {...props} section="leaderboard" initialMode={initialMode} />
  );
}
