import { useEffect, useState } from "react";
import {
  Check,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trophy,
  UserRound,
  Users,
  WifiOff,
} from "lucide-react";
import { Button } from "../components/ui/button";
import type {
  FriendEntry,
  LeaderboardEntry,
  PasskeyEntry,
} from "../social-types";
import type { AccountController } from "./useAccount";
import type { GameSocialController } from "./useGameSocial";
import { errorMessage } from "./client";
import DailyCountdown from "./DailyCountdown";
import "./social.css";

export type AccountSync = Pick<
  GameSocialController,
  | "syncState"
  | "conflict"
  | "keepLocal"
  | "useRemote"
  | "retrySync"
  | "notice"
  | "error"
>;

type Section = "account" | "friends" | "leaderboard";
const pretty = (number: number) => number.toLocaleString();
export default function SocialPanel({
  account,
  section = "account",
  initialMode = "classic",
  initialScope = "global",
  onAccount,
  social,
}: {
  account: AccountController;
  section?: Section;
  initialMode?: "classic" | "daily";
  initialScope?: "global" | "friends";
  onAccount?: () => void;
  social?: AccountSync;
}) {
  const tab = section;
  const [username, setUsername] = useState("");
  const [label, setLabel] = useState("");
  const [friendName, setFriendName] = useState("");
  const [friends, setFriends] = useState<FriendEntry[]>([]);
  const [passkeys, setPasskeys] = useState<PasskeyEntry[]>([]);
  const [mode, setMode] = useState<"classic" | "daily">(initialMode);
  const [scope, setScope] = useState<"global" | "friends">(initialScope);
  const [ranking, setRanking] = useState<{
    entries: LeaderboardEntry[];
    day: string | null;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [viewError, setViewError] = useState("");
  const [reload, setReload] = useState(0);
  const [confirm, setConfirm] = useState<string | null>(null);
  const user = account.session?.user;
  const disabled = !account.online || !account.ready || !!account.busy;
  const available = !!account.session?.enabled;
  const showFeedback = account.online && tab === account.feedbackScope;
  const refresh = () => setReload((value) => value + 1);
  useEffect(() => {
    setConfirm(null);
    setViewError("");
    setFriends([]);
    setPasskeys([]);
    setRanking(null);
  }, [user?.id, tab]);
  useEffect(() => {
    if (!available || (tab !== "leaderboard" && !user)) return;
    if (!account.online) {
      setLoading(false);
      setViewError("");
      setRanking(null);
      return;
    }
    let active = true;
    setLoading(true);
    setViewError("");
    if (tab === "leaderboard") setRanking(null);
    const request =
      tab === "friends"
        ? account.call<{ friends: FriendEntry[] }>("friends")
        : tab === "account"
          ? account.call<{ passkeys: PasskeyEntry[] }>("passkeys")
          : account.call<{ entries: LeaderboardEntry[]; day: string | null }>(
              `leaderboard?mode=${mode}&scope=${scope}`,
            );
    void request
      .then((result) => {
        if (!active) return;
        if ("friends" in result) setFriends(result.friends);
        else if ("passkeys" in result) setPasskeys(result.passkeys);
        else setRanking(result);
      })
      .catch((error) => {
        if (active) setViewError(errorMessage(error));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [
    tab,
    user?.id,
    mode,
    scope,
    reload,
    available,
    account.online,
    account.call,
  ]);
  useEffect(() => {
    if (!user) setScope("global");
  }, [user?.id]);
  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);
  useEffect(() => {
    setScope(user ? initialScope : "global");
  }, [initialScope, user?.id]);
  const mutate = async (
    description: string,
    path: string,
    method: string,
    body: unknown,
  ) => {
    const success = await account.run(
      description,
      async () => {
        await account.call(path, method, body);
      },
      "friends",
    );
    if (success) {
      setConfirm(null);
      refresh();
    }
  };
  const friendAction = (
    entry: FriendEntry,
    action: "accept" | "remove" | "block" | "unblock",
  ) => {
    const path =
      action === "accept"
        ? "friends/accept"
        : ["block", "unblock"].includes(action)
          ? "friends/block"
          : "friends";
    void mutate(
      "Updating friends…",
      path,
      ["remove", "unblock"].includes(action) ? "DELETE" : "POST",
      action === "block" ? { username: entry.user.username } : { id: entry.id },
    );
  };
  return (
    <div className="social-panel">
      {!account.online && (
        <p className="social-message" role="status">
          <WifiOff size={17} />
          Offline. Reconnect to use account features.
        </p>
      )}
      {tab === "account" && account.online && !account.session && (
        <p className="social-message" role="status">
          {account.error || "Checking account availability…"}
          <Button
            variant="action"
            className="social-inline"
            disabled={!account.online}
            onClick={() => void account.refresh()}
          >
            Retry
          </Button>
        </p>
      )}
      {account.session && !available && (
        <div className="social-note">
          <ShieldCheck size={22} />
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
        (tab !== "account" || account.session) && (
          <p className="social-error" role="alert">
            {account.error}
          </p>
        )}
      {showFeedback && tab === "account" && account.notice && (
        <p className="social-message" role="status">
          <Check size={17} />
          {account.notice}
        </p>
      )}
      {account.online && viewError && (
        <p className="social-error" role="alert">
          {viewError}{" "}
          <Button
            variant="action"
            className="social-inline"
            disabled={disabled}
            onClick={refresh}
          >
            Try again
          </Button>
        </p>
      )}
      {tab === "account" && (
        <>
          <div className="social-heading">
            <UserRound size={21} />
            <div>
              <h3>{user ? user.username : "Sign in or create an account"}</h3>
              <p>
                {user
                  ? "Manage your passkeys."
                  : "Use a passkey to save your progress."}
              </p>
            </div>
          </div>
          {user && social && (
            <>
              {account.online &&
                !social.conflict &&
                social.syncState !== "off" && (
                  <p className="social-copy" role="status">
                    {
                      {
                        off: "",
                        loading: "Loading saved progress…",
                        saving: "Saving…",
                        saved: "Saved",
                        queued: "Waiting to save…",
                        conflict: "Choose a game to continue.",
                        error:
                          "Couldn't save. Your game is still on this device.",
                      }[social.syncState]
                    }
                  </p>
                )}
              {account.online && social.notice && (
                <p className="social-copy" role="status">
                  {social.notice}
                </p>
              )}
              {account.online && social.error && !social.conflict && (
                <p className="social-error" role="alert">
                  {social.error}
                </p>
              )}
              {account.online &&
                social.syncState === "error" &&
                !social.conflict && (
                  <Button
                    variant="action"
                    disabled={disabled}
                    onClick={() => void social.retrySync()}
                  >
                    Try saving again
                  </Button>
                )}
              {social.conflict && (
                <div className="social-confirm">
                  <p>Both games changed. Choose which one to continue.</p>
                  <p>
                    Current game: {pretty(social.conflict.local.game.score)}{" "}
                    points
                  </p>
                  <p>
                    Other device: {pretty(social.conflict.remote.game.score)}{" "}
                    points
                  </p>
                  <Button
                    variant="secondary"
                    disabled={disabled}
                    onClick={() => void social.keepLocal()}
                  >
                    Keep this game
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={disabled}
                    onClick={() => void social.useRemote()}
                  >
                    Use other game
                  </Button>
                </div>
              )}
            </>
          )}
          {!user ? (
            <>
              <p className="social-copy">
                Sign in to play across devices, add friends and join
                leaderboards.
              </p>
              <Button
                variant="default"
                disabled={disabled || !available}
                onClick={() => void account.authenticate()}
              >
                <KeyRound size={17} />
                Sign in with a passkey
              </Button>
              <div className="social-divider">New here?</div>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void account.authenticate(username.trim(), label.trim());
                }}
              >
                <label className="social-field">
                  Public username
                  <input
                    name="username"
                    required
                    minLength={3}
                    maxLength={24}
                    pattern="[A-Za-z0-9_]+"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    disabled={disabled || !available}
                    aria-describedby="social-username-help"
                  />
                </label>
                <p id="social-username-help" className="social-copy">
                  3–24 letters, numbers or underscores. Your username is public
                  and cannot be changed.
                </p>
                <label className="social-field">
                  Passkey label <span>(optional)</span>
                  <input
                    maxLength={60}
                    placeholder="For example, my phone"
                    value={label}
                    onChange={(event) => setLabel(event.target.value)}
                    disabled={disabled || !available}
                  />
                </label>
                <p className="social-caution">
                  Losing every passkey means losing access to your account. Add
                  a second passkey as a backup.
                </p>
                <Button
                  variant="secondary"
                  type="submit"
                  disabled={
                    disabled ||
                    !available ||
                    !/^[A-Za-z0-9_]{3,24}$/.test(username.trim())
                  }
                >
                  Create account with a passkey
                </Button>
              </form>
            </>
          ) : (
            <>
              <p className="social-caution">
                Losing every passkey means losing access to your account. Add a
                second passkey as a backup.
              </p>
              <div className="social-section-heading">
                <h4>Your passkeys</h4>
                <Button
                  variant="action"
                  className="social-inline"
                  disabled={disabled || loading}
                  onClick={refresh}
                >
                  <RefreshCw size={14} />
                  Refresh
                </Button>
              </div>
              {account.online && loading ? (
                <p role="status" className="social-copy">
                  Loading passkeys…
                </p>
              ) : passkeys.length ? (
                <ul className="social-list">
                  {passkeys.map((key) => (
                    <li key={key.id}>
                      <div>
                        <strong>{key.label || "Passkey"}</strong>
                        <small>
                          Added {new Date(key.createdAt).toLocaleDateString()}
                        </small>
                      </div>
                      {confirm === `key:${key.id}` ? (
                        <span className="social-row-actions">
                          <Button
                            variant="action"
                            className="social-danger"
                            disabled={disabled}
                            onClick={() =>
                              void account
                                .removePasskey(key.id)
                                .then((success) => {
                                  if (success) {
                                    setConfirm(null);
                                    refresh();
                                  }
                                })
                            }
                          >
                            Confirm remove
                          </Button>
                          <Button
                            variant="action"
                            className="social-inline"
                            onClick={() => setConfirm(null)}
                          >
                            Cancel
                          </Button>
                        </span>
                      ) : (
                        <Button
                          variant="action"
                          className="social-inline"
                          disabled={disabled || passkeys.length <= 1}
                          onClick={() => setConfirm(`key:${key.id}`)}
                        >
                          Remove
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                account.online &&
                !viewError && (
                  <p className="social-copy">
                    No passkeys loaded. Refresh to try again.
                  </p>
                )
              )}
              <p className="social-copy">
                Your last passkey cannot be removed.
              </p>
              <label className="social-field">
                New passkey label <span>(optional)</span>
                <input
                  maxLength={60}
                  value={label}
                  placeholder="For example, backup security key"
                  onChange={(event) => setLabel(event.target.value)}
                  disabled={disabled}
                />
              </label>
              <Button
                variant="secondary"
                disabled={disabled}
                onClick={async () => {
                  if (await account.addPasskey(label.trim())) {
                    setLabel("");
                    refresh();
                  }
                }}
              >
                <KeyRound size={17} />
                Add another passkey
              </Button>
              <div className="social-section-heading">
                <h4>Sign out</h4>
              </div>
              <p className="social-copy">
                Your account progress stays saved. You can keep playing on this
                device.
              </p>
              <Button
                variant="secondary"
                disabled={disabled}
                onClick={() => void account.logout()}
              >
                Sign out on this device
              </Button>
              {confirm === "logout-all" ? (
                <div className="social-confirm">
                  <p>
                    Sign out on every device? Other devices will need a passkey
                    to reconnect.
                  </p>
                  <Button
                    variant="secondary"
                    disabled={disabled}
                    onClick={() => void account.logout(true)}
                  >
                    Confirm sign out everywhere
                  </Button>
                  <Button
                    variant="action"
                    className="social-inline"
                    onClick={() => setConfirm(null)}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  variant="secondary"
                  disabled={disabled}
                  onClick={() => setConfirm("logout-all")}
                >
                  Sign out everywhere
                </Button>
              )}
            </>
          )}
        </>
      )}
      {tab === "friends" && (
        <>
          <div className="social-heading">
            <Users size={21} />
            <div>
              <h2>Friends</h2>
              <p>Add a friend by username.</p>
            </div>
          </div>
          {!user ? (
            <p className="social-copy">
              Sign in to add friends and manage requests.
              <Button variant="action" onClick={onAccount}>
                Open Account
              </Button>
            </p>
          ) : (
            <>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void mutate("Sending request…", "friends", "POST", {
                    username: friendName.trim(),
                  });
                }}
              >
                <label className="social-field">
                  Exact username
                  <input
                    value={friendName}
                    onChange={(event) => setFriendName(event.target.value)}
                    minLength={3}
                    maxLength={24}
                    required
                    pattern="[A-Za-z0-9_]+"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={disabled}
                  />
                </label>
                <Button
                  variant="secondary"
                  type="submit"
                  disabled={
                    disabled || !/^[A-Za-z0-9_]{3,24}$/.test(friendName.trim())
                  }
                >
                  Send friend request
                </Button>
                <Button
                  variant="action"
                  className="social-inline social-spaced"
                  disabled={
                    disabled || !/^[A-Za-z0-9_]{3,24}$/.test(friendName.trim())
                  }
                  onClick={() => setConfirm("block-name")}
                >
                  Block this username
                </Button>
                {confirm === "block-name" && (
                  <div className="social-confirm">
                    <p>
                      Block {friendName.trim()}? This also removes your
                      connection or pending request.
                    </p>
                    <Button
                      variant="action"
                      className="social-danger"
                      disabled={disabled}
                      onClick={() =>
                        void mutate("Blocking…", "friends/block", "POST", {
                          username: friendName.trim(),
                        })
                      }
                    >
                      Confirm block
                    </Button>
                    <Button
                      variant="action"
                      className="social-inline"
                      onClick={() => setConfirm(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                )}
              </form>
              <div className="social-section-heading">
                <h4>Connections & requests</h4>
                <Button
                  variant="action"
                  className="social-inline"
                  disabled={disabled || loading}
                  onClick={refresh}
                >
                  Refresh
                </Button>
              </div>
              {account.online && loading ? (
                <p role="status" className="social-copy">
                  Loading friends…
                </p>
              ) : friends.length ? (
                <ul className="social-list">
                  {friends.map((entry) => (
                    <li key={entry.id}>
                      <div>
                        <strong>{entry.user.username}</strong>
                        <small>
                          {
                            {
                              accepted: "Friends",
                              incoming: "Wants to be your friend",
                              outgoing: "Request sent",
                              blocked: "Blocked by you",
                            }[entry.status]
                          }
                        </small>
                      </div>
                      <div className="social-row-actions">
                        {entry.status === "incoming" && (
                          <>
                            <Button
                              variant="action"
                              className="social-inline"
                              disabled={disabled}
                              onClick={() => friendAction(entry, "accept")}
                            >
                              Accept
                            </Button>
                            <Button
                              variant="action"
                              className="social-inline"
                              disabled={disabled}
                              onClick={() => friendAction(entry, "remove")}
                            >
                              Decline
                            </Button>
                          </>
                        )}
                        {entry.status === "outgoing" && (
                          <Button
                            variant="action"
                            className="social-inline"
                            disabled={disabled}
                            onClick={() => friendAction(entry, "remove")}
                          >
                            Cancel request
                          </Button>
                        )}
                        {entry.status === "blocked" && (
                          <Button
                            variant="action"
                            className="social-inline"
                            disabled={disabled}
                            onClick={() => friendAction(entry, "unblock")}
                          >
                            Unblock
                          </Button>
                        )}
                        {entry.status === "accepted" &&
                          (confirm === `friend:${entry.id}` ? (
                            <>
                              <Button
                                variant="action"
                                className="social-danger"
                                disabled={disabled}
                                onClick={() => friendAction(entry, "remove")}
                              >
                                Confirm remove
                              </Button>
                              <Button
                                variant="action"
                                className="social-danger"
                                disabled={disabled}
                                onClick={() => friendAction(entry, "block")}
                              >
                                Block instead
                              </Button>
                              <Button
                                variant="action"
                                className="social-inline"
                                onClick={() => setConfirm(null)}
                              >
                                Cancel
                              </Button>
                            </>
                          ) : (
                            <Button
                              variant="action"
                              className="social-inline"
                              disabled={disabled}
                              onClick={() => setConfirm(`friend:${entry.id}`)}
                            >
                              Remove / block
                            </Button>
                          ))}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                account.online &&
                !viewError && (
                  <p className="social-empty">No friends or requests yet.</p>
                )
              )}
            </>
          )}
        </>
      )}
      {tab === "leaderboard" && (
        <>
          <div className="social-heading">
            <Trophy size={21} />
            <div>
              <h2>Leaderboards</h2>
              <p>Top 50. One best verified run per player.</p>
            </div>
          </div>
          <div
            className="social-tabs"
            role="tablist"
            aria-label="Leaderboard mode"
          >
            {(["classic", "daily"] as const).map((value) => (
              <Button
                key={value}
                variant="tab"
                role="tab"
                id={`leaderboard-tab-${value}`}
                aria-controls="leaderboard-results"
                aria-selected={mode === value}
                tabIndex={mode === value ? 0 : -1}
                onKeyDown={(event) => {
                  if (
                    !["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                      event.key,
                    )
                  )
                    return;
                  event.preventDefault();
                  const next =
                    event.key === "Home"
                      ? "classic"
                      : event.key === "End"
                        ? "daily"
                        : mode === "classic"
                          ? "daily"
                          : "classic";
                  setMode(next);
                  event.currentTarget.parentElement
                    ?.querySelector<HTMLButtonElement>(
                      `#leaderboard-tab-${next}`,
                    )
                    ?.focus();
                }}
                className={mode === value ? "chosen" : ""}
                onClick={() => setMode(value)}
              >
                {value === "classic" ? "Classic" : "Daily"}
              </Button>
            ))}
          </div>
          <div className="social-filters">
            <div className="social-scope" role="group" aria-label="Players">
              {(["global", "friends"] as const).map((value) => (
                <Button
                  key={value}
                  variant="action"
                  aria-pressed={scope === value}
                  disabled={value === "friends" && !user}
                  onClick={() => setScope(value)}
                >
                  {value === "global" ? "Everyone" : "Friends"}
                </Button>
              ))}
            </div>
            <Button
              variant="action"
              disabled={disabled || loading || !available}
              onClick={refresh}
              aria-label="Refresh leaderboard"
            >
              <RefreshCw size={16} /> Refresh
            </Button>
          </div>
          {mode === "daily" && <DailyCountdown className="social-copy" />}
          <div
            id="leaderboard-results"
            role="tabpanel"
            aria-labelledby={`leaderboard-tab-${mode}`}
            aria-busy={loading}
          >
            {!account.online ? null : loading ? (
              <p className="social-empty" role="status">
                Loading leaderboard…
              </p>
            ) : ranking?.entries.length ? (
              <ol className="social-ranks" aria-label="Top 50 scores">
                {ranking.entries.map((entry) => (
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
                        {pretty(entry.lines)} lines · {pretty(entry.moves)}{" "}
                        moves
                      </small>
                    </span>
                    <b>{pretty(entry.score)}</b>
                  </li>
                ))}
              </ol>
            ) : (
              ranking &&
              !viewError && <p className="social-empty">No scores yet.</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
