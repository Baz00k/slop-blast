import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ArrowDownToLine,
  Check,
  ChevronRight,
  CircleHelp,
  Crown,
  Flame,
  Grid2X2,
  Palette,
  Play,
  RotateCcw,
  Settings2,
  Share2,
  Sparkles,
  Sun,
  Trophy,
  Volume2,
  VolumeX,
  UserRound,
  Users,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Link,
  Outlet,
  useCanGoBack,
  useMatchRoute,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { AppContext, type AppContextValue } from "./app-context";
import {
  gameTarget,
  linkRules,
  type GameMode,
  type GameTarget,
} from "./navigation";
import { useRegisterSW } from "virtual:pwa-register/react";
import {
  RULES_VERSION,
  canPlace,
  newGame,
  placePiece,
  previewLines,
  type GameState,
} from "./game/engine";
import {
  loadGame,
  loadSettings,
  loadStats,
  randomSeed,
  read,
  save,
} from "./storage";
import { playSound, unlockAudio, vibratePlacement } from "./audio";
import Modal from "@/components/Modal";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import GameRail from "@/components/game/GameRail";
import HelpPanel from "@/components/game/HelpPanel";
import PieceView from "@/components/game/PieceView";
import { blockColor, blockMaterial } from "@/components/game/block";
import Score from "@/components/game/Score";
import UpdateNotice from "@/components/game/UpdateNotice";
import { dragLift, dragPosition, visitHeadline } from "./interaction";
import { isStandalone } from "./install";
import { nextSkin, validAppearance, type Appearance } from "./skins";
import { version } from "../package.json";
import { useAccount } from "./social/useAccount";
import { useGameSocial } from "./social/useGameSocial";
import DailyCountdown from "./social/DailyCountdown";
import RankedFinish from "./social/RankedFinish";
import { initialDailySeed } from "./social/proof";
import type { SaveSnapshot } from "./social-types";

type Mode = GameMode;
type Panel = "help" | "restart" | "install" | "share" | null;
type Drag = {
  pointerId: number;
  index: number;
  x: number;
  y: number;
  touch: boolean;
  cell: number;
  lift: number;
  moved: boolean;
  startX: number;
  startY: number;
};
type InstallEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
};
const format = (n: number) => n.toLocaleString();
type Session = { mode: Mode; seed: number };
const keyFor = (mode: Mode, seed?: number) =>
  mode === "classic" ? "classic" : `${mode}:${seed}`;

/** The saved game a target resumes, or a fresh deal. */
function loadSession(target: GameTarget, lastDaily?: number): GameState {
  const seed =
    target.seed ??
    (target.mode === "daily" ? initialDailySeed(lastDaily) : randomSeed());
  const saved = loadGame(keyFor(target.mode, seed));
  return saved &&
    (target.mode !== "challenge" ||
      target.rules === undefined ||
      saved.rulesVersion === target.rules)
    ? saved
    : newGame(seed, target.rules ?? RULES_VERSION);
}

type NavLayout = "sidebar" | "mobile";

function NavLink({
  layout,
  to,
  icon: Icon,
  label,
  badge,
}: {
  layout: NavLayout;
  to:
    | "/"
    | "/daily"
    | "/leaderboards"
    | "/friends"
    | "/records"
    | "/account"
    | "/settings";
  icon: LucideIcon;
  label: string;
  badge?: ReactNode;
}) {
  return (
    <Link
      to={to}
      // Keep a status badge out of the link's name.
      aria-label={label}
      // Filters and share-link seeds stay within the same place.
      activeOptions={{ exact: true, includeSearch: false }}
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
function HeaderPageLink({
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

const toolbarButton =
  "min-w-11 px-1.5 text-[11px] text-muted-foreground hover:text-foreground compact:landscape:gap-1 compact:landscape:px-0.5 compact:landscape:text-[10px]";

const notice =
  "fixed left-1/2 z-80 flex w-max max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-xs/normal text-foreground shadow-xl";

// Phones size the board from the height left over by the controls around it.
const landscapeBoard =
  "[--land-board:min(calc(var(--app-height)_-_env(safe-area-inset-top)_-_env(safe-area-inset-bottom)_-_2.5rem),calc(100vw_-_env(safe-area-inset-left)_-_env(safe-area-inset-right)_-_19.5rem))]";

const scoreSide =
  "flex items-center gap-2 compact:gap-1 compact:[&>svg]:size-4 [&>span]:flex [&>span]:flex-col [&>span]:gap-1 [&>span]:text-2xs [&>span]:font-semibold [&>span]:tracking-widest compact:[&>span]:leading-3 compact:[&>span]:tracking-wider [&_strong]:font-display [&_strong]:text-lg [&_strong]:leading-tight";

/** A board cell: a placed block, a ghost of the held piece, or empty. */
function cellClass(
  value: number,
  ghostColor: number,
  line: boolean,
  cleared: boolean,
) {
  return cn(
    "relative min-h-0 min-w-0 touch-none rounded-sm p-0 transition-[background-color,box-shadow] duration-100",
    blockColor[value || ghostColor],
    value
      ? blockMaterial
      : line
        ? "bg-[color-mix(in_srgb,var(--block-color,var(--color-emerald-200)),white_15%)] shadow-[0_0_8px_var(--color-emerald-100)] shadow-emerald-100/35 inset-ring inset-ring-white/45"
        : ghostColor
          ? "bg-(--block-color)/40 inset-ring inset-ring-(--block-color)/75"
          : "bg-cell",
    line &&
      "line-preview before:pointer-events-none before:absolute before:inset-0 before:z-2 before:rounded-[inherit] before:bg-accent/35 before:shadow-[0_0_10px_var(--color-accent)] before:shadow-accent/65 before:inset-ring-2 before:inset-ring-accent",
    cleared ? "animate-clear-cell" : value && "animate-block-in",
  );
}

export default function App() {
  const router = useRouter();
  // Game routes pick the board's game; pages cover it without replacing it.
  const onGame = useRouterState({
    select: (state) => gameTarget(state.matches) !== null,
  });
  const [{ initialMode, initialGame, headline }] = useState(() => {
    const session = read<Session | null>("session", null, (v): v is Session => {
      if (!v || typeof v !== "object") return false;
      return (
        "mode" in v &&
        (v.mode === "classic" ||
          v.mode === "daily" ||
          v.mode === "challenge") &&
        "seed" in v &&
        typeof v.seed === "number" &&
        Number.isInteger(v.seed) &&
        v.seed >= 0 &&
        v.seed <= 0xffffffff
      );
    });
    // A page opened directly shows the last game behind it.
    const target: GameTarget =
      gameTarget(router.state.matches) ??
      (session?.mode === "challenge"
        ? session
        : { mode: session?.mode ?? "classic" });
    return {
      initialMode: target.mode,
      initialGame: loadSession(
        target,
        session?.mode === "daily" ? session.seed : undefined,
      ),
      headline: visitHeadline(),
    };
  });
  const [mode, setMode] = useState<Mode>(initialMode);
  const [game, setGame] = useState<GameState>(initialGame);
  const [settings, setSettings] = useState(loadSettings);
  const [appearance, setAppearance] = useState(() =>
    read<Appearance>(
      "appearance",
      { skin: "gem", autoSkins: true },
      validAppearance,
    ),
  );
  const [stats, setStats] = useState(loadStats);
  const [panel, setPanel] = useState<Panel>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [hover, setHover] = useState<{ row: number; col: number } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [effect, setEffect] = useState<{
    cells: [number, number][];
    points: number;
    lines: number;
    combo: number;
    allClear: boolean;
    id: number;
    fragments: { row: number; col: number; color: number }[];
  } | null>(null);
  const [toast, setToast] = useState("");
  const [newBest, setNewBest] = useState<number | null>(null);
  const [storageWarning, setStorageWarning] = useState(false);
  const [installEvent, setInstallEvent] = useState<InstallEvent | null>(null);
  const [installed, setInstalled] = useState(isStandalone);
  const [shareUrl, setShareUrl] = useState("");
  const [focusCell, setFocusCell] = useState(0);
  const boardRef = useRef<HTMLDivElement>(null);
  const replayRef = useRef<HTMLButtonElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const gameRef = useRef(game);
  const modeRef = useRef(mode);
  const settingsRef = useRef(settings);
  useLayoutEffect(() => {
    settingsRef.current = settings;
    gameRef.current = game;
    modeRef.current = mode;
  }, [settings, game, mode]);
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW();
  const closePanel = useCallback(() => setPanel(null), []);
  const account = useAccount();
  const replaceSocialGame = useCallback(
    (snapshot: SaveSnapshot) => {
      setGame(snapshot.game);
      gameRef.current = snapshot.game;
      setNewBest(null);
      setMode(snapshot.mode);
      modeRef.current = snapshot.mode;
      setSelected(null);
      setHover(null);
      setEffect(null);
      setDrag(null);
      dragRef.current = null;
      // Keep the address on the adopted game, unless a page covers the board.
      if (!gameTarget(router.state.matches)) return;
      const replace = true;
      if (snapshot.mode === "classic")
        void router.navigate({ to: "/", replace });
      else if (snapshot.mode === "daily")
        void router.navigate({ to: "/daily", replace });
      else
        void router.navigate({
          to: "/challenge/$seed",
          params: { seed: snapshot.game.seed },
          search: { rules: linkRules(snapshot.game.rulesVersion) },
          replace,
        });
    },
    [router],
  );
  const social = useGameSocial(account, mode, game, replaceSocialGame);
  const records = account.session?.user ? social.records : stats;
  const syncNeedsAttention = !!social.conflict || social.syncState === "error";
  // Leaderboards, Friends and Account need accounts on the server.
  const accountsEnabled = account.session?.enabled !== false;
  const attention = (className?: string) =>
    syncNeedsAttention && (
      <span
        className={cn("account-attention", className)}
        role="status"
        aria-label="Save needs attention"
      />
    );
  const activePiece = selected === null ? null : game.tray[selected];
  const draggedPiece = drag?.moved ? game.tray[drag.index] : null;
  const validHover = !!(
    activePiece &&
    hover &&
    canPlace(game.board, activePiece, hover.row, hover.col)
  );
  const preview =
    activePiece && hover && validHover
      ? previewLines(game.board, activePiece, hover.row, hover.col)
      : { rows: [], cols: [] };

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute(
        "content",
        settings.theme === "bloom"
          ? "#f6eee7"
          : settings.theme === "mono"
            ? "#0a151e"
            : "#0e1730",
      );
    save("settings", settings);
  }, [settings]);
  useEffect(() => {
    document.documentElement.dataset.skin = appearance.skin;
    save("appearance", appearance);
  }, [appearance]);
  useEffect(() => {
    // A stale tab must not overwrite a copy another tab explicitly adopted.
    if (!social.canPersistLocal()) return;
    save("session", { mode, seed: game.seed });
    if (!save(`game:${keyFor(mode, game.seed)}`, game)) setStorageWarning(true);
    // Persist only game transitions, not coordinator feedback renders.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [game, mode]);
  useEffect(() => {
    if (game.over && !panel && onGame) replayRef.current?.focus();
    // Focus once at game over, not whenever another panel closes.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [game.over]);
  useEffect(() => {
    save("stats", stats);
  }, [stats]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(""), 3500);
    return () => clearTimeout(id);
  }, [toast]);
  useEffect(() => {
    if (!effect) return;
    const id = setTimeout(() => setEffect(null), 900);
    return () => clearTimeout(id);
  }, [effect]);
  useEffect(() => {
    const unlock = () => {
      if (settingsRef.current.sound) void unlockAudio();
    };
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("touchend", unlock, { passive: true });
    window.addEventListener("click", unlock, { passive: true });
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("touchend", unlock);
      window.removeEventListener("click", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);
  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as InstallEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    const queries = ["standalone", "fullscreen", "minimal-ui"].map((mode) =>
      matchMedia(`(display-mode: ${mode})`),
    );
    const update = () => setInstalled(isStandalone());
    const onInstalled = () => {
      setInstalled(true);
      setInstallEvent(null);
    };
    queries.forEach((query) => query.addEventListener("change", update));
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handler);
      window.removeEventListener("appinstalled", onInstalled);
      queries.forEach((query) => query.removeEventListener("change", update));
    };
  }, []);

  function start(nextMode: Mode, next: GameState, resume: boolean) {
    social.transition(nextMode, next, resume);
    setNewBest(null);
    setGame(next);
    gameRef.current = next;
    setMode(nextMode);
    modeRef.current = nextMode;
    setPanel(null);
    setSelected(null);
    setHover(null);
    setEffect(null);
    setDrag(null);
    dragRef.current = null;
  }
  /** Classic deals a new seed; Daily and challenges replay theirs. */
  function restart() {
    const seed = mode === "classic" ? randomSeed() : game.seed;
    // A challenge keeps the rules it was shared or started with.
    const rules = mode === "challenge" ? game.rulesVersion : RULES_VERSION;
    start(mode, newGame(seed, rules), false);
  }
  function followRoute(target: GameTarget | null) {
    setPanel(null);
    setSelected(null);
    setHover(null);
    setDrag(null);
    dragRef.current = null;
    const current = gameRef.current;
    if (
      !target ||
      (target.mode === modeRef.current &&
        (target.seed === undefined || target.seed === current.seed) &&
        (target.rules === undefined || target.rules === current.rulesVersion))
    )
      return;
    start(target.mode, loadSession(target), true);
  }
  const followRouteRef = useRef(followRoute);
  useLayoutEffect(() => {
    followRouteRef.current = followRoute;
  });
  // onLoad runs inside the transition that commits the new route, so a game
  // route and its game render together. Pages leave the board as it was.
  useEffect(
    () =>
      router.subscribe("onLoad", () =>
        followRouteRef.current(gameTarget(router.state.matches)),
      ),
    [router],
  );
  function commit(index: number, row: number, col: number) {
    const current = gameRef.current;
    const piece = current.tray[index];
    const result = placePiece(current, index, row, col);
    if (!piece || !result) {
      setToast("That piece needs more room. Try another spot.");
      return;
    }
    // Record every successful move synchronously, outside React state updaters.
    social.recordMove(current, result.state, { index, row, col });
    if (result.state.over) {
      const previousBest = Math.max(records?.best ?? 0, stats.best);
      setNewBest(
        previousBest > 0 && result.state.score > previousBest
          ? result.state.score
          : null,
      );
    }
    setGame(result.state);
    gameRef.current = result.state;
    setSelected(null);
    setHover(null);
    setStats((s) => ({
      best: Math.max(s.best, result.state.score),
      games: s.games + Number(result.state.over),
      lines: s.lines + result.lineCount,
      combo: Math.max(s.combo, result.state.bestCombo),
    }));
    if (settings.sound)
      void playSound(result.lineCount > 0, result.state.combo);
    if (settings.haptics) vibratePlacement(result.lineCount > 0);
    if (result.allClear && appearance.autoSkins) {
      setAppearance((current) => ({
        ...current,
        skin: nextSkin(current.skin),
      }));
    }
    if (result.lineCount)
      setEffect({
        cells: result.cleared,
        points: result.points,
        lines: result.lineCount,
        combo: result.state.combo,
        allClear: result.allClear,
        id: current.moves,
        fragments: result.cleared.map(([row, col]) => ({
          row,
          col,
          color: current.board[row][col] || piece.color,
        })),
      });
  }
  const commitRef = useRef(commit);
  useLayoutEffect(() => {
    commitRef.current = commit;
  });
  function boardGeometry() {
    const first =
      boardRef.current?.querySelector<HTMLElement>('[role="gridcell"]');
    const second = first?.nextElementSibling;
    if (!first || !second) return null;
    const cell = first.getBoundingClientRect();
    const pitch = second.getBoundingClientRect().left - cell.left;
    return { left: cell.left, top: cell.top, pitch, gap: pitch - cell.width };
  }
  function targetAt(d: Drag) {
    const geometry = boardGeometry();
    const piece = gameRef.current.tray[d.index];
    if (!geometry || !piece) return null;
    const { pitch, gap, left, top } = geometry;
    const x = d.x - (piece.shape[0].length * pitch - gap) / 2;
    const y = d.y - (piece.shape.length * pitch - gap) / 2 - d.lift;
    return {
      row: Math.round((y - top) / pitch),
      col: Math.round((x - left) / pitch),
    };
  }
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const current = dragRef.current;
      if (!current || e.pointerId !== current.pointerId) return;
      e.preventDefault();
      const next = {
        ...current,
        x: dragPosition(current.startX, e.clientX, current.touch),
        y: dragPosition(current.startY, e.clientY, current.touch),
        moved:
          current.moved ||
          Math.hypot(e.clientX - current.startX, e.clientY - current.startY) >
            3,
      };
      dragRef.current = next;
      setDrag(next);
      setHover(next.moved ? targetAt(next) : null);
    };
    const end = (e: PointerEvent) => {
      const current = dragRef.current;
      if (!current || e.pointerId !== current.pointerId) return;
      const target = current.moved ? targetAt(current) : null;
      const piece = gameRef.current.tray[current.index];
      if (
        target &&
        piece &&
        canPlace(gameRef.current.board, piece, target.row, target.col)
      )
        commitRef.current(current.index, target.row, target.col);
      else if (current.moved) setHover(null);
      dragRef.current = null;
      setDrag(null);
    };
    const cancel = () => {
      dragRef.current = null;
      setDrag(null);
      setHover(null);
      setSelected(null);
    };
    const cancelPointer = (e: PointerEvent) => {
      if (e.pointerId === dragRef.current?.pointerId) cancel();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
    };
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancelPointer);
    window.addEventListener("lostpointercapture", cancelPointer);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancelPointer);
      window.removeEventListener("lostpointercapture", cancelPointer);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", escape);
    };
  }, []);
  function beginDrag(e: ReactPointerEvent, index: number) {
    if (e.button !== 0 || game.over || panel || !onGame || dragRef.current)
      return;
    e.preventDefault();
    setSelected(index);
    const geometry = boardGeometry();
    const cell = geometry?.pitch ?? 45;
    const touch = e.pointerType !== "mouse";
    const next = {
      pointerId: e.pointerId,
      index,
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      cell,
      lift: dragLift(
        touch,
        game.tray[index]?.shape.length ?? 1,
        cell,
        geometry?.gap ?? 3,
      ),
      touch,
      moved: false,
    };
    dragRef.current = next;
    setDrag(next);
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  async function share() {
    // A shared Classic game becomes a challenge; a Daily stays on its day.
    const seed = game.seed;
    const link =
      mode === "daily"
        ? router.buildLocation({ to: "/daily", search: { seed } })
        : router.buildLocation({
            to: "/challenge/$seed",
            params: { seed },
            search: { rules: linkRules(game.rulesVersion) },
          });
    const url = new URL(link.href, location.origin);
    const text = `I scored ${format(game.score)} in Slop Blast${mode === "daily" ? " Daily" : ""}. Same seed. Your move!`;
    setShareUrl(url.href);
    if (navigator.share) {
      try {
        await navigator.share({
          title: "Slop Blast challenge",
          text,
          url: url.href,
        });
        return;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(`${text}\n${url.href}`);
      setToast("Challenge link copied. Send it to your people.");
    } catch {
      setPanel("share");
    }
  }
  async function install() {
    if (installed) return;
    if (!installEvent) {
      setPanel("install");
      return;
    }
    try {
      await installEvent.prompt();
      await installEvent.userChoice;
    } catch {
      setPanel("install");
    }
    // Browser install prompts are single-use, even if they fail to open.
    setInstallEvent(null);
  }
  const appContext: AppContextValue = {
    account,
    accountsEnabled,
    social,
    records,
    recordsUnavailable: !account.online
      ? "offline"
      : syncNeedsAttention
        ? "sync"
        : null,
    settings,
    setSettings,
    appearance,
    setAppearance,
    rulesVersion: game.rulesVersion,
    install: installed ? undefined : () => void install(),
    update: {
      needRefresh,
      offlineReady,
      apply: () => void updateServiceWorker(true),
      dismiss: () => {
        setNeedRefresh(false);
        setOfflineReady(false);
      },
    },
  };

  return (
    <AppContext value={appContext}>
      <div
        className={cn(
          "app-shell min-h-(--app-height) bg-background text-foreground",
          "compact:flex compact:h-(--app-height) compact:min-h-0 compact:w-full compact:flex-col compact:overflow-hidden compact:overscroll-none compact:pt-[env(safe-area-inset-top)] compact:pr-[env(safe-area-inset-right)] compact:pb-[env(safe-area-inset-bottom)] compact:pl-[env(safe-area-inset-left)]",
          "compact:landscape:flex-row",
        )}
      >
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
          <nav
            aria-label="Main navigation"
            className="mt-8 flex flex-col gap-2"
          >
            <NavLink layout="sidebar" to="/" icon={Grid2X2} label="Classic" />
            <NavLink layout="sidebar" to="/daily" icon={Sun} label="Daily" />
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
            <NavLink
              layout="sidebar"
              to="/records"
              icon={Crown}
              label="Records"
            />
            {accountsEnabled && (
              <NavLink
                layout="sidebar"
                to="/account"
                icon={UserRound}
                label="Account"
                badge={attention("-top-0.5 -right-0.5")}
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
            {!installed && (
              <Button
                variant="outline"
                size="lg"
                className="w-full justify-start gap-2.5 text-[11px]"
                onClick={() => void install()}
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
                Slop Blast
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
            <section
              className={cn(
                "game-card relative min-w-0 overflow-hidden rounded-2xl border border-border bg-linear-145 from-game to-navy px-6 pt-4 text-foreground shadow-xl",
                "compact:m-0 compact:w-[min(100%,calc(var(--app-height)_-_env(safe-area-inset-top)_-_env(safe-area-inset-bottom)_-_16.5rem))] compact:shrink-0 compact:px-2.5 compact:pt-2 compact:shadow-none compact:portrait:w-[min(100%,28rem)]",
                landscapeBoard,
                "compact:landscape:grid compact:landscape:h-full compact:landscape:w-auto compact:landscape:grid-cols-[var(--land-board)_minmax(11rem,14rem)] compact:landscape:grid-rows-[1.5rem_4rem_1fr_3rem] compact:landscape:gap-x-4 compact:landscape:rounded-xl compact:landscape:p-2.5",
              )}
              aria-label="Block puzzle game"
            >
              <div className="game-topline flex min-h-6 items-center justify-between compact:min-h-4.5 compact:px-0.5 compact:landscape:col-start-2 compact:landscape:row-start-1">
                <div className="mode-label flex items-center gap-2 text-2xs font-semibold tracking-widest text-muted-foreground compact:leading-4.5 compact:tracking-wider">
                  <span className="size-1.5 shrink-0 rounded-full bg-accent" />
                  {mode === "classic"
                    ? "CLASSIC"
                    : mode === "daily"
                      ? "DAILY CHALLENGE"
                      : "FRIEND CHALLENGE"}
                </div>
                {mode === "daily" && (
                  <DailyCountdown className="text-2xs text-muted-foreground" />
                )}
              </div>
              <div className="grid grid-cols-[1fr_1.3fr_1fr] items-center px-0.5 pt-2 pb-4 compact:h-16 compact:grid-cols-[1fr_1.2fr_1fr] compact:pt-1 compact:pb-2 compact:landscape:col-start-2 compact:landscape:row-start-2">
                <div className={cn(scoreSide, "text-gold")}>
                  <Crown size={18} />
                  <span>
                    BEST
                    <strong>
                      {format(Math.max(records?.best ?? 0, game.score))}
                    </strong>
                  </span>
                </div>
                <div className="current-score relative text-center">
                  <span className="flex justify-center text-2xs tracking-widest text-muted-foreground compact:leading-3 compact:tracking-wider">
                    SCORE
                  </span>
                  <Score
                    value={game.score}
                    className="font-display text-5xl/tight font-bold compact:text-4xl/10"
                  />
                </div>
                <div
                  className={cn(
                    scoreSide,
                    "combo-score justify-end",
                    game.combo ? "text-gold" : "text-muted-foreground",
                  )}
                >
                  <Flame size={19} />
                  <span>
                    COMBO<strong>{game.combo ? `×${game.combo}` : "—"}</strong>
                  </span>
                </div>
              </div>
              <div
                className={cn(
                  "relative min-h-0 min-w-0",
                  "compact:portrait:mx-auto compact:portrait:w-[min(100%,calc(var(--app-height)_-_env(safe-area-inset-top)_-_env(safe-area-inset-bottom)_-_21rem))]",
                  "compact:landscape:col-start-1 compact:landscape:row-span-full compact:landscape:w-(--land-board) compact:landscape:self-center",
                )}
              >
                <div
                  className="grid aspect-square w-full touch-none grid-rows-8 gap-1 rounded-lg border border-black/20 bg-board p-1.5 inset-shadow-sm inset-shadow-black/15 compact:p-1"
                  inert={game.over}
                  ref={boardRef}
                  role="grid"
                  aria-label="8 by 8 puzzle board. Select a piece, then use arrow keys and Enter to place."
                  onPointerLeave={() => {
                    if (!drag) setHover(null);
                  }}
                >
                  {game.board.map((row, r) => (
                    <div
                      className="grid min-h-0 grid-cols-8 gap-1"
                      role="row"
                      key={r}
                    >
                      {row.map((value, c) => {
                        const ghost =
                          validHover &&
                          activePiece &&
                          hover &&
                          activePiece.shape[r - hover.row]?.[c - hover.col];
                        const line =
                          preview.rows.includes(r) || preview.cols.includes(c);
                        const cleared = effect?.cells.some(
                          ([rr, cc]) => rr === r && cc === c,
                        );
                        return (
                          <button
                            type="button"
                            key={c}
                            role="gridcell"
                            tabIndex={focusCell === r * 8 + c ? 0 : -1}
                            aria-label={`Row ${r + 1}, column ${c + 1}, ${value ? "occupied" : "empty"}`}
                            aria-selected={!!ghost}
                            className={cellClass(
                              value,
                              ghost && activePiece ? activePiece.color : 0,
                              line,
                              !!cleared,
                            )}
                            onFocus={() => {
                              setFocusCell(r * 8 + c);
                              if (selected !== null)
                                setHover({ row: r, col: c });
                            }}
                            onPointerEnter={() => {
                              if (!drag && selected !== null)
                                setHover({ row: r, col: c });
                            }}
                            onClick={() => {
                              if (selected !== null && !dragRef.current)
                                commit(selected, r, c);
                            }}
                            onKeyDown={(e) => {
                              const direction: Record<string, number> = {
                                ArrowLeft: -1,
                                ArrowRight: 1,
                                ArrowUp: -8,
                                ArrowDown: 8,
                              };
                              if (e.key in direction) {
                                e.preventDefault();
                                const next = Math.max(
                                  0,
                                  Math.min(63, r * 8 + c + direction[e.key]),
                                );
                                setFocusCell(next);
                                boardRef.current
                                  ?.querySelectorAll<HTMLButtonElement>(
                                    '[role="gridcell"]',
                                  )
                                  [next]?.focus();
                              }
                              if (e.key === "Escape") {
                                setSelected(null);
                                setHover(null);
                              }
                            }}
                          />
                        );
                      })}
                    </div>
                  ))}
                </div>
                {effect && (
                  <div
                    className="clear-fragments pointer-events-none absolute inset-0 z-3"
                    aria-hidden="true"
                    key={`fragments-${effect.id}`}
                  >
                    {effect.fragments.map((fragment, i) => (
                      <i
                        key={i}
                        className={cn(
                          "clear-fragment pointer-events-none absolute z-3 block size-[calc(12.5%-0.25rem)] animate-fragment-scatter rounded-sm bg-(--block-color) shadow-[inset_0_2px_0_#fff6,0_0_12px_var(--block-color)] motion-reduce:hidden",
                          blockColor[fragment.color],
                        )}
                        style={
                          {
                            "--row": fragment.row,
                            "--col": fragment.col,
                            "--i": i,
                            left: `${fragment.col * 12.5}%`,
                            top: `${fragment.row * 12.5}%`,
                            "--dx": `${(((i * 17) % 7) - 3) * 14}px`,
                            "--dy": `${-25 - (i % 5) * 9}px`,
                          } as CSSProperties
                        }
                      />
                    ))}
                  </div>
                )}
                {effect && (
                  <div
                    className="clear-celebration pointer-events-none absolute inset-0 z-4 flex animate-celebrate flex-col items-center justify-center text-shadow-lg text-shadow-indigo-950 motion-reduce:animate-none!"
                    key={effect.id}
                    aria-hidden="true"
                  >
                    <span className="-rotate-5 font-display text-2xl font-extrabold text-yellow-100">
                      {effect.allClear
                        ? "Clean sweep!"
                        : effect.lines > 1
                          ? `${effect.lines} lines. Lovely!`
                          : effect.combo > 1
                            ? `Combo ×${effect.combo}!`
                            : "Nice & clear!"}
                    </span>
                    {Array.from({ length: 12 }, (_, i) => (
                      <i
                        key={i}
                        className={cn(
                          "absolute top-1/2 left-1/2 size-2 animate-particle rounded-xs motion-reduce:hidden",
                          ["bg-(--color2)", "bg-(--color3)", "bg-(--color1)"][
                            (i + 1) % 3
                          ],
                        )}
                        style={{ "--i": i } as CSSProperties}
                      />
                    ))}
                  </div>
                )}
              </div>
              <div
                className="tray grid min-h-25 touch-none grid-cols-3 gap-1.5 pt-3 pb-1.5 compact:h-20 compact:min-h-20 compact:gap-1 compact:py-1 compact:landscape:col-start-2 compact:landscape:row-start-3 compact:landscape:h-full compact:landscape:min-h-18 compact:landscape:items-center"
                aria-label="Available pieces"
              >
                {game.tray.map((piece, index) => (
                  <button
                    type="button"
                    key={piece?.id ?? `empty-${index}`}
                    className={cn(
                      "flex h-20 min-w-0 cursor-grab touch-none items-center justify-center rounded-lg border border-transparent py-1 transition-colors select-none hover:not-disabled:bg-foreground/5 disabled:cursor-default disabled:opacity-50",
                      "compact:h-18 compact:min-h-11 compact:overflow-hidden compact:p-0 compact:landscape:h-full compact:landscape:min-h-16",
                      selected === index && "border-accent bg-foreground/5",
                      drag?.index === index && drag.moved && "opacity-20",
                    )}
                    disabled={!piece || game.over}
                    aria-label={
                      piece
                        ? `Piece ${index + 1}, ${piece.shape.length} rows by ${piece.shape[0].length} columns, ${piece.shape.flat().filter(Boolean).length} blocks. Shape: ${piece.shape.map((row, i) => `row ${i + 1}: ${row.map((v) => (v ? "filled" : "empty")).join(", ")}`).join("; ")}. Select to place.`
                        : `Piece ${index + 1} used`
                    }
                    aria-pressed={selected === index}
                    onPointerDown={(e) => beginDrag(e, index)}
                    onClick={(e) => {
                      if (e.detail === 0) {
                        setSelected(index);
                        setHover(null);
                      }
                    }}
                  >
                    {piece ? (
                      <PieceView
                        piece={piece}
                        className="compact:scale-85 compact:landscape:scale-70"
                        cell={Math.min(
                          23,
                          Math.floor(
                            (76 - (piece.shape.length - 1) * 2) /
                              piece.shape.length,
                          ),
                          Math.floor(
                            (94 - (piece.shape[0].length - 1) * 2) /
                              piece.shape[0].length,
                          ),
                        )}
                      />
                    ) : (
                      <span className="flex size-9 items-center justify-center rounded-full border border-dashed border-border text-muted-foreground">
                        <Check size={18} />
                      </span>
                    )}
                  </button>
                ))}
              </div>
              <div className="game-toolbar -mx-6 flex min-h-12 items-center gap-2 border-t border-border px-3 py-1 compact:-mx-2.5 compact:h-12 compact:gap-0 compact:px-1 compact:py-0.5 compact:landscape:col-start-2 compact:landscape:row-start-4 compact:landscape:mx-0 compact:landscape:px-0">
                <Button
                  variant="ghost"
                  size="lg"
                  className={toolbarButton}
                  onClick={() => setPanel("restart")}
                >
                  <RotateCcw />
                  <span>New game</span>
                </Button>
                <span className="h-3 w-px bg-border compact:hidden" />
                <Button
                  variant="ghost"
                  size="lg"
                  className={toolbarButton}
                  onClick={() => {
                    if (!settings.sound) {
                      void unlockAudio();
                      void playSound(false, 1);
                    }
                    setSettings((s) => ({ ...s, sound: !s.sound }));
                  }}
                  aria-label={settings.sound ? "Mute sound" : "Enable sound"}
                >
                  {settings.sound ? <Volume2 /> : <VolumeX />}
                </Button>
                <Link
                  to="/settings"
                  className={cn(
                    buttonVariants({ variant: "ghost", size: "lg" }),
                    toolbarButton,
                  )}
                  aria-label="Choose a theme"
                >
                  <Palette />
                </Link>
                <span className="flex-1" />
                <Button
                  variant="ghost"
                  size="lg"
                  className={toolbarButton}
                  onClick={() => void share()}
                >
                  <Share2 />
                  <span className="max-lg:max-w-16 max-lg:text-left max-lg:leading-3.5 max-lg:whitespace-normal compact:landscape:max-w-12">
                    Challenge a friend
                  </span>
                </Button>
              </div>
              {game.over && (
                <div
                  className="absolute inset-x-0 top-0 bottom-12 z-8 flex touch-pan-y items-center justify-center overflow-auto overscroll-contain bg-navy/95 p-5 text-foreground backdrop-blur-sm compact:landscape:bottom-0"
                  role="region"
                  aria-labelledby="game-over-title"
                >
                  <div className="game-over-inner m-auto max-w-75 text-center compact:landscape:max-w-100">
                    <div className="mb-4 flex justify-center text-gold compact:landscape:mb-1">
                      <Sparkles size={30} />
                    </div>
                    <h2
                      id="game-over-title"
                      className="my-3 font-display text-3xl font-bold tracking-tight"
                    >
                      That's a wrap.
                    </h2>
                    <p className="text-xs/relaxed text-muted-foreground">
                      No pieces fit.
                    </p>
                    {newBest === game.score && (
                      <p
                        className="mt-1.5 text-xs/relaxed font-bold text-gold"
                        role="status"
                      >
                        New high score!
                      </p>
                    )}
                    <strong className="my-4 flex flex-col font-display text-5xl compact:landscape:my-2 compact:landscape:text-3xl">
                      {format(game.score)}
                      <small className="mt-2 text-2xs tracking-widest text-muted-foreground">
                        FINAL SCORE
                      </small>
                    </strong>
                    <Button
                      size="lg"
                      className="mt-5 w-full"
                      ref={replayRef}
                      onClick={restart}
                    >
                      <Play fill="currentColor" /> Let's go again
                    </Button>
                    <Button
                      variant="link"
                      size="lg"
                      onClick={() => void share()}
                    >
                      <Share2 size={16} /> Share this challenge
                    </Button>
                  </div>
                </div>
              )}
            </section>

            <GameRail leaderboards={accountsEnabled} />
          </div>
          <Outlet />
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
            <NavLink layout="mobile" to="/" icon={Grid2X2} label="Classic" />
            <NavLink layout="mobile" to="/daily" icon={Sun} label="Daily" />
            {accountsEnabled && (
              <>
                <NavLink
                  layout="mobile"
                  to="/leaderboards"
                  icon={Trophy}
                  label="Leaderboards"
                />
                <NavLink
                  layout="mobile"
                  to="/friends"
                  icon={Users}
                  label="Friends"
                />
              </>
            )}
            <NavLink
              layout="mobile"
              to="/records"
              icon={Crown}
              label="Records"
            />
          </nav>
        </main>

        {drag && draggedPiece && (
          <div
            className="floating-piece pointer-events-none fixed z-40 drop-shadow-xl drop-shadow-black/35"
            style={{
              left: drag.x,
              top: drag.y - drag.lift,
              transform: "translate(-50%, -50%)",
            }}
          >
            <PieceView
              piece={draggedPiece}
              cell={drag.cell - 4}
              className="gap-1 opacity-95"
            />
          </div>
        )}
        <div className="sr-only" role="status" aria-live="polite">
          Score {game.score}.{" "}
          {effect
            ? `${effect.lines} lines cleared, ${effect.points} points.`
            : ""}
          {game.over ? "Game over. No pieces fit." : ""}
        </div>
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
          onView={(mode, scope) =>
            void router.navigate({
              to: "/leaderboards",
              search: { mode, scope },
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
          <Modal
            title={
              panel === "help"
                ? "How to play"
                : panel === "restart"
                  ? "New game?"
                  : panel === "share"
                    ? "Challenge a friend"
                    : "Install Slop Blast"
            }
            onClose={closePanel}
          >
            {panel === "help" && <HelpPanel onPlay={closePanel} />}
            {panel === "restart" && (
              <>
                <p className="mb-6 text-sm/relaxed text-muted-foreground">
                  Your current {format(game.score)}-point run will be replaced.
                  Your records stay right here.
                </p>
                <Button size="lg" className="mt-5 w-full" onClick={restart}>
                  <RotateCcw size={17} />
                  {mode === "classic"
                    ? "Start a new game"
                    : "Replay the same seed"}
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
            {panel === "install" && (
              <>
                <p className="mb-6 text-sm/relaxed text-muted-foreground">
                  Put Slop Blast on your home screen. Full-screen play, even
                  without a connection after the first load.
                </p>
                <ol className="my-3 list-decimal pl-6 text-sm/relaxed text-muted-foreground *:mb-4 *:pl-1.5 [&_strong]:block [&_strong]:text-foreground">
                  <li>
                    <strong>iPhone or iPad</strong>Open in Safari, tap Share,
                    then “Add to Home Screen” and turn on “Open as Web App” if
                    shown.
                  </li>
                  <li>
                    <strong>Android</strong>Open in Chrome, tap the menu ⋮, then
                    “Add to Home screen” or “Install app”.
                  </li>
                  <li>
                    <strong>Desktop</strong>Look for the install icon in your
                    browser's address bar, or use its app installation menu.
                  </li>
                </ol>
                <p className="my-5 text-xs/relaxed text-muted-foreground">
                  Installation needs HTTPS (or localhost). Your saved game
                  belongs to this browser/device. Opening an installed app in a
                  different browser may use a different save.
                </p>
              </>
            )}
            {panel === "share" && (
              <>
                <p className="mb-6 text-sm/relaxed text-muted-foreground">
                  I scored {format(game.score)}. Can you find a little more
                  room? Copy this link to start the same seed. Later sets follow
                  your board, with a solution in every new tray.
                </p>
                <Input
                  aria-label="Challenge link"
                  value={shareUrl}
                  readOnly
                  onFocus={(e) => e.target.select()}
                />
                <p className="my-5 text-xs/relaxed text-muted-foreground">
                  No account needed for challenge links. Challenge scores stay
                  local. Eligible signed-in games join leaderboards
                  automatically.
                </p>
              </>
            )}
            {panel === "install" && <UpdateNotice {...appContext.update} />}
          </Modal>
        )}
      </div>
    </AppContext>
  );
}
