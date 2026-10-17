import { useState } from "react";
import { Users } from "lucide-react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import type { FriendEntry } from "../social-types";
import type { AccountController } from "./useAccount";
import { useSocialQuery } from "./useSocialQuery";

export default function FriendsPanel({
  account,
  onAccount,
}: {
  account: AccountController;
  onAccount?: () => void;
}) {
  const [friendName, setFriendName] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const user = account.session?.user;
  const disabled = !account.online || !account.ready || !!account.busy;
  const validName = /^[A-Za-z0-9_]{3,24}$/.test(friendName.trim());
  const query = useSocialQuery<{ friends: FriendEntry[] }>(
    account,
    "friends",
    !!user,
  );
  const friends = query.data?.friends ?? [];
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
      query.refresh();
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
    <>
      <div className="social-heading">
        <Users size={21} aria-hidden="true" />
        <div>
          <h2 className="font-bold">Friends</h2>
          <p>Add a friend by username.</p>
        </div>
      </div>
      {!user ? (
        <div className="social-copy flex flex-col gap-2.5">
          <p>Sign in to add friends and manage requests.</p>
          <Button
            variant="outline"
            size="lg"
            className="w-full"
            onClick={onAccount}
          >
            Open Account
          </Button>
        </div>
      ) : (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!disabled && validName)
                void mutate("Sending request…", "friends", "POST", {
                  username: friendName.trim(),
                });
            }}
          >
            <label className="social-field">
              Exact username
              <Input
                value={friendName}
                onChange={(event) => {
                  setFriendName(event.target.value);
                  setConfirm(null);
                }}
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
              size="lg"
              className="mt-2.5 w-full"
              type="submit"
              disabled={disabled || !validName}
            >
              Send friend request
            </Button>
            <Button
              variant="outline"
              size="lg"
              className="mt-2.5 w-full"
              disabled={disabled || !validName}
              onClick={() => setConfirm("block-name")}
            >
              Block this username
            </Button>
            {confirm === "block-name" && (
              <div className="social-confirm">
                <p>
                  Block {friendName.trim()}? This also removes your connection
                  or pending request.
                </p>
                <Button
                  variant="destructive"
                  disabled={disabled || !validName}
                  onClick={() =>
                    void mutate("Blocking…", "friends/block", "POST", {
                      username: friendName.trim(),
                    })
                  }
                >
                  Confirm block
                </Button>
                <Button variant="outline" onClick={() => setConfirm(null)}>
                  Cancel
                </Button>
              </div>
            )}
          </form>
          <div className="social-section-heading">
            <h4 className="font-bold">Connections & requests</h4>
            <Button
              variant="outline"
              disabled={disabled || query.loading}
              onClick={query.refresh}
            >
              Refresh
            </Button>
          </div>
          {query.error && (
            <p className="social-error" role="alert">
              {query.error}{" "}
              <Button
                variant="outline"
                disabled={disabled}
                onClick={query.refresh}
              >
                Try again
              </Button>
            </p>
          )}
          {account.online && query.loading ? (
            <p role="status" className="social-copy">
              Loading friends…
            </p>
          ) : friends.length ? (
            <ul className="social-list">
              {friends.map((entry) => {
                const name = entry.user.username;
                const confirming = (["remove", "block"] as const).find(
                  (action) => confirm === `${action}:${entry.id}`,
                );
                return (
                  <li key={entry.id}>
                    <div>
                      <strong>{name}</strong>
                      <small>
                        {confirming === "remove"
                          ? "Remove from your friends?"
                          : confirming === "block"
                            ? "Block this user? This also removes your connection."
                            : {
                                accepted: "Friends",
                                incoming: "Wants to be your friend",
                                outgoing: "Request sent",
                                blocked: "Blocked by you",
                              }[entry.status]}
                      </small>
                    </div>
                    <div className="social-row-actions">
                      {entry.status === "incoming" && (
                        <>
                          <Button
                            variant="secondary"
                            aria-label={`Accept friend request from ${name}`}
                            disabled={disabled}
                            onClick={() => friendAction(entry, "accept")}
                          >
                            Accept
                          </Button>
                          <Button
                            variant="outline"
                            aria-label={`Decline friend request from ${name}`}
                            disabled={disabled}
                            onClick={() => friendAction(entry, "remove")}
                          >
                            Decline
                          </Button>
                        </>
                      )}
                      {entry.status === "outgoing" && (
                        <Button
                          variant="outline"
                          aria-label={`Cancel friend request to ${name}`}
                          disabled={disabled}
                          onClick={() => friendAction(entry, "remove")}
                        >
                          Cancel request
                        </Button>
                      )}
                      {entry.status === "blocked" && (
                        <Button
                          variant="outline"
                          aria-label={`Unblock ${name}`}
                          disabled={disabled}
                          onClick={() => friendAction(entry, "unblock")}
                        >
                          Unblock
                        </Button>
                      )}
                      {entry.status === "accepted" &&
                        (confirming ? (
                          <>
                            <Button
                              variant="destructive"
                              aria-label={`Confirm ${confirming} ${name}`}
                              disabled={disabled}
                              onClick={() => friendAction(entry, confirming)}
                            >
                              {confirming === "remove"
                                ? "Confirm remove"
                                : "Confirm block"}
                            </Button>
                            <Button
                              variant="outline"
                              aria-label={`Cancel ${confirming} ${name}`}
                              onClick={() => setConfirm(null)}
                            >
                              Cancel
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              variant="outline"
                              aria-label={`Remove ${name} from friends`}
                              disabled={disabled}
                              onClick={() => setConfirm(`remove:${entry.id}`)}
                            >
                              Remove
                            </Button>
                            <Button
                              variant="outline"
                              aria-label={`Block ${name}`}
                              disabled={disabled}
                              onClick={() => setConfirm(`block:${entry.id}`)}
                            >
                              Block
                            </Button>
                          </>
                        ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            query.data &&
            !query.error && (
              <p className="social-empty my-3">No friends or requests yet.</p>
            )
          )}
        </>
      )}
    </>
  );
}
