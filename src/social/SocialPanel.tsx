import { Check, ShieldCheck, WifiOff } from "lucide-react";
import { Button } from "../components/ui/button";
import type { LeaderboardSearch } from "../navigation";
import type { AccountController } from "./useAccount";
import type { GameSocialController } from "./useGameSocial";
import AccountPanel from "./AccountPanel";
import FriendsPanel from "./FriendsPanel";
import LeaderboardPanel from "./LeaderboardPanel";
import "./social.css";

export type AccountSync = Pick<
  GameSocialController,
  | "syncState"
  | "conflict"
  | "keepLocal"
  | "adoptRemote"
  | "retrySync"
  | "notice"
  | "error"
>;

type Section = "account" | "friends" | "leaderboard";

export default function SocialPanel({
  account,
  section = "account",
  leaderboard,
  onLeaderboardChange,
  onAccount,
  social,
}: {
  account: AccountController;
  section?: Section;
  leaderboard?: LeaderboardSearch;
  onLeaderboardChange?: (view: LeaderboardSearch) => void;
  onAccount?: () => void;
  social?: AccountSync;
}) {
  const showFeedback = account.online && section === account.feedbackScope;
  const owner = account.session?.user?.id ?? "guest";
  return (
    <div className="social-panel">
      {!account.online && (
        <p className="social-message" role="status">
          <WifiOff size={17} aria-hidden="true" />
          Offline. Reconnect to use account features.
        </p>
      )}
      {account.online && account.session && !account.ready && (
        <p className="social-message" role="status">
          {account.refreshing
            ? "Refreshing your account connection…"
            : "Your account connection couldn't be refreshed. Your local game is safe."}
          {!account.refreshing && (
            <Button variant="ghost" onClick={() => void account.refresh()}>
              Retry account connection
            </Button>
          )}
        </p>
      )}
      {section === "account" && account.online && !account.session && (
        <p className="social-message" role="status">
          {account.error || "Checking account availability…"}
          <Button
            variant="ghost"

            disabled={account.refreshing}
            onClick={() => void account.refresh()}
          >
            Retry
          </Button>
        </p>
      )}
      {account.session && !account.session.enabled && (
        <div className="social-note">
          <ShieldCheck size={22} aria-hidden="true" />
          <div>
            <strong>Accounts unavailable</strong>
            <p>
              Accounts are unavailable on this server. You can keep playing on
              this device.
            </p>
          </div>
        </div>
      )}
      {showFeedback && account.busy && (
        <p className="social-message" role="status" aria-live="polite">
          {account.busy}
        </p>
      )}
      {showFeedback &&
        account.error &&
        (section !== "account" || account.session) && (
          <p className="social-error" role="alert">
            {account.error}
          </p>
        )}
      {showFeedback && section === "account" && account.notice && (
        <p className="social-message" role="status">
          <Check size={17} aria-hidden="true" />
          {account.notice}
        </p>
      )}
      {section === "account" && (
        <AccountPanel key={owner} account={account} social={social} />
      )}
      {section === "friends" && (
        <FriendsPanel key={owner} account={account} onAccount={onAccount} />
      )}
      {section === "leaderboard" && (
        <LeaderboardPanel
          key={owner}
          account={account}
          {...leaderboard}
          onChange={onLeaderboardChange}
        />
      )}
    </div>
  );
}
