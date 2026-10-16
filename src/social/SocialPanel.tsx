import { useEffect, useState } from "react";
import {
  ArrowDownToLine,
  Check,
  Cloud,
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
  SaveSnapshot,
} from "../social-types";
import { MAX_REPLAY_MOVES } from "../game/replay";
import type { AccountController } from "./useAccount";
import type { GameSocialController } from "./useGameSocial";
import { errorMessage } from "./client";
import { downloadArchive, recentArchives } from "./proof";
import "./social.css";

type Tab = "account" | "friends" | "leaderboard" | "cloud";
const tabs = [
  ["account", "Account", UserRound],
  ["friends", "Friends", Users],
  ["leaderboard", "Ranks", Trophy],
  ["cloud", "Cloud", Cloud],
] as const;
const pretty = (number: number) => number.toLocaleString();
function Summary({
  snapshot,
  label,
}: {
  snapshot: SaveSnapshot | null;
  label: string;
}) {
  return (
    <div className="social-summary">
      <small>{label}</small>
      {snapshot ? (
        <>
          <strong>
            {pretty(snapshot.game.score)} <span>points</span>
          </strong>
          <span>
            {snapshot.mode === "daily"
              ? `Daily · ${snapshot.game.seed}`
              : snapshot.mode === "classic"
                ? "Classic"
                : "Friend challenge"}{" "}
            · {pretty(snapshot.game.moves)} moves
            {snapshot.game.over ? " · finished" : " · in progress"}
          </span>
        </>
      ) : (
        <span>No saved game yet</span>
      )}
    </div>
  );
}
export default function SocialPanel({
  account,
  social,
  snapshot,
  initialTab = "account",
}: {
  initialTab?: Tab;
  account: AccountController;
  social: GameSocialController;
  snapshot: SaveSnapshot;
}) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [username, setUsername] = useState("");
  const [label, setLabel] = useState("");
  const [friendName, setFriendName] = useState("");
  const [friends, setFriends] = useState<FriendEntry[]>([]);
  const [passkeys, setPasskeys] = useState<PasskeyEntry[]>([]);
  const [mode, setMode] = useState<"classic" | "daily">("classic");
  const [scope, setScope] = useState<"global" | "friends">("global");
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
  const refresh = () => setReload((value) => value + 1);
  useEffect(() => {
    setConfirm(null);
    setViewError("");
    setFriends([]);
    setPasskeys([]);
    setRanking(null);
  }, [user?.id, tab]);
  useEffect(() => {
    if (!available || (tab !== "leaderboard" && !user) || tab === "cloud")
      return;
    if (!account.online) {
      setLoading(false);
      setViewError("You're offline. Reconnect to load this view.");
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
    if (tab === "cloud" && user && available && account.online)
      void social.loadCloud();
  }, [tab, user?.id, available, account.online, social.loadCloud]);
  const mutate = async (
    description: string,
    path: string,
    method: string,
    body: unknown,
  ) => {
    const success = await account.run(description, async () => {
      await account.call(path, method, body);
    });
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
  const archives = recentArchives();
  return (
    <div className="social-panel">
      <nav className="social-tabs" aria-label="Account sections">
        {tabs.map(([id, name, Icon]) => (
          <Button
            key={id}
            className={tab === id ? "chosen" : ""}
            aria-label={id === "leaderboard" ? "Leaderboard" : undefined}
            aria-current={tab === id ? "page" : undefined}
            onClick={() => setTab(id)}
          >
            <Icon size={16} />
            <span>{name}</span>
          </Button>
        ))}
      </nav>
      {!account.online && (
        <p className="social-message" role="status">
          <WifiOff size={17} />
          Offline. The puzzle still works; account actions wait for a
          connection.
        </p>
      )}
      {!account.session && (
        <p className="social-message" role="status">
          {account.error || "Checking account availability…"}
          <Button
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
            <strong>Local play is always here.</strong>
            <p>
              Optional accounts aren't configured on this server. The operator
              needs to enable passkey accounts with a public origin and
              database. There's nothing you need to fix in your browser.
            </p>
          </div>
        </div>
      )}
      {account.busy && (
        <p className="social-message" role="status" aria-live="polite">
          {account.busy}
        </p>
      )}
      {account.error && account.session && (
        <p className="social-error" role="alert">
          {account.error}
        </p>
      )}
      {account.notice && (
        <p className="social-message" role="status">
          <Check size={17} />
          {account.notice}
        </p>
      )}
      {viewError && (
        <p className="social-error" role="alert">
          {viewError}{" "}
          <Button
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
              <h3>{user ? user.username : "A little more connected."}</h3>
              <p>
                {user
                  ? "Your account, without an email or password."
                  : "Play as a guest for as long as you like."}
              </p>
            </div>
          </div>
          {!user ? (
            <>
              <p className="social-copy">
                An optional passkey account brings friends, verified-score
                leaderboards and one cloud game across devices. Local games and
                records stay on this device unless you choose otherwise.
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
                  3–24 letters, numbers or underscores. This name is public on
                  leaderboards and to friends. Names are case-insensitive and
                  cannot be changed here.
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
                  No email recovery or recovery code. If you lose access to
                  every passkey, you lose this account. Add a second passkey
                  after signing up.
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
              <div className="social-note">
                <KeyRound size={20} />
                <div>
                  <strong>Keep a second way in.</strong>
                  <p>
                    No email recovery. A synced passkey may work on your other
                    devices; a second passkey or security key protects against
                    losing access to all of them.
                  </p>
                </div>
              </div>
              <div className="social-section-heading">
                <h4>Your passkeys</h4>
                <Button
                  className="social-inline"
                  disabled={disabled || loading}
                  onClick={refresh}
                >
                  <RefreshCw size={14} />
                  Refresh
                </Button>
              </div>
              {loading ? (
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
                            className="social-danger"
                            disabled={disabled}
                            onClick={() =>
                              void mutate(
                                "Removing passkey…",
                                "passkeys",
                                "DELETE",
                                { id: key.id },
                              )
                            }
                          >
                            Confirm remove
                          </Button>
                          <Button
                            className="social-inline"
                            onClick={() => setConfirm(null)}
                          >
                            Cancel
                          </Button>
                        </span>
                      ) : (
                        <Button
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
                !viewError && (
                  <p className="social-copy">
                    No passkeys loaded. Refresh to try again.
                  </p>
                )
              )}
              <p className="social-copy">
                Your last passkey cannot be removed. Adding or removing a key
                and signing out everywhere require recent verification.
              </p>
              <Button
                variant="secondary"
                disabled={disabled}
                onClick={() => void account.authenticate()}
              >
                <ShieldCheck size={17} />
                Verify my passkey again
              </Button>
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
                Your local game stays here. Cloud saving pauses and won't resume
                on another login without your choice.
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
                    className="social-inline"
                    onClick={() => setConfirm(null)}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  className="social-inline social-spaced"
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
              <h3>Your people.</h3>
              <p>Connect by exact public username. No directory or feed.</p>
            </div>
          </div>
          {!user ? (
            <p className="social-copy">
              Sign in in Account to send requests and see friends. Guest play
              needs no account.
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
                  className="social-inline"
                  disabled={disabled || loading}
                  onClick={refresh}
                >
                  Refresh
                </Button>
              </div>
              {loading ? (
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
                              className="social-inline"
                              disabled={disabled}
                              onClick={() => friendAction(entry, "accept")}
                            >
                              Accept
                            </Button>
                            <Button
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
                            className="social-inline"
                            disabled={disabled}
                            onClick={() => friendAction(entry, "remove")}
                          >
                            Cancel request
                          </Button>
                        )}
                        {entry.status === "blocked" && (
                          <Button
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
                                className="social-danger"
                                disabled={disabled}
                                onClick={() => friendAction(entry, "remove")}
                              >
                                Confirm remove
                              </Button>
                              <Button
                                className="social-danger"
                                disabled={disabled}
                                onClick={() => friendAction(entry, "block")}
                              >
                                Block instead
                              </Button>
                              <Button
                                className="social-inline"
                                onClick={() => setConfirm(null)}
                              >
                                Cancel
                              </Button>
                            </>
                          ) : (
                            <Button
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
                !viewError && (
                  <p className="social-empty">
                    No friends or requests yet. Invite someone who knows your
                    username.
                  </p>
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
              <h3>A little friendly competition.</h3>
              <p>Top 50. One best verified run per player.</p>
            </div>
          </div>
          <div className="social-filters">
            <label>
              Mode
              <select
                value={mode}
                onChange={(event) => setMode(event.target.value as typeof mode)}
              >
                <option value="classic">Classic</option>
                <option value="daily">Daily</option>
              </select>
            </label>
            <label>
              Players
              <select
                value={scope}
                onChange={(event) =>
                  setScope(event.target.value as typeof scope)
                }
              >
                <option value="global">Everyone</option>
                <option value="friends" disabled={!user}>
                  Friends + me
                </option>
              </select>
            </label>
            <Button
              className="social-inline"
              disabled={disabled || loading || !available}
              onClick={refresh}
              aria-label="Refresh leaderboard"
            >
              <RefreshCw size={17} />
            </Button>
          </div>
          {mode === "daily" && (
            <p className="social-copy">
              Daily ranks use the current UTC day
              {ranking?.day ? `: ${ranking.day}` : ""}. The seed is public;
              replay verification isn't a claim of bot-proof play.
            </p>
          )}
          <div aria-busy={loading}>
            {loading ? (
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
              !viewError && (
                <p className="social-empty">
                  No verified scores yet. A fresh ranked run could be the first.
                </p>
              )
            )}
          </div>
          <div className="social-section-heading">
            <h4>Play a ranked run</h4>
            <ShieldCheck size={17} />
          </div>
          <p className="social-copy">
            Start a server-seeded game while signed in. Finish it, then
            explicitly submit the complete move log. Existing local or imported
            scores can't be submitted. Ranked logs support up to{" "}
            {pretty(MAX_REPLAY_MOVES)} moves; beyond that, play continues
            unranked without an endless-play limit.
          </p>
          {social.rankNotice && (
            <p className="social-message" role="status">
              {social.rankNotice}
            </p>
          )}
          {social.ranked && (
            <Button
              className="social-inline"
              disabled={disabled || social.syncState === "saving"}
              onClick={() => setConfirm("unranked")}
            >
              Continue this game unranked
            </Button>
          )}
          {confirm === "unranked" && (
            <div className="social-confirm">
              <p>
                Drop the ranked move log? Your game stays playable and
                cloud-saveable, but this run can no longer submit a score. This
                can help when a ranked run has expired.
              </p>
              <Button
                variant="secondary"
                onClick={() => {
                  social.continueUnranked();
                  setConfirm(null);
                }}
              >
                Confirm continue unranked
              </Button>
              <Button
                className="social-inline"
                onClick={() => setConfirm(null)}
              >
                Keep ranked proof
              </Button>
            </div>
          )}
          {social.canSubmit && (
            <Button
              variant="default"
              disabled={disabled}
              onClick={() => void social.submitScore()}
            >
              Submit verified score · {pretty(snapshot.game.score)}
            </Button>
          )}
          {!user && (
            <p className="social-copy">
              Sign in in Account to start ranked games. Ordinary New game always
              works offline.
            </p>
          )}
          {confirm === "ranked" ? (
            <div className="social-confirm">
              <strong>Replace your current game?</strong>
              <p>
                Your {pretty(snapshot.game.score)}-point,{" "}
                {pretty(snapshot.game.moves)}-move {snapshot.mode} game will be
                archived locally first. Cloud saving pauses until you choose
                this new game. Start a ranked {mode} run?
              </p>
              <Button
                variant="default"
                disabled={disabled}
                onClick={async () => {
                  if (await social.startRanked(mode)) setConfirm(null);
                }}
              >
                Confirm start ranked {mode}
              </Button>
              <Button
                className="social-inline social-spaced"
                onClick={() => setConfirm(null)}
              >
                Keep this game
              </Button>
            </div>
          ) : (
            <Button
              variant="secondary"
              disabled={disabled || !user || !available}
              onClick={() => setConfirm("ranked")}
            >
              <Trophy size={17} />
              Start ranked {mode} game
            </Button>
          )}
        </>
      )}
      {tab === "cloud" && (
        <>
          <div className="social-heading">
            <Cloud size={21} />
            <div>
              <h3>A game that comes with you.</h3>
              <p>
                Optional. Only your active game, not settings or old records.
              </p>
            </div>
          </div>
          <p className="social-copy">
            Nothing uploads just because you sign in. Choose which game belongs
            to this account; then moves save automatically. Starting or
            switching games pauses sync until you choose again. Local play
            always works offline.
          </p>
          {!user ? (
            <p className="social-copy">
              Sign in in Account to choose a cloud game. Your local game won't
              be uploaded automatically.
            </p>
          ) : (
            <>
              <p
                className={`social-sync-status ${social.syncState === "conflict" ? "social-error" : ""}`}
                role="status"
              >
                {
                  {
                    off: "Cloud saving is off for this game.",
                    loading: "Checking your cloud save…",
                    ready: "Choose a game below to turn on cloud saving.",
                    saving: "Saving to cloud…",
                    saved: "Cloud saving is on. Your game is saved.",
                    queued: account.online
                      ? "Sign-in is refreshing. The exact pending save will retry automatically for this account."
                      : "Offline changes are waiting on this device. They'll sync when reconnected, for this account only.",
                    conflict: "Sync paused: two copies changed.",
                    error: "Cloud saving paused. Your local game is safe.",
                  }[social.syncState]
                }
              </p>
              {social.syncError && (
                <p className="social-error" role="alert">
                  {social.syncError}
                </p>
              )}
              <div className="social-summaries">
                <Summary
                  label="This device · active game"
                  snapshot={snapshot}
                />
                <Summary
                  label={`Cloud · ${user.username}${social.cloud ? ` · revision ${social.cloud.revision}` : ""}`}
                  snapshot={social.cloud?.snapshot ?? null}
                />
              </div>
              <Button
                variant="secondary"
                disabled={
                  disabled ||
                  social.syncState === "saving" ||
                  social.syncState === "loading"
                }
                onClick={() => void social.loadCloud()}
              >
                <RefreshCw size={16} />
                Refresh cloud copy
              </Button>
              {social.syncState === "error" && (
                <Button
                  variant="secondary"
                  disabled={disabled}
                  onClick={social.retrySync}
                >
                  Retry pending save
                </Button>
              )}
              {social.cloud && (
                <>
                  <Button
                    variant="secondary"
                    disabled={
                      disabled ||
                      social.syncState === "saving" ||
                      social.syncState === "loading" ||
                      !social.cloud.snapshot
                    }
                    onClick={() => setConfirm("resume-cloud")}
                  >
                    Resume cloud game
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={
                      disabled ||
                      social.syncState === "saving" ||
                      social.syncState === "loading"
                    }
                    onClick={() => setConfirm("upload-local")}
                  >
                    Use this device's game
                  </Button>
                  {(confirm === "resume-cloud" ||
                    confirm === "upload-local") && (
                    <div className="social-confirm">
                      <strong>
                        {confirm === "resume-cloud"
                          ? "Replace this device's active game?"
                          : "Replace the cloud game with this device's game?"}
                      </strong>
                      <p>
                        {confirm === "resume-cloud"
                          ? "The current local game will be archived before adopting the cloud copy."
                          : "The displayed cloud copy will be archived locally before uploading. If another device changed it, saving pauses instead of overwriting."}{" "}
                        This enables automatic cloud saving for this account and
                        game.
                      </p>
                      <Button
                        variant="default"
                        disabled={disabled || social.syncState === "saving"}
                        onClick={async () => {
                          if (
                            await (confirm === "resume-cloud"
                              ? social.resumeCloud()
                              : social.uploadLocal())
                          )
                            setConfirm(null);
                        }}
                      >
                        Confirm{" "}
                        {confirm === "resume-cloud"
                          ? "resume cloud"
                          : "upload this game"}
                      </Button>
                      <Button
                        className="social-inline social-spaced"
                        onClick={() => setConfirm(null)}
                      >
                        Keep both unchanged
                      </Button>
                    </div>
                  )}
                </>
              )}
              <Button
                className="social-inline social-spaced"
                disabled={!!account.busy || social.syncState === "saving"}
                onClick={social.stopSync}
              >
                Turn off automatic cloud saving
              </Button>
            </>
          )}
        </>
      )}
      {(social.archive || archives.length > 0) && (
        <details className="social-archives">
          <summary>Preserved game copies ({archives.length})</summary>
          <p className="social-copy">
            The latest five copies are available here after reload. Download,
            then use Settings → Import saves to restore. Downloads restore as
            unranked games; your personal records and preferences are unchanged.
          </p>
          {archives.map((copy, index) => (
            <div
              className="social-archive-row"
              key={`${copy.savedAt}:${index}`}
            >
              <span>
                {copy.snapshot.mode} · {pretty(copy.snapshot.game.score)} points
                <small>{new Date(copy.savedAt).toLocaleString()}</small>
              </span>
              <Button
                className="social-inline"
                onClick={() => {
                  try {
                    downloadArchive(copy);
                  } catch (error) {
                    account.setError(errorMessage(error));
                  }
                }}
                aria-label={`Download preserved ${copy.snapshot.mode} game with ${copy.snapshot.game.score} points`}
              >
                <ArrowDownToLine size={16} />
                Download
              </Button>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
