import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ArrowDownToLine,
  ArrowRight,
  Check,
  ChevronRight,
  CircleHelp,
  Crown,
  Flame,
  Grid2X2,
  Heart,
  Palette,
  Play,
  RotateCcw,
  Settings2,
  Share2,
  ShieldCheck,
  Sparkles,
  Sun,
  Trophy,
  Volume2,
  VolumeX,
  UserRound,
  WifiOff,
  X,
  Zap,
} from "lucide-react";
import { useRegisterSW } from "virtual:pwa-register/react";
import {
  canPlace,
  newGame,
  placePiece,
  previewLines,
  type GameState,
  type Piece,
} from "./game/engine";
import {
  challengeSeed,
  dailySeed,
  loadGame,
  loadSettings,
  loadStats,
  randomSeed,
  read,
  save,
  type Theme,
} from "./storage";
import {
  playSound,
  unlockAudio,
  isHapticsSupported,
  vibratePlacement,
} from "./audio";
import Modal from "@/components/Modal";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import Score from "./Score";
import { dragPosition, visitHeadline } from "./interaction";
import { isStandalone } from "./install";
import { nextSkin, skins, validAppearance, type Appearance } from "./skins";
import { version } from "../package.json";
import { exportBackup, parseBackup, restoreBackup } from "./backup";
import { useAccount } from "./social/useAccount";
import { useGameSocial } from "./social/useGameSocial";
import SocialPanel from "./social/SocialPanel";
import { initialDailySeed } from "./social/proof";
import type { SaveSnapshot } from "./social-types";

type Mode = "classic" | "daily" | "challenge";
type Panel =
  | "social"
  | "help"
  | "settings"
  | "stats"
  | "restart"
  | "install"
  | "share"
  | "daily"
  | "restore"
  | null;
type Drag = {
  pointerId: number;
  index: number;
  x: number;
  y: number;
  touch: boolean;
  cell: number;
  moved: boolean;
  startX: number;
  startY: number;
};
type InstallEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
};
const format = (n: number) => n.toLocaleString();
const themes: { id: Theme; name: string; caption: string }[] = [
  { id: "classic", name: "Arcade", caption: "The original glow" },
  { id: "bloom", name: "Bloom", caption: "A softer kind of focus" },
  { id: "mono", name: "Midnight", caption: "Cool, calm, collected" },
];
type Session = { mode: Mode; seed: number };
const keyFor = (mode: Mode, seed?: number) =>
  mode === "classic" ? "classic" : `${mode}:${seed}`;
function PieceView({
  piece,
  cell = 23,
  className = "",
}: {
  piece: Piece;
  cell?: number;
  className?: string;
}) {
  return (
    <span
      className={`piece ${className}`}
      style={{
        gridTemplateColumns: `repeat(${piece.shape[0].length}, ${cell}px)`,
        gridAutoRows: `${cell}px`,
      }}
      aria-hidden="true"
    >
      {piece.shape.flatMap((row, r) =>
        row.map((v, c) => (
          <span
            key={`${r}-${c}`}
            className={v ? `block color-${piece.color}` : "piece-space"}
          />
        )),
      )}
    </span>
  );
}

export default function App() {
  const [{ initialChallenge, initialMode, initialSeed, headline }] = useState(
    () => {
      const initialChallenge = challengeSeed();
      const linkedDaily =
        initialChallenge !== null &&
        ["daily", "puzzle"].some(
          (key) => new URLSearchParams(location.search).get(key) === "1",
        );
      const session = read<Session | null>(
        "session",
        null,
        (v): v is Session => {
          const s = v as Session | null;
          return (
            !!s &&
            ["classic", "daily", "challenge"].includes(s.mode) &&
            Number.isInteger(s.seed) &&
            s.seed >= 0 &&
            s.seed <= 0xffffffff
          );
        },
      );
      const initialMode: Mode = initialChallenge
        ? linkedDaily
          ? "daily"
          : "challenge"
        : (session?.mode ?? "classic");
      const initialSeed =
        initialChallenge ??
        (initialMode === "daily"
          ? initialDailySeed(session?.seed)
          : session?.seed);

      return {
        initialChallenge,
        initialMode,
        initialSeed,
        headline: visitHeadline(),
      };
    },
  );
  const [mode, setMode] = useState<Mode>(initialMode);
  const [game, setGame] = useState<GameState>(
    () =>
      loadGame(keyFor(initialMode, initialSeed)) ??
      newGame(initialSeed ?? randomSeed()),
  );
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
  const [socialTab, setSocialTab] = useState<"account" | "leaderboard">(
    "account",
  );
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
  const [placement, setPlacement] = useState<{
    points: number;
    id: number;
  } | null>(null);
  const [toast, setToast] = useState("");
  const [storageWarning, setStorageWarning] = useState(false);
  const [installEvent, setInstallEvent] = useState<InstallEvent | null>(null);
  const [installed, setInstalled] = useState(isStandalone);
  const [shareUrl, setShareUrl] = useState("");
  const [pendingBackup, setPendingBackup] = useState<string | null>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);
  const [focusCell, setFocusCell] = useState(0);
  const boardRef = useRef<HTMLDivElement>(null);
  const replayRef = useRef<HTMLButtonElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const gameRef = useRef(game);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  gameRef.current = game;
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW();
  const closePanel = useCallback(() => setPanel(null), []);
  const account = useAccount();
  const replaceSocialGame = useCallback((snapshot: SaveSnapshot) => {
    setGame(snapshot.game);
    gameRef.current = snapshot.game;
    setMode(snapshot.mode);
    setSelected(null);
    setHover(null);
    setEffect(null);
    setPlacement(null);
    setDrag(null);
    dragRef.current = null;
    const url = new URL(location.href);
    url.searchParams.delete("seed");
    url.searchParams.delete("daily");
    url.searchParams.delete("puzzle");
    if (snapshot.mode === "challenge")
      url.searchParams.set("seed", String(snapshot.game.seed));
    history.replaceState(null, "", url);
  }, []);
  const social = useGameSocial(account, mode, game, replaceSocialGame);
  const openAccount = () => {
    setSocialTab("account");
    setPanel("social");
  };
  const activePiece = selected === null ? null : game.tray[selected];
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
    const resize = () =>
      document.documentElement.style.setProperty(
        "--app-height",
        `${window.visualViewport?.height ?? window.innerHeight}px`,
      );
    resize();
    window.visualViewport?.addEventListener("resize", resize);
    window.addEventListener("resize", resize);
    return () => {
      window.visualViewport?.removeEventListener("resize", resize);
      window.removeEventListener("resize", resize);
    };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.skin = appearance.skin;
    save("appearance", appearance);
  }, [appearance]);
  useEffect(() => {
    // A stale tab must not overwrite a copy another tab explicitly adopted.
    if (!social.canPersistLocal()) return;
    save("session", { mode, seed: game.seed });
    if (!save(`game:${keyFor(mode, game.seed)}`, game)) setStorageWarning(true);
  }, [game, mode]);
  useEffect(() => {
    if (game.over && !panel) replayRef.current?.focus();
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
    if (!placement) return;
    const id = setTimeout(() => setPlacement(null), 650);
    return () => clearTimeout(id);
  }, [placement]);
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

  function reset(nextMode = mode, resume = false) {
    const seed =
      nextMode === "daily"
        ? !resume && mode === "daily"
          ? game.seed
          : dailySeed()
        : nextMode === "challenge"
          ? (initialChallenge ?? game.seed)
          : randomSeed();
    const url = new URL(location.href);
    if (nextMode === "challenge") url.searchParams.set("seed", String(seed));
    else url.searchParams.delete("seed");
    url.searchParams.delete("puzzle");
    url.searchParams.delete("daily");
    history.replaceState(null, "", url);
    const next = (resume && loadGame(keyFor(nextMode, seed))) || newGame(seed);
    social.transition(nextMode, next, !!resume);
    setGame(next);
    gameRef.current = next;
    setMode(nextMode);
    setPanel(null);
    setSelected(null);
    setHover(null);
    setEffect(null);
    setPlacement(null);
    setDrag(null);
    dragRef.current = null;
  }
  function commit(index: number, row: number, col: number) {
    const current = gameRef.current;
    const result = placePiece(current, index, row, col);
    if (!result) {
      setToast("A little more room needed. Try another spot.");
      return;
    }
    // Record every successful move synchronously, outside React state updaters.
    social.recordMove(current, result.state, { index, row, col });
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
    setPlacement({ points: result.points, id: current.moves });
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
          color: current.board[row][col] || current.tray[index]!.color,
        })),
      });
  }
  const commitRef = useRef(commit);
  commitRef.current = commit;
  function boardGeometry() {
    const first =
      boardRef.current?.querySelector<HTMLElement>('[role="gridcell"]');
    const second = first?.nextElementSibling as HTMLElement | null;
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
    const y =
      d.y - (piece.shape.length * pitch - gap) / 2 - (d.touch ? 82 : 18);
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
    if (e.button !== 0 || game.over || panel || dragRef.current) return;
    e.preventDefault();
    setSelected(index);
    const cell = boardGeometry()?.pitch ?? 45;
    const next = {
      pointerId: e.pointerId,
      index,
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      cell,
      touch: e.pointerType !== "mouse",
      moved: false,
    };
    dragRef.current = next;
    setDrag(next);
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  async function share() {
    const url = new URL(location.pathname, location.origin);
    url.searchParams.set("seed", String(game.seed));
    if (mode === "daily") url.searchParams.set("daily", "1");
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
        if ((error as Error).name === "AbortError") return;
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
    await installEvent.prompt();
    await installEvent.userChoice;
    setInstallEvent(null);
  }
  function downloadBackup() {
    try {
      const url = URL.createObjectURL(
        new Blob([exportBackup()], { type: "application/json" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `slop-blast-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setToast("Couldn't export. Browser storage may be unavailable.");
    }
  }
  const nav = (id: Mode, label: string, icon: React.ReactNode) => (
    <Button
      className={`nav-item ${mode === id ? "active" : ""}`}
      onClick={() => {
        if (id !== mode) id === "daily" ? setPanel("daily") : reset(id, true);
      }}
    >
      {icon}
      <span>{label}</span>
      {mode === id && <span className="nav-dot" />}
    </Button>
  );

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="Slop Blast home">
          <img src="/icon.svg" alt="" />
          <span>
            slop<span className="brand-light">blast</span>
            <span className="brand-period">.</span>
          </span>
        </a>
        <nav aria-label="Game modes">
          {nav("classic", "Classic", <Grid2X2 size={20} />)}
          {nav("daily", "Daily challenge", <Sun size={21} />)}
          {mode === "challenge" &&
            nav("challenge", "Friend challenge", <Heart size={20} />)}
          <Button className="nav-item" onClick={() => setPanel("stats")}>
            <Trophy size={20} />
            <span>Your records</span>
          </Button>
          <Button className="nav-item" onClick={openAccount}>
            <UserRound size={20} />
            <span>
              {account.session?.user?.username ?? "Account & friends"}
            </span>
          </Button>
        </nav>
        <div className="sidebar-bottom">
          {!installed && (
            <Button className="install-link" onClick={() => void install()}>
              <ArrowDownToLine size={17} /> Install the app{" "}
              <ChevronRight size={16} />
            </Button>
          )}
          <div className="sidebar-footer">
            <span>Slop Blast {version}</span>
          </div>
        </div>
      </aside>

      <main className="main-content">
        <header className="page-header">
          <div>
            <h1 className="desktop-title">{headline}</h1>
            <h1 className="mobile-title">Slop Blast</h1>
          </div>
          <div className="header-actions">
            <Button
              variant="ghost"
              className="social-profile-button"
              aria-label="Account, friends and leaderboard"
              onClick={openAccount}
            >
              <UserRound size={20} />
            </Button>
            <Button
              variant="ghost"
              aria-label="How to play"
              onClick={() => setPanel("help")}
            >
              <CircleHelp size={20} />
            </Button>
            <Button
              variant="ghost"
              aria-label="Settings"
              onClick={() => setPanel("settings")}
            >
              <Settings2 size={20} />
            </Button>
          </div>
        </header>
        <div className="play-layout">
          <section className="game-card" aria-label="Block puzzle game">
            <div className="game-topline">
              <div className="mode-label">
                <span className="live-dot" />
                {mode === "classic"
                  ? "CLASSIC"
                  : mode === "daily"
                    ? "DAILY CHALLENGE"
                    : "FRIEND CHALLENGE"}
              </div>
              {(social.ranked ||
                social.syncState === "queued" ||
                social.syncState === "error" ||
                social.syncError ||
                (social.rankNotice && !social.ranked)) && (
                <span className="social-game-status">
                  {social.syncError || social.syncState === "error"
                    ? "Sync paused · Account"
                    : social.syncState === "queued"
                      ? account.online
                        ? "Cloud waiting · sign-in refresh"
                        : "Cloud waiting · offline"
                      : social.submitted
                        ? "Score submitted"
                        : !social.ranked
                          ? "Unranked · Account"
                          : "Ranked · submit at finish"}
                </span>
              )}
            </div>
            <div className="score-row">
              <div className="best-score">
                <Crown size={18} />
                <span>
                  BEST
                  <strong>{format(Math.max(stats.best, game.score))}</strong>
                </span>
              </div>
              <div className="current-score">
                <span>SCORE</span>
                <Score value={game.score} />
                {placement && (
                  <span key={placement.id} className="placement-points">
                    +{placement.points}
                  </span>
                )}
              </div>
              <div className={`combo-score ${game.combo ? "lit" : ""}`}>
                <Flame size={19} />
                <span>
                  COMBO<strong>{game.combo ? `×${game.combo}` : "—"}</strong>
                </span>
              </div>
            </div>
            {mode === "daily" && (
              <div className="daily-seed" role="status">
                <time
                  dateTime={String(game.seed).replace(
                    /^(\d{4})(\d{2})(\d{2})$/,
                    "$1-$2-$3",
                  )}
                >
                  {String(game.seed).replace(
                    /^(\d{4})(\d{2})(\d{2})$/,
                    "$1-$2-$3",
                  )}
                </time>{" "}
                · Seed {game.seed}
              </div>
            )}
            <div className="board-wrap">
              <div
                className="board"
                inert={game.over}
                ref={boardRef}
                role="grid"
                aria-label="8 by 8 puzzle board. Select a piece, then use arrow keys and Enter to place."
                onPointerLeave={() => {
                  if (!drag) setHover(null);
                }}
              >
                {game.board.map((row, r) => (
                  <div className="board-row" role="row" key={r}>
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
                        <Button
                          key={c}
                          role="gridcell"
                          tabIndex={focusCell === r * 8 + c ? 0 : -1}
                          aria-label={`Row ${r + 1}, column ${c + 1}, ${value ? "occupied" : "empty"}`}
                          aria-selected={!!ghost}
                          className={`cell ${value ? `filled block color-${value}` : ""} ${ghost ? `ghost color-${activePiece!.color}` : ""} ${line ? "line-preview" : ""} ${cleared ? "just-cleared" : ""}`}
                          onFocus={() => {
                            setFocusCell(r * 8 + c);
                            if (selected !== null) setHover({ row: r, col: c });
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
                  className="clear-fragments"
                  aria-hidden="true"
                  key={`fragments-${effect.id}`}
                >
                  {effect.fragments.map((fragment, i) => (
                    <i
                      key={i}
                      className={`clear-fragment block color-${fragment.color}`}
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
                  className="clear-celebration"
                  key={effect.id}
                  aria-hidden="true"
                >
                  <span>
                    {effect.allClear
                      ? "Clean sweep!"
                      : effect.lines > 1
                        ? `${effect.lines} lines. Lovely!`
                        : effect.combo > 1
                          ? `Combo ×${effect.combo}!`
                          : "Nice & clear!"}
                  </span>
                  <strong>+{effect.points}</strong>
                  {Array.from({ length: 12 }, (_, i) => (
                    <i key={i} style={{ "--i": i } as CSSProperties} />
                  ))}
                </div>
              )}
            </div>
            <div className="tray" aria-label="Available pieces">
              {game.tray.map((piece, index) => (
                <Button
                  key={piece?.id ?? `empty-${index}`}
                  className={`tray-slot ${selected === index ? "selected" : ""} ${drag?.index === index && drag.moved ? "dragging" : ""}`}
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
                    <span className="used-piece">
                      <Check size={18} />
                    </span>
                  )}
                </Button>
              ))}
            </div>
            <div className="game-toolbar">
              <Button onClick={() => setPanel("restart")}>
                <RotateCcw size={16} />
                <span>New game</span>
              </Button>
              <span className="toolbar-divider" />
              <Button
                onClick={() => {
                  if (!settings.sound) {
                    void unlockAudio();
                    void playSound(false, 1);
                  }
                  setSettings((s) => ({ ...s, sound: !s.sound }));
                }}
                aria-label={settings.sound ? "Mute sound" : "Enable sound"}
              >
                {settings.sound ? <Volume2 size={18} /> : <VolumeX size={18} />}
              </Button>
              <Button
                onClick={() => setPanel("settings")}
                aria-label="Choose a theme"
              >
                <Palette size={18} />
              </Button>
              <span className="toolbar-spacer" />
              <Button onClick={() => void share()}>
                <Share2 size={16} />
                <span>Challenge a friend</span>
              </Button>
            </div>
            {game.over && (
              <div
                className="game-over"
                role="region"
                aria-labelledby="game-over-title"
              >
                <div className="game-over-inner">
                  <div className="over-icon">
                    <Sparkles size={30} />
                  </div>
                  <h2 id="game-over-title">That's a wrap.</h2>
                  <p>No pieces fit.</p>
                  <strong>
                    {format(game.score)}
                    <small>FINAL SCORE</small>
                  </strong>
                  <Button
                    ref={replayRef}
                    variant="default"
                    onClick={() => reset()}
                  >
                    <Play size={17} fill="currentColor" /> Let's go again
                  </Button>
                  {social.canSubmit && (
                    <Button
                      variant="secondary"
                      className="social-score-submit"
                      disabled={!account.online || !!account.busy}
                      onClick={() => {
                        setSocialTab("leaderboard");
                        setPanel("social");
                        void social.submitScore();
                      }}
                    >
                      <ShieldCheck size={16} />
                      Submit verified score
                    </Button>
                  )}
                  <Button variant="link" onClick={() => void share()}>
                    <Share2 size={16} /> Share this challenge
                  </Button>
                </div>
              </div>
            )}
          </section>

          <aside className="right-rail">
            <div className="daily-card">
              <div className="daily-art">
                <Sun size={39} strokeWidth={1.4} />
              </div>
              <h2>Daily challenge</h2>
              <p>One shared seed. How far can you go?</p>
              <Button onClick={() => setPanel("daily")}>
                Play the daily challenge <ArrowRight size={17} />
              </Button>
              <span className="daily-date">
                {new Intl.DateTimeFormat("en", {
                  month: "short",
                  day: "numeric",
                  timeZone: "UTC",
                }).format(new Date())}{" "}
                · RESETS AT MIDNIGHT UTC
              </span>
            </div>
            <div className="how-card">
              <div className="rail-title">
                <h3>Small moves. Big clears.</h3>
                <Sparkles size={18} />
              </div>
              <div className="how-step">
                <span>01</span>
                <p>
                  <strong>Find a home</strong>Drag any of the three blocks onto
                  the grid.
                </p>
              </div>
              <div className="how-step">
                <span>02</span>
                <p>
                  <strong>Make a line</strong>Fill a row or column to clear it.
                  More at once, more points.
                </p>
              </div>
              <div className="how-step">
                <span>03</span>
                <p>
                  <strong>Keep the rhythm</strong>Clear again within three moves
                  to build your combo.
                </p>
              </div>
            </div>
          </aside>
        </div>
        <nav className="mobile-nav" aria-label="Mobile navigation">
          <Button
            className={mode === "classic" ? "active" : ""}
            onClick={() => {
              if (mode !== "classic") reset("classic", true);
            }}
          >
            <Grid2X2 size={19} />
            Classic
          </Button>
          <Button
            className={mode === "daily" ? "active" : ""}
            onClick={() => setPanel("daily")}
          >
            <Sun size={20} />
            Daily
          </Button>
          <Button onClick={() => setPanel("stats")}>
            <Trophy size={19} />
            Records
          </Button>
          {!installed && (
            <Button onClick={() => void install()}>
              <ArrowDownToLine size={19} />
              Install
            </Button>
          )}
        </nav>
      </main>

      {drag?.moved && game.tray[drag.index] && (
        <div
          className="floating-piece"
          style={{
            left: drag.x,
            top: drag.y - (drag.touch ? 82 : 18),
            transform: "translate(-50%, -50%)",
          }}
        >
          <PieceView piece={game.tray[drag.index]!} cell={drag.cell - 3} />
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
        <div className="toast" role="status">
          <Check size={17} />
          {toast}
          <Button
            aria-label="Dismiss notification"
            onClick={() => setToast("")}
          >
            <X size={15} />
          </Button>
        </div>
      )}
      {storageWarning && (
        <div className="storage-warning" role="alert">
          Storage is unavailable. This run won't survive closing the app.
          <Button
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
            panel === "social"
              ? "Your corner of Slop Blast."
              : panel === "help"
                ? "A little guide to a good time."
                : panel === "settings"
                  ? "Make it feel like you."
                  : panel === "stats"
                    ? "Your personal bests."
                    : panel === "restart"
                      ? "A fresh canvas?"
                      : panel === "daily"
                        ? "One day. Same possibilities."
                        : panel === "share"
                          ? "Your blocks. Their turn."
                          : panel === "restore"
                            ? "Restore your saved games?"
                            : "A little fun, one tap away."
          }
          onClose={closePanel}
        >
          {panel === "social" && (
            <SocialPanel
              key={account.session?.user?.id ?? "guest"}
              initialTab={socialTab}
              account={account}
              social={social}
              snapshot={{ version: 1, mode, game }}
            />
          )}
          {panel === "help" && (
            <>
              <p className="modal-intro">
                No clock. No rush. Just an 8 × 8 grid and a little possibility.
              </p>
              <ol className="rules">
                <li>
                  <strong>Make room.</strong> Drag a piece from the tray, or
                  select it and tap its top-left destination. Pieces don't
                  rotate.
                </li>
                <li>
                  <strong>Clear the way.</strong> Fill any row or column. All
                  completed lines clear together. Use all three pieces to get a
                  fresh set.
                </li>
                <li>
                  <strong>Find your rhythm.</strong> Clear within three
                  placements of your last clear to grow your combo. Three moves
                  without clearing resets it.
                </li>
              </ol>
              <div className="scoring-box">
                <Zap size={20} />
                <div>
                  <strong>Every point, explained.</strong>
                  <p>
                    1 per block placed + 10 × lines² × combo.
                    <br />
                    Clear the entire board for a 100-point bonus.
                  </p>
                </div>
              </div>
              <p className="fine-print">
                Your run ends when none of the remaining pieces fits. No
                revives, paid boosts, timers, or forced breaks. Every new
                Classic set has a solution. Plan the order and use clears to
                make room. Your moves can block the remaining pieces. Each
                placed square earns one point, even without a clear.
              </p>
              <p className="fine-print">
                Keyboard: Tab to a piece and press Enter. Tab to the grid, use
                arrow keys to find a spot, and Enter to place. Escape deselects.
              </p>
              <Button variant="default" onClick={closePanel}>
                Got it. Let's play <ArrowRight size={17} />
              </Button>
            </>
          )}
          {panel === "settings" && (
            <>
              <Button variant="link" onClick={() => setPanel("help")}>
                <CircleHelp size={17} /> How to play
              </Button>
              <p className="modal-intro">
                Same satisfying puzzle. Your kind of atmosphere.
              </p>
              <div className="theme-picker">
                {themes.map((theme) => (
                  <Button
                    className={`theme-option ${settings.theme === theme.id ? "chosen" : ""}`}
                    key={theme.id}
                    onClick={() =>
                      setSettings((s) => ({ ...s, theme: theme.id }))
                    }
                  >
                    <span className={`theme-swatch swatch-${theme.id}`}>
                      <i />
                      <i />
                      <i />
                    </span>
                    <strong>{theme.name}</strong>
                    <small>{theme.caption}</small>
                    {settings.theme === theme.id && <Check size={16} />}
                  </Button>
                ))}
              </div>
              <h3 className="setting-heading">Block skins</h3>
              <p className="fine-print">
                Change your blocks any time, without changing your game.
              </p>
              <div className="skin-picker">
                {skins.map((skin) => (
                  <Button
                    key={skin.id}
                    className={`skin-option ${appearance.skin === skin.id ? "chosen" : ""}`}
                    aria-pressed={appearance.skin === skin.id}
                    onClick={() =>
                      setAppearance((current) => ({
                        ...current,
                        skin: skin.id,
                      }))
                    }
                  >
                    <span data-skin={skin.id}>
                      <i className="block color-3" />
                      <i className="block color-2" />
                      <i className="block color-1" />
                    </span>
                    <strong>{skin.name}</strong>
                    {appearance.skin === skin.id && <Check size={12} />}
                  </Button>
                ))}
              </div>
              <label className="setting-row">
                <span>
                  <Sparkles size={19} />
                  <span>
                    <strong>Fresh look on a clean sweep</strong>
                    <small>
                      Cycle block skins when you clear the whole board
                    </small>
                  </span>
                </span>
                <Switch
                  aria-label="Fresh look on a clean sweep"
                  checked={appearance.autoSkins}
                  onCheckedChange={(checked) =>
                    setAppearance((current) => ({
                      ...current,
                      autoSkins: checked,
                    }))
                  }
                />
              </label>
              <label className="setting-row">
                <span>
                  <Volume2 size={19} />
                  <span>
                    <strong>Little sounds</strong>
                    <small>Soft notes for satisfying moves</small>
                  </span>
                </span>
                <Switch
                  aria-label="Little sounds"
                  checked={settings.sound}
                  onCheckedChange={(checked) => {
                    if (checked) {
                      void unlockAudio();
                      void playSound(false, 1);
                    }
                    setSettings((s) => ({ ...s, sound: checked }));
                  }}
                />
              </label>
              <label className="setting-row">
                <span>
                  <Zap size={19} />
                  <span>
                    <strong>A little feedback</strong>
                    <small>
                      {isHapticsSupported()
                        ? "Vibration on this device"
                        : "Unavailable in this browser"}
                    </small>
                  </span>
                </span>
                <Switch
                  aria-label="A little feedback"
                  checked={isHapticsSupported() && settings.haptics}
                  disabled={!isHapticsSupported()}
                  onCheckedChange={(checked) =>
                    setSettings((s) => ({ ...s, haptics: checked }))
                  }
                />
              </label>
              <p className="fine-print">
                Animations follow your device's reduced-motion preference. Games
                save on this device by default. Accounts, friends, ranked scores
                and cloud saving are optional.
              </p>
              <div className="version-label">
                Slop Blast {version} · Rules {game.rulesVersion}
              </div>
              <Button variant="secondary" onClick={openAccount}>
                <UserRound size={17} />
                Account, friends & cloud saves
              </Button>
              <h3 className="setting-heading">Keep your progress</h3>
              <p className="fine-print">
                Server restarts won't affect saves on this device. Export a
                backup to move them or protect them from cleared browser data.
              </p>
              <div className="backup-controls">
                <Button variant="secondary" onClick={downloadBackup}>
                  Export saves
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => restoreInputRef.current?.click()}
                >
                  Import saves
                </Button>
              </div>
              <input
                ref={restoreInputRef}
                className="sr-only"
                type="file"
                accept="application/json,.json"
                aria-label="Import save file"
                onChange={async (event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  try {
                    if (file.size > 2_000_000)
                      throw new Error("Backup is too large.");
                    const text = await file.text();
                    parseBackup(text);
                    setPendingBackup(text);
                    setPanel("restore");
                  } catch {
                    setToast("That file isn't a valid Slop Blast backup.");
                  }
                }}
              />
            </>
          )}
          {panel === "stats" && (
            <>
              <p className="modal-intro">
                Little by little adds up. Saved on this device.
              </p>
              <div className="stats-grid grid grid-cols-2 gap-2.5">
                <div className="flex flex-col items-center gap-3 rounded-xl border border-solid border-border bg-secondary px-2 py-[22px] text-accent">
                  <Crown />
                  <strong className="font-display text-[29px] text-foreground">
                    {format(stats.best)}
                  </strong>
                  <span className="text-center text-[11px] tracking-[0.5px] text-muted-foreground">
                    BEST SCORE
                  </span>
                </div>
                <div className="flex flex-col items-center gap-3 rounded-xl border border-solid border-border bg-secondary px-2 py-[22px] text-accent">
                  <Flame />
                  <strong className="font-display text-[29px] text-foreground">
                    ×{stats.combo}
                  </strong>
                  <span className="text-center text-[11px] tracking-[0.5px] text-muted-foreground">
                    BEST COMBO
                  </span>
                </div>
                <div className="flex flex-col items-center gap-3 rounded-xl border border-solid border-border bg-secondary px-2 py-[22px] text-accent">
                  <Grid2X2 />
                  <strong className="font-display text-[29px] text-foreground">
                    {format(stats.lines)}
                  </strong>
                  <span className="text-center text-[11px] tracking-[0.5px] text-muted-foreground">
                    LINES CLEARED
                  </span>
                </div>
                <div className="flex flex-col items-center gap-3 rounded-xl border border-solid border-border bg-secondary px-2 py-[22px] text-accent">
                  <Check />
                  <strong className="font-display text-[29px] text-foreground">
                    {format(stats.games)}
                  </strong>
                  <span className="text-center text-[11px] tracking-[0.5px] text-muted-foreground">
                    GAMES FINISHED
                  </span>
                </div>
              </div>
              <p className="fine-print">
                Records include Classic, Daily and friend challenges. Clearing
                browser data removes your records. These records stay local and
                self-reported. Optional ranked games have a separate,
                replay-verified leaderboard.
              </p>
            </>
          )}
          {panel === "restore" && (
            <>
              <p className="modal-intro">
                Matching saved games, preferences and records will be replaced
                by this backup. Export your current saves first if you want to
                keep both.
              </p>
              <Button
                variant="default"
                onClick={() => {
                  try {
                    if (!pendingBackup) return;
                    const imported = parseBackup(pendingBackup);
                    restoreBackup(pendingBackup);
                    social.stopSync();
                    for (const [key, raw] of Object.entries(imported.entries)) {
                      const match = key.match(
                        /game:(classic|daily:\d{1,10}|challenge:\d{1,10})$/,
                      );
                      if (match) {
                        const importedGame = JSON.parse(raw) as GameState;
                        const importedMode = match[1].split(":")[0] as Mode;
                        try {
                          localStorage.removeItem(
                            `slop:social:v1:proof:${importedMode}:${importedGame.seed}`,
                          );
                        } catch {
                          /* Imported games still need a matching valid proof; never create one. */
                        }
                      }
                    }
                    const url = new URL(location.href);
                    url.searchParams.delete("seed");
                    url.searchParams.delete("puzzle");
                    url.searchParams.delete("daily");
                    location.replace(url.href);
                  } catch {
                    setToast(
                      "Restore failed. Check available browser storage.",
                    );
                  }
                }}
              >
                Restore and reload
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setPendingBackup(null);
                  setPanel("settings");
                }}
              >
                Keep current saves
              </Button>
            </>
          )}
          {panel === "restart" && (
            <>
              <p className="modal-intro">
                Your current {format(game.score)}-point run will be replaced.
                Your records stay right here.
              </p>
              <Button variant="default" onClick={() => reset()}>
                <RotateCcw size={17} />
                {mode === "classic"
                  ? "Start a new game"
                  : "Replay the same seed"}
              </Button>
              <Button variant="secondary" onClick={closePanel}>
                Keep this one going
              </Button>
            </>
          )}
          {panel === "daily" && (
            <>
              <div className="modal-sun">
                <Sun size={50} />
              </div>
              <p className="modal-intro">
                Classic endless play with a shared seed. A new challenge starts
                at midnight UTC.
              </p>
              <div className="scoring-box">
                <ShieldCheck size={22} />
                <div>
                  <strong>Same seed. Your choices.</strong>
                  <p>
                    Everyone starts with the same three pieces. Identical moves
                    produce identical future trays; different boards can receive
                    different trays to keep each new set solvable. No timer or
                    move limit.
                  </p>
                </div>
              </div>
              <p className="fine-print">
                Your Classic run stays saved while you play. Daily progress
                resumes on this device.
              </p>
              <Button variant="default" onClick={() => reset("daily", true)}>
                <Play size={17} /> Play today's challenge
              </Button>
            </>
          )}
          {panel === "install" && (
            <>
              <p className="modal-intro">
                Put Slop Blast on your home screen. Full-screen play, even
                without a connection after the first load.
              </p>
              <ol className="rules">
                <li>
                  <strong>iPhone or iPad</strong>Open in Safari, tap Share, then
                  “Add to Home Screen” and turn on “Open as Web App” if shown.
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
              <p className="fine-print">
                Installation needs HTTPS (or localhost). Your saved game belongs
                to this browser/device. Opening an installed app in a different
                browser may use a different save.
              </p>
            </>
          )}
          {panel === "share" && (
            <>
              <p className="modal-intro">
                I scored {format(game.score)}. Can you find a little more room?
                Copy this link to start the same seed. Later sets follow your
                board, with a solution in every new tray.
              </p>
              <input
                className="share-input"
                aria-label="Challenge link"
                value={shareUrl}
                readOnly
                onFocus={(e) => e.target.select()}
              />
              <p className="fine-print">
                No account needed for challenge links. Challenge scores stay
                local; only explicitly submitted ranked runs go to the
                leaderboard.
              </p>
            </>
          )}
          {(panel === "settings" || panel === "install") &&
            (needRefresh || offlineReady) && (
              <div className="update-box">
                <WifiOff size={16} />
                <span>
                  {needRefresh
                    ? "A fresh version is ready. Your game is saved."
                    : "Ready for offline play."}
                </span>
                {needRefresh && (
                  <Button onClick={() => void updateServiceWorker(true)}>
                    Update
                  </Button>
                )}
                <Button
                  aria-label="Dismiss update notice"
                  onClick={() => {
                    setNeedRefresh(false);
                    setOfflineReady(false);
                  }}
                >
                  <X size={15} />
                </Button>
              </div>
            )}
        </Modal>
      )}
    </div>
  );
}
