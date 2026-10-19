import { useId, useState } from "react";
import { KeyRound, RefreshCw, UserRound } from "lucide-react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import type { PasskeyEntry } from "../social-types";
import type { AccountController } from "./useAccount";
import type { AccountSync } from "./SocialPanel";
import { useSocialQuery } from "./useSocialQuery";

export default function AccountPanel({
  account,
  social,
}: {
  account: AccountController;
  social?: AccountSync;
}) {
  const [username, setUsername] = useState("");
  const [label, setLabel] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const usernameHelp = useId();
  const user = account.session?.user;
  const disabled = !account.online || !account.ready || !!account.busy;
  const available = !!account.session?.enabled;
  const query = useSocialQuery<{ passkeys: PasskeyEntry[] }>(
    account,
    "passkeys",
    !!user,
  );
  const passkeys = query.data?.passkeys ?? [];

  return (
    <>
      <div className="social-heading">
        <UserRound size={21} aria-hidden="true" />
        <div>
          <h3 className="font-bold">
            {user ? user.username : "Sign in or create an account"}
          </h3>
          <p>
            {user
              ? "Manage your passkeys."
              : "Use a passkey to save your progress."}
          </p>
        </div>
      </div>
      {user && social && (
        <>
          {account.online && !social.conflict && social.syncState !== "off" && (
            <p className="social-copy" role="status">
              {
                {
                  off: "",
                  loading: "Loading your saved game…",
                  saving: "Saving your game…",
                  saved: "Your current game is saved to your account.",
                  queued: "Your game is waiting to save to your account…",
                  conflict: "Choose a game to continue.",
                  error:
                    "Couldn't save your game to your account. It is still on this device.",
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
                variant="ghost"
                disabled={disabled}
                onClick={() => social.retrySync()}
              >
                Try saving again
              </Button>
            )}
          {social.conflict && (
            <div className="social-confirm">
              <p>Both games changed. Choose which one to continue.</p>
              <p>
                Current game:{" "}
                {social.conflict.local.game.score.toLocaleString()} points
              </p>
              <p>
                Other device:{" "}
                {social.conflict.remote.game.score.toLocaleString()} points
              </p>
              <Button
                variant="secondary"
                size="lg"
                className="mt-2.5 w-full"
                disabled={disabled}
                onClick={() => social.keepLocal()}
              >
                Keep this game
              </Button>
              <Button
                variant="secondary"
                size="lg"
                className="mt-2.5 w-full"
                disabled={disabled}
                onClick={() => social.adoptRemote()}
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
            Sign in to play across devices, add friends and join leaderboards.
          </p>
          <Button
            size="lg"
            className="mt-5 w-full"
            disabled={disabled || !available}
            onClick={() => void account.authenticate()}
          >
            <KeyRound size={17} aria-hidden="true" /> Sign in with a passkey
          </Button>
          <div className="social-divider">New here?</div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!disabled && available)
                void account.authenticate(username.trim(), label.trim());
            }}
          >
            <label className="social-field">
              Public username
              <Input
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
                aria-describedby={usernameHelp}
              />
            </label>
            <p id={usernameHelp} className="social-copy">
              3–24 letters, numbers or underscores. Your username is public and
              cannot be changed.
            </p>
            <label className="social-field">
              <div>
                Passkey label <span>(optional)</span>
              </div>
              <Input
                maxLength={60}
                placeholder="For example, my phone"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                disabled={disabled || !available}
              />
            </label>
            <p className="social-caution mb-3">
              Losing every passkey means losing access to your account. Add a
              second passkey as a backup.
            </p>
            <Button
              variant="secondary"
              size="lg"
              className="mt-2.5 w-full"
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
          {passkeys.length <= 1 && (
            <p className="social-caution mb-3">
              Losing every passkey means losing access to your account. Add a
              second passkey as a backup.
            </p>
          )}
          <div className="social-section-heading">
            <h4 className="font-bold">Your passkeys</h4>
            <Button
              variant="ghost"

              disabled={disabled || query.loading || query.refreshing}
              onClick={query.refresh}
            >
              <RefreshCw size={14} aria-hidden="true" /> Refresh
            </Button>
          </div>
          {query.error && (
            <p className="social-error" role="alert">
              {query.error}{" "}
              <Button
                variant="ghost"
                disabled={disabled}
                onClick={query.refresh}
              >
                Try again
              </Button>
            </p>
          )}
          {account.online && query.loading ? (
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
                        variant="destructive"

                        disabled={disabled}
                        onClick={async () => {
                          if (await account.removePasskey(key.id)) {
                            setConfirm(null);
                            query.refresh();
                          }
                        }}
                      >
                        Confirm remove
                      </Button>
                      <Button
                        variant="ghost"

                        onClick={() => setConfirm(null)}
                      >
                        Cancel
                      </Button>
                    </span>
                  ) : (
                    <Button
                      variant="ghost"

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
            query.data &&
            !query.error && (
              <p className="social-copy">
                No passkeys loaded. Refresh to try again.
              </p>
            )
          )}
          {passkeys.length === 1 && (
            <p className="social-copy">Your last passkey cannot be removed.</p>
          )}
          <label className="social-field">
            <div>
              New passkey label <span>(optional)</span>
            </div>
            <Input
              maxLength={60}
              value={label}
              placeholder="For example, backup security key"
              onChange={(event) => setLabel(event.target.value)}
              disabled={disabled}
            />
          </label>
          <Button
            variant="secondary"
            size="lg"
            className="mt-2.5 w-full"
            disabled={disabled}
            onClick={async () => {
              if (await account.addPasskey(label.trim())) {
                setLabel("");
                query.refresh();
              }
            }}
          >
            <KeyRound size={17} aria-hidden="true" /> Add another passkey
          </Button>
          <div className="social-section-heading">
            <h4 className="font-bold">Sign out</h4>
          </div>
          <p className="social-copy">
            Your account progress stays saved. You can keep playing on this
            device.
          </p>
          <Button
            variant="secondary"
            size="lg"
            className="mt-2.5 w-full"
            disabled={disabled}
            onClick={() => void account.logout()}
          >
            Sign out on this device
          </Button>
          {confirm === "logout-all" ? (
            <div className="social-confirm">
              <p>
                Sign out on every device? Other devices will need a passkey to
                reconnect.
              </p>
              <Button
                variant="destructive"

                disabled={disabled}
                onClick={() => void account.logout(true)}
              >
                Confirm sign out everywhere
              </Button>
              <Button
                variant="ghost"

                onClick={() => setConfirm(null)}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              variant="secondary"
              size="lg"
              className="mt-2.5 w-full"
              disabled={disabled}
              onClick={() => setConfirm("logout-all")}
            >
              Sign out everywhere
            </Button>
          )}
        </>
      )}
    </>
  );
}
