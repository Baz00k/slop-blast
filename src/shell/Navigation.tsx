import {
  ArrowDownToLine,
  ChevronRight,
  Crown,
  Grid2X2,
  Settings2,
  Sun,
  Trophy,
  UserRound,
  Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  Link,
  useCanGoBack,
  useMatchRoute,
  useRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/components/ui/button";
import { version } from "../../package.json";
import type { GameMeta } from "../games/contract";
import { DEFAULT_GAME, defaultMode, isSeeded } from "../games/game";

type NavLayout = "sidebar" | "mobile";

function NavLink({
  layout,
  icon: Icon,
  label,
  badge,
  ...target
}: {
  layout: NavLayout;
  to:
    | "/"
    | "/daily"
    | "/leaderboards"
    | "/friends"
    | "/records"
    | "/account"
    | "/settings"
    | "/play/$game";
  params?: { game: string };
  search?: { mode?: string };
  /** Modes share an address and differ in its search. */
  exactSearch?: boolean;
  icon: LucideIcon;
  label: string;
  badge?: ReactNode;
}) {
  const { exactSearch = false, ...link } = target;
  return (
    <Link
      {...link}
      // Keep a status badge out of the link's name.
      aria-label={label}
      // Filters and share-link seeds stay within the same place.
      activeOptions={{ exact: true, includeSearch: exactSearch }}
      className={cn(
        buttonVariants({ variant: "ghost", size: "lg" }),
        "text-muted-foreground aria-[current=page]:text-accent",
        layout === "sidebar"
          ? "w-full justify-start gap-3 px-3.5 text-[13px] aria-[current=page]:bg-accent-soft"
          : "h-auto min-h-11 min-w-0 flex-1 flex-col gap-0.5 px-0.5 py-1 text-[10px] leading-3.5",
      )}
    >
      <span className="relative">
        <Icon className={layout === "sidebar" ? "size-5" : "size-4.5"} />
        {badge}
      </span>
      <span>{label}</span>
    </Link>
  );
}

/** A header shortcut to a page. On its page it closes it again: an installed
 * app has no browser Back button. */
export function HeaderPageLink({
  to,
  label,
  icon: Icon,
  className,
  children,
}: {
  to: "/account" | "/settings";
  label: string;
  icon: LucideIcon;
  className?: string;
  children?: ReactNode;
}) {
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const open = !!useMatchRoute()({ to });
  const classes = cn(
    buttonVariants({ variant: "ghost", size: "icon-lg" }),
    "relative",
    className,
  );
  return open ? (
    <Button
      variant="ghost"
      size="icon-lg"
      className={cn(classes, "text-accent")}
      aria-label={`Close ${label}`}
      onClick={() => {
        if (canGoBack) router.history.back();
        else void router.navigate({ to: "/" });
      }}
    >
      <Icon size={20} />
      {children}
    </Button>
  ) : (
    <Link to={to} className={classes} aria-label={label}>
      <Icon size={20} />
      {children}
    </Link>
  );
}

/** The active game's modes. Blast's keep the addresses they always had. */
function GameLinks({ layout, game }: { layout: NavLayout; game: GameMeta }) {
  if (game.id === DEFAULT_GAME)
    return (
      <>
        <NavLink layout={layout} to="/" icon={Grid2X2} label="Classic" />
        <NavLink layout={layout} to="/daily" icon={Sun} label="Daily" />
      </>
    );
  const modes = Object.entries(game.modes).filter(
    ([mode]) => !isSeeded(game, mode),
  );
  return modes.map(([mode, label]) => (
    <NavLink
      key={mode}
      layout={layout}
      to="/play/$game"
      params={{ game: game.id }}
      search={mode === defaultMode(game) ? {} : { mode }}
      exactSearch
      icon={Grid2X2}
      label={modes.length > 1 ? label : game.title}
    />
  ));
}

type NavigationProps = {
  game: GameMeta;
  accountsEnabled: boolean;
};

export function Sidebar({
  game,
  accountsEnabled,
  attention,
  onInstall,
}: NavigationProps & { attention: ReactNode; onInstall?: () => void }) {
  return (
    <aside className="fixed inset-y-0 left-0 z-3 flex w-56 flex-col border-r border-border bg-card px-5 pt-8 pb-6 max-xl:w-48 max-xl:px-3.5 compact:hidden">
      <Link
        className="flex items-center gap-2.5 font-display text-2xl font-extrabold tracking-tighter whitespace-nowrap max-xl:gap-2"
        to="/"
        aria-label="Slop Blast home"
      >
        <img src="/icon.svg" alt="" className="size-9 rounded-lg" />
        <span>
          slop<span className="font-medium">blast</span>
          <span className="text-accent">.</span>
        </span>
      </Link>
      <nav aria-label="Main navigation" className="mt-8 flex flex-col gap-2">
        <GameLinks layout="sidebar" game={game} />
        {accountsEnabled && (
          <>
            <NavLink
              layout="sidebar"
              to="/leaderboards"
              icon={Trophy}
              label="Leaderboards"
            />
            <NavLink
              layout="sidebar"
              to="/friends"
              icon={Users}
              label="Friends"
            />
          </>
        )}
        <NavLink layout="sidebar" to="/records" icon={Crown} label="Records" />
        {accountsEnabled && (
          <NavLink
            layout="sidebar"
            to="/account"
            icon={UserRound}
            label="Account"
            badge={attention}
          />
        )}
        <NavLink
          layout="sidebar"
          to="/settings"
          icon={Settings2}
          label="Settings"
        />
      </nav>
      <div className="mt-auto">
        {onInstall && (
          <Button
            variant="outline"
            size="lg"
            className="w-full justify-start gap-2.5 text-[11px]"
            onClick={onInstall}
          >
            <ArrowDownToLine /> Install the app{" "}
            <ChevronRight className="ml-auto" />
          </Button>
        )}
        <div className="mx-1 mt-6 text-2xs text-muted-foreground">
          Slop Blast {version}
        </div>
      </div>
    </aside>
  );
}

export function MobileNavigation({ game, accountsEnabled }: NavigationProps) {
  return (
    <nav
      className={cn(
        "hidden compact:mx-auto compact:flex compact:h-13 compact:w-full compact:max-w-118 compact:shrink-0 compact:items-center compact:justify-around compact:px-1.5 compact:py-0.5",
        "compact:landscape:mt-11 compact:landscape:h-[calc(100%-2.75rem)] compact:landscape:w-18 compact:landscape:flex-col compact:landscape:justify-center compact:landscape:gap-1.5 compact:landscape:px-0.5 compact:landscape:py-1.5",
        // Clear the taller header that Account adds in landscape.
        accountsEnabled &&
          "compact:landscape:mt-22 compact:landscape:h-[calc(100%-5.5rem)] compact:landscape:gap-0",
      )}
      aria-label="Mobile navigation"
    >
      <GameLinks layout="mobile" game={game} />
      {accountsEnabled && (
        <>
          <NavLink
            layout="mobile"
            to="/leaderboards"
            icon={Trophy}
            label="Leaderboards"
          />
          <NavLink layout="mobile" to="/friends" icon={Users} label="Friends" />
        </>
      )}
      <NavLink layout="mobile" to="/records" icon={Crown} label="Records" />
    </nav>
  );
}
