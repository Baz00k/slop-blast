import {
  lazy,
  Suspense,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  Check,
  CircleHelp,
  Gamepad2,
  RotateCcw,
  Settings2,
  UserRound,
  X,
} from "lucide-react";
import { Outlet, useRouter, useRouterState } from "@tanstack/react-router";
import { cn } from "@/lib/utils";
import Modal from "@/components/Modal";
import { Button } from "@/components/ui/button";
import { APP_NAME } from "../app-name";
import { playSound, vibratePlacement } from "../audio";
import { loadGame } from "../games/client";
import type { GameId } from "../games/contract";
import { defaultMode, DEFAULT_GAME, type BaseRun } from "../games/game";
import { rememberGame } from "../games/last-game";
import { recordMove } from "../games/records";
import { games } from "../games/registry";
import { installPlatform } from "../install";
import type { Welcome } from "../moved";
import { gameAddress, gameTarget, type GameTarget } from "../navigation";
import type { SaveSnapshot } from "../social-types";
import type { GameStore } from "../social/proof";
import RankedFinish from "../social/RankedFinish";
import { useGameSocial } from "../social/useGameSocial";
import { gameKey, randomSeed, save } from "../storage";
import {
  AppContext,
  type AppContextValue,
  type PlatformContextValue,
} from "./app-context";
import { visitHeadline } from "./headline";
import { HeaderPageLink, MobileNavigation, Sidebar } from "./Navigation";
import UpdateNotice from "./UpdateNotice";

// Rarely opened, so they stay out of the first download.
const GameList = lazy(() => import("./GameList"));
const InstallPanel = lazy(() => import("./InstallPanel"));
const MovedPanel = lazy(() => import("./MovedPanel"));

export type Panel = "help" | "restart" | "install" | "games" | "moved" | null;

const titles = {
  help: "How to play",
  restart: "New game?",
  install: `Install ${APP_NAME}`,
  moved: `Slop Blast is now ${APP_NAME}`,
  games: "Games",
};

const notice =
  "fixed left-1/2 z-80 flex w-max max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-xs/normal text-foreground shadow-xl";

/** The saved run a target resumes, or a fresh deal. */
function openRun(store: GameStore, target: Omit<GameTarget, "game">): BaseRun {
  const { game } = store;
  const { mode, rules } = target;
  const seed = target.seed ?? randomSeed();
  const saved = store.loadGame(game.slot(mode, seed));
  return saved && (rules === undefined || saved.rulesVersion === rules)
    ? saved
    : game.newRun(mode, seed, rules);
}

/** Runs one game: its state, saving, syncing and records, and the page around
 * its board. App mounts a new one for each game. */
export default function GameHost({
  id,
  platform,
  welcome,
  panel,
  setPanel,
}: {
  id: GameId;
  platform: PlatformContextValue;
  welcome: Welcome | null;
  panel: Panel;
  setPanel: (panel: Panel) => void;
}) {
  const { store, ui } = use(loadGame(id));
  const { game } = store;
  const { meta } = game;
  const { account, accountsEnabled, settings } = platform;
  const router = useRouter();
  // Game routes pick the board's run; pages cover it without replacing it.
  const onGame = useRouterState({
    select: (state) => gameTarget(state.matches) !== null,
  });
  const [initial] = useState(() => {
    const session = store.loadSession();
    const routed = gameTarget(router.state.matches);
    // A page opened directly shows the last run behind it.
    const target =
      routed?.game === id
        ? routed
        : session && game.isSeeded(session.mode) && !game.isRanked(session.mode)
          ? session
          : { mode: session?.mode ?? defaultMode(meta) };
    return {
      mode: target.mode,
      run: openRun(store, target),
    };
  });
  const [headline] = useState(() =>
    visitHeadline(meta.headlines ?? [meta.title]),
  );
  const [mode, setMode] = useState(initial.mode);
  const [run, setRun] = useState(initial.run);
  const [epoch, setEpoch] = useState(0);
  const [stats, setStats] = useState(store.loadStats);
  const [toast, setToast] = useState("");
  // The best shown before the last run ended, so the game-over panel can
  // compare against it after records catch up with the final score.
  const [finishBest, setFinishBest] = useState<{
    score: number;
    previous: number;
  } | null>(null);
  const [storageWarning, setStorageWarning] = useState(false);
  const runRef = useRef(run);
  const modeRef = useRef(mode);
  useLayoutEffect(() => {
    runRef.current = run;
    modeRef.current = mode;
  }, [run, mode]);
  const closePanel = useCallback(() => setPanel(null), [setPanel]);

  const show = useCallback((nextMode: string, next: BaseRun) => {
    setRun(next);
    runRef.current = next;
    setMode(nextMode);
    modeRef.current = nextMode;
    setFinishBest(null);
    setEpoch((value) => value + 1);
  }, []);
  const adopt = useCallback(
    (snapshot: SaveSnapshot) => {
      show(snapshot.mode, snapshot.game);
      // Keep the address on the adopted run, unless a page covers the board.
      if (!gameTarget(router.state.matches)) return;
      const { seed, rulesVersion } = snapshot.game;
      void router.navigate({
        ...gameAddress(id, snapshot.mode, seed, rulesVersion),
        replace: true,
      });
    },
    [router, id, show],
  );
  const social = useGameSocial(store, account, mode, run, adopt);
  // Games without ranked modes have no account records, only this device's.
  const accountRecords = !!account.session?.user && !!meta.rankedModes.length;
  const records = accountRecords ? social.records : stats;
  // A run restored already over has no snapshot; a higher best still came
  // from another run, but an equal one may be this run's own score.
  const previousBest =
    finishBest?.score === run.score
      ? finishBest.previous
      : records && records.best! > run.score
        ? records.best!
        : null;
  const syncNeedsAttention = !!social.conflict || social.syncState === "error";
  const attention = (className?: string) =>
    syncNeedsAttention && (
      <span
        className={cn("account-attention", className)}
        role="status"
        aria-label="Save needs attention"
      />
    );

  useEffect(() => {
    if (onGame) rememberGame(id);
  }, [id, onGame]);
  useEffect(() => {
    // A stale tab must not overwrite a copy another tab explicitly adopted.
    if (!social.canPersistLocal()) return;
    save(gameKey(id, "session"), { mode, seed: run.seed });
    if (!save(gameKey(id, `game:${game.slot(mode, run.seed)}`), run))
      setStorageWarning(true);
    // Persist only game transitions, not coordinator feedback renders.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [run, mode]);
  useEffect(() => {
    save(gameKey(id, "stats"), stats);
  }, [id, stats]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(""), 3500);
    return () => clearTimeout(id);
  }, [toast]);

  function start(nextMode: string, next: BaseRun, resume: boolean) {
    social.transition(nextMode, next, resume);
    show(nextMode, next);
    setPanel(null);
  }
  /** Most modes deal a new seed; seeded ones replay theirs. */
  function restart() {
    const seeded = game.isSeeded(mode);
    start(
      mode,
      game.newRun(
        mode,
        seeded ? run.seed : randomSeed(),
        // A challenge keeps the rules it was shared or started with.
        seeded && !game.isRanked(mode) ? run.rulesVersion : undefined,
      ),
      false,
    );
  }
  function followRoute(target: GameTarget | null) {
    setPanel(null);
    const current = runRef.current;
    if (
      target?.game !== id ||
      (target.mode === modeRef.current &&
        (target.seed === undefined || target.seed === current.seed) &&
        (target.rules === undefined || target.rules === current.rulesVersion))
    )
      return;
    start(target.mode, openRun(store, target), true);
  }
  const followRouteRef = useRef(followRoute);
  useLayoutEffect(() => {
    followRouteRef.current = followRoute;
  });
  // onLoad runs inside the transition that commits the new route, so a game
  // route and its run render together. Pages leave the board as it was.
  useEffect(
    () =>
      router.subscribe("onLoad", () =>
        followRouteRef.current(gameTarget(router.state.matches)),
      ),
    [router],
  );
  function commit(next: BaseRun, move: unknown) {
    const current = runRef.current;
    // Record every successful move synchronously, outside React state updaters.
    social.recordMove(current, next, move);
    // Compare with the BEST shown in the header, never a hidden figure.
    if (next.over)
      setFinishBest(
        records ? { score: next.score, previous: records.best! } : null,
      );
    setRun(next);
    runRef.current = next;
    setStats((previous) => recordMove(game, previous, current, next));
  }
  function dispatch(move: unknown) {
    const next = game.play(runRef.current, move);
    if (!next) return null;
    commit(next, move);
    return game.stateOf(next);
  }
  function update(state: unknown) {
    if (!runRef.current.over) commit(game.update(runRef.current, state), null);
  }
  function feedback(strong: boolean, level = 1) {
    if (settings.sound) void playSound(strong, level);
    if (settings.haptics) vibratePlacement(strong);
  }

  const boardInFront = onGame && !panel;
  const context: AppContextValue = {
    ...platform,
    game: meta,
    social,
    records,
    recordsUnavailable: !account.online
      ? "offline"
      : syncNeedsAttention
        ? "sync"
        : null,
    mode,
    run,
    previousBest,
    boardInFront,
    restart,
    askRestart: () => setPanel("restart"),
  };
  return (
    <AppContext value={context}>
      <div
        className={cn(
          "app-shell min-h-(--app-height) bg-background text-foreground",
          "compact:flex compact:h-(--app-height) compact:min-h-0 compact:w-full compact:flex-col compact:overflow-hidden compact:overscroll-none compact:pt-[env(safe-area-inset-top)] compact:pr-[env(safe-area-inset-right)] compact:pb-[env(safe-area-inset-bottom)] compact:pl-[env(safe-area-inset-left)]",
          "compact:landscape:flex-row",
        )}
      >
        <Sidebar
          game={meta}
          accountsEnabled={accountsEnabled}
          attention={attention("-top-0.5 -right-0.5")}
          onInstall={platform.install}
        />

        <main
          className={cn(
            "ml-56 max-w-384 px-10 pt-9 pb-6 max-xl:ml-48 max-xl:px-6 max-xl:py-7",
            "compact:ml-0 compact:flex compact:min-h-0 compact:w-full compact:max-w-none compact:flex-1 compact:touch-none compact:flex-col compact:items-center compact:justify-center compact:overflow-hidden compact:px-2.5 compact:pt-2 compact:pb-0 compact:landscape:flex-row compact:landscape:p-2",
            // A page replaces the board and scrolls inside the main pane.
            !onGame &&
              "flex h-(--app-height) min-h-0 flex-col overflow-hidden compact:h-auto",
          )}
        >
          <header
            className={cn(
              "mx-auto mb-7 flex max-w-240 items-center justify-between gap-4 compact:m-0 compact:h-11 compact:shrink-0",
              "compact:portrait:w-full compact:portrait:max-w-118 compact:portrait:px-1",
              "compact:landscape:absolute compact:landscape:top-[env(safe-area-inset-top)] compact:landscape:right-[env(safe-area-inset-right)] compact:landscape:z-2 compact:landscape:w-22",
              // Account joins the header actions here and wraps them to two rows.
              accountsEnabled && "compact:landscape:h-22",
              !onGame && "w-full shrink-0",
            )}
          >
            <div className="compact:landscape:hidden">
              <h1 className="desktop-title mt-2.5 mb-2 font-display text-3xl font-bold tracking-tight compact:portrait:hidden">
                {headline}
              </h1>
              <h1 className="hidden font-display text-xl/6 font-bold tracking-tight compact:portrait:block">
                {onGame ? meta.title : APP_NAME}
              </h1>
            </div>
            <div
              className={cn(
                "flex items-center gap-1.5 compact:portrait:gap-0 compact:landscape:gap-0",
                accountsEnabled &&
                  "compact:landscape:w-22 compact:landscape:flex-wrap compact:landscape:justify-end",
              )}
            >
              {/* The sidebar holds Account and Settings wherever it is shown. */}
              {accountsEnabled && (
                <HeaderPageLink
                  to="/account"
                  label="Account"
                  icon={UserRound}
                  className="hidden compact:inline-flex compact:landscape:inline-flex"
                >
                  {attention()}
                </HeaderPageLink>
              )}
              <Button
                variant="ghost"
                size="icon-lg"
                aria-label="How to play"
                onClick={() => setPanel("help")}
              >
                <CircleHelp size={20} />
              </Button>
              {games.length > 1 && (
                <Button
                  variant="ghost"
                  size="icon-lg"
                  aria-label="Games"
                  onClick={() => setPanel("games")}
                >
                  <Gamepad2 size={20} />
                </Button>
              )}
              <HeaderPageLink
                to="/settings"
                label="Settings"
                icon={Settings2}
                className="hidden compact:inline-flex compact:landscape:inline-flex"
              />
            </div>
          </header>
          <div
            className={cn(
              // The board column also shrinks to keep the board on short screens.
              "mx-auto grid max-w-240 grid-cols-[minmax(18rem,min(35rem,calc(var(--app-height)-15.5rem)))_minmax(13rem,16rem)] items-start justify-center gap-7 max-xl:gap-5 max-lg:grid-cols-[minmax(0,32.5rem)]",
              "compact:m-0 compact:flex compact:min-h-0 compact:w-full compact:max-w-118 compact:flex-1 compact:items-center compact:justify-center compact:gap-0 compact:landscape:h-full compact:landscape:max-w-190",
            )}
            hidden={!onGame}
          >
            <ui.Board
              key={ui.persistent ? undefined : epoch}
              state={game.stateOf(run) as never}
              run={{ mode, seed: run.seed, rules: run.rulesVersion }}
              active={boardInFront && !run.over}
              dispatch={dispatch as never}
              update={update as never}
              feedback={feedback}
              toast={setToast}
              epoch={epoch}
            />
          </div>
          <Outlet />
          <MobileNavigation game={meta} accountsEnabled={accountsEnabled} />
        </main>

        {toast && (
          <div
            className={cn(
              notice,
              "bottom-6 compact:bottom-[max(0.75rem,env(safe-area-inset-bottom))]",
            )}
            role="status"
          >
            <Check size={17} />
            {toast}
            <Button
              variant="ghost"
              size="icon-lg"
              aria-label="Dismiss notification"
              onClick={() => setToast("")}
            >
              <X size={15} />
            </Button>
          </div>
        )}
        <RankedFinish
          finish={social.rankedFinish}
          account={account}
          game={meta}
          onView={(mode, scope) =>
            void router.navigate({
              to: "/leaderboards",
              search: {
                ...(id === DEFAULT_GAME ? {} : { game: id }),
                mode,
                scope,
              },
            })
          }
        />
        {storageWarning && (
          <div
            className={cn(
              notice,
              "top-[max(0.75rem,env(safe-area-inset-top))]",
            )}
            role="alert"
          >
            Storage is unavailable. This run won't survive closing the app.
            <Button
              variant="ghost"
              size="icon-lg"
              onClick={() => setStorageWarning(false)}
              aria-label="Dismiss storage warning"
            >
              <X size={16} />
            </Button>
          </div>
        )}

        {panel && (
          <Modal title={titles[panel]} onClose={closePanel}>
            {panel === "help" && <ui.Help onPlay={closePanel} />}
            {panel === "restart" && (
              <>
                <p className="mb-6 text-sm/relaxed text-muted-foreground">
                  Your current {run.score.toLocaleString()}-point run will be
                  replaced. Your records stay right here.
                </p>
                <Button size="lg" className="mt-5 w-full" onClick={restart}>
                  <RotateCcw size={17} />
                  {game.isSeeded(mode)
                    ? "Replay the same seed"
                    : "Start a new game"}
                </Button>
                <Button
                  variant="secondary"
                  size="lg"
                  className="mt-2.5 w-full"
                  onClick={closePanel}
                >
                  Keep this one going
                </Button>
              </>
            )}
            <Suspense>
              {panel === "games" && <GameList />}
              {panel === "moved" && (
                <MovedPanel
                  account={account}
                  welcome={welcome}
                  onClose={closePanel}
                />
              )}
              {panel === "install" && (
                <>
                  <InstallPanel platform={installPlatform()} />
                  <UpdateNotice {...platform.update} />
                </>
              )}
            </Suspense>
          </Modal>
        )}
      </div>
    </AppContext>
  );
}
