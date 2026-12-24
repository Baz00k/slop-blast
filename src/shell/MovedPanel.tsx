import { ArrowUpRight, UserRound } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { APP_NAME } from "../app-name";
import { hasOwnStorage } from "../install";
import { moveAddress, type Welcome } from "../moved";
import type { AccountController } from "../social/useAccount";

const text = "mb-4 text-sm/relaxed text-muted-foreground";

/** Explains the move: in an installed app that still opens the old address, or
 * once at the new one, after the games arrived. */
export default function MovedPanel({
  account,
  welcome,
  onClose,
}: {
  account: AccountController;
  welcome: Welcome | null;
  onClose: () => void;
}) {
  const { movedTo, user } = account.session ?? {};
  if (!movedTo)
    return (
      <>
        <p className={text}>
          Same games, new address.{" "}
          {welcome === "account" && !user
            ? "Sign in with your usual passkey to get your saved game, friends and scores back."
            : "Everything on this device came along, so you can pick up where you left off."}
        </p>
        {welcome === "account" && !user && (
          <Link
            to="/account"
            onClick={onClose}
            className={cn(buttonVariants({ size: "lg" }), "mb-2.5 w-full")}
          >
            <UserRound size={17} /> Sign in
          </Link>
        )}
        <Button
          variant="secondary"
          size="lg"
          className="w-full"
          onClick={onClose}
        >
          Keep playing
        </Button>
      </>
    );
  const separate = hasOwnStorage();
  return (
    <>
      <p className={text}>
        It has a new home at <strong>{new URL(movedTo).host}</strong>, with room
        for more games. Install it from there, then remove this app.
      </p>
      <p className={text}>
        {separate
          ? user
            ? "Open that address in Safari and add it to your Home Screen or Dock. Sign in there with the same passkey: your saved game, friends and scores are waiting."
            : "This app can't hand over its games on Apple devices. To keep your current game, create an account here first, then open that address in Safari and sign in. Records kept only on this device stay behind."
          : user
            ? "Your games on this device come along. Sign in there with the same passkey."
            : "Your games and records on this device come along."}
      </p>
      {separate && !user && (
        <Link
          to="/account"
          onClick={onClose}
          className={cn(buttonVariants({ size: "lg" }), "mb-2.5 w-full")}
        >
          <UserRound size={17} /> Create an account
        </Link>
      )}
      <a
        href={moveAddress(movedTo)}
        className={cn(
          buttonVariants({
            variant: separate && !user ? "secondary" : "default",
            size: "lg",
          }),
          "w-full",
        )}
      >
        <ArrowUpRight size={17} /> Open {APP_NAME}
      </a>
    </>
  );
}
