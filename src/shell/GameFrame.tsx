import { useEffect, useRef, type ReactNode } from "react";
import {
  Crown,
  Palette,
  Play,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react";
import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/components/ui/button";
import { playSound, unlockAudio } from "../audio";
import FinishContext from "../social/FinishContext";
import { useApp } from "./app-context";
import Score from "./Score";

export const toolbarButton =
  "min-w-11 px-1.5 text-[11px] text-muted-foreground hover:text-foreground compact:landscape:gap-1 compact:landscape:px-0.5 compact:landscape:text-[10px]";

// Phones size the board from the height left over by the controls around it.
const landscapeBoard =
  "[--land-board:min(calc(var(--app-height)_-_env(safe-area-inset-top)_-_env(safe-area-inset-bottom)_-_2.5rem),calc(100vw_-_env(safe-area-inset-left)_-_env(safe-area-inset-right)_-_19.5rem))]";

export const scoreSide =
  "flex items-center gap-2 compact:gap-1 compact:[&>svg]:size-4 [&>span]:flex [&>span]:flex-col [&>span]:gap-1 [&>span]:text-2xs [&>span]:font-semibold [&>span]:tracking-widest compact:[&>span]:leading-3 compact:[&>span]:tracking-wider [&_strong]:font-display [&_strong]:text-lg [&_strong]:leading-tight";

const format = (n: number) => n.toLocaleString();

type GameFrameProps = {
  /** Names the game for screen readers. */
  label: string;
  /** Top-left caption. Defaults to the mode's name. */
  modeLabel?: string;
  /** Top-right corner. */
  topline?: ReactNode;
  /** Beside the score, for a secondary number. Wrap it in scoreSide. */
  side?: ReactNode;
  /** The board. It gets a square on phones held sideways. */
  children: ReactNode;
  /** Below the board, or beside it on phones held sideways. */
  controls?: ReactNode;
  /** Extra toolbar buttons, styled with toolbarButton. */
  tools?: ReactNode;
  /** Read aloud after each change. */
  announcement?: string;
  /** Why the game ended. */
  overMessage: string;
  /** Extra actions on the game-over panel. */
  overActions?: ReactNode;
};

/** The card around every game: score, toolbar, game over. It takes everything
 * but its content from the shell, so games only fill in the parts they need. */
export default function GameFrame({
  label,
  modeLabel,
  topline,
  side,
  children,
  controls,
  tools,
  announcement = "",
  overMessage,
  overActions,
}: GameFrameProps) {
  const {
    account,
    game: meta,
    mode,
    run: game,
    records,
    previousBest,
    settings,
    setSettings,
    boardInFront,
    restart,
    askRestart,
  } = useApp();
  const replayRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (game.over && boardInFront) replayRef.current?.focus();
    // Focus once at game over, not whenever another panel closes.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [game.over]);
  return (
    <>
      <section
        className={cn(
          "game-card relative min-w-0 overflow-hidden rounded-2xl border border-border bg-linear-145 from-game to-navy px-6 pt-4 text-foreground shadow-xl",
          "compact:m-0 compact:w-[min(100%,calc(var(--app-height)_-_env(safe-area-inset-top)_-_env(safe-area-inset-bottom)_-_16.5rem))] compact:shrink-0 compact:px-2.5 compact:pt-2 compact:shadow-none compact:portrait:w-[min(100%,28rem)]",
          landscapeBoard,
          "compact:landscape:grid compact:landscape:h-full compact:landscape:w-auto compact:landscape:grid-cols-[var(--land-board)_minmax(11rem,14rem)] compact:landscape:grid-rows-[1.5rem_4rem_1fr_3rem] compact:landscape:gap-x-4 compact:landscape:rounded-xl compact:landscape:p-2.5",
        )}
        aria-label={label}
      >
        <div className="game-topline flex min-h-6 items-center justify-between compact:min-h-4.5 compact:px-0.5 compact:landscape:col-start-2 compact:landscape:row-start-1">
          <div className="mode-label flex items-center gap-2 text-2xs font-semibold tracking-widest text-muted-foreground compact:leading-4.5 compact:tracking-wider">
            <span className="size-1.5 shrink-0 rounded-full bg-accent" />
            {modeLabel ?? meta.modes[mode]!.toUpperCase()}
          </div>
          {topline}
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
          {side}
        </div>
        <div
          className={cn(
            "relative min-h-0 min-w-0",
            "compact:portrait:mx-auto compact:portrait:w-[min(100%,calc(var(--app-height)_-_env(safe-area-inset-top)_-_env(safe-area-inset-bottom)_-_21rem))]",
            "compact:landscape:col-start-1 compact:landscape:row-span-full compact:landscape:w-(--land-board) compact:landscape:self-center",
          )}
        >
          {children}
        </div>
        {controls && (
          <div className="compact:landscape:col-start-2 compact:landscape:row-start-3">
            {controls}
          </div>
        )}
        <div className="game-toolbar -mx-6 flex min-h-12 items-center gap-2 border-t border-border px-3 py-1 compact:-mx-2.5 compact:h-12 compact:gap-0 compact:px-1 compact:py-0.5 compact:landscape:col-start-2 compact:landscape:row-start-4 compact:landscape:mx-0 compact:landscape:px-0">
          <Button
            variant="ghost"
            size="lg"
            className={toolbarButton}
            onClick={askRestart}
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
              setSettings({ ...settings, sound: !settings.sound });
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
          {tools}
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
                {overMessage}
              </p>
              {!!previousBest && game.score > previousBest && (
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
              <FinishContext
                account={account}
                game={meta}
                mode={mode}
                seed={game.seed}
                score={game.score}
                previousBest={previousBest}
              />
              <Button
                size="lg"
                className="mt-5 w-full"
                ref={replayRef}
                onClick={restart}
              >
                <Play fill="currentColor" /> Let's go again
              </Button>
              {overActions}
            </div>
          </div>
        )}
      </section>

      <div className="sr-only" role="status" aria-live="polite">
        Score {game.score}. {announcement}{" "}
        {game.over ? `Game over. ${overMessage}` : ""}
      </div>
    </>
  );
}
