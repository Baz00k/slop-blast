import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Check, Flame, Share2 } from "lucide-react";
import { useRouter } from "@tanstack/react-router";
import { cn } from "@/lib/utils";
import Modal from "@/components/Modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { linkRules } from "../../../navigation";
import GameFrame, { scoreSide, toolbarButton } from "../../../shell/GameFrame";
import DailyCountdown from "../../../social/DailyCountdown";
import type { GameProps, GameUi } from "../../ui";
import { canPlace, placePiece, previewLines, type GameState } from "../engine";
import type { ReplayMove } from "../replay";
import { appearance } from "./appearance";
import { blockColor, blockMaterial } from "./block";
import { dragLift, dragPosition } from "./drag";
import GameRail from "./GameRail";
import HelpPanel from "./HelpPanel";
import PieceView from "./PieceView";
import { nextSkin } from "./skins";
import "./skins.css";
import "./extra-skins.css";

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
type Effect = {
  cells: [number, number][];
  points: number;
  lines: number;
  combo: number;
  allClear: boolean;
  id: number;
  fragments: { row: number; col: number; color: number }[];
};
const format = (n: number) => n.toLocaleString();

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

function Board({
  state: game,
  run: { mode },
  active,
  dispatch,
  feedback,
  toast,
  epoch,
}: GameProps<GameState, ReplayMove>) {
  const router = useRouter();
  const { skin } = appearance.useValue();
  const [selected, setSelected] = useState<number | null>(null);
  const [hover, setHover] = useState<{ row: number; col: number } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [effect, setEffect] = useState<Effect | null>(null);
  const [shareUrl, setShareUrl] = useState("");
  const [sharing, setSharing] = useState(false);
  const [focusCell, setFocusCell] = useState(0);
  const boardRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const gameRef = useRef(game);
  // This board stays mounted between runs so blocks can animate from one to
  // the next. Whatever the hand was doing ends with the run or the page.
  const [seen, setSeen] = useState(epoch);
  if (seen !== epoch) {
    setSeen(epoch);
    setSelected(null);
    setHover(null);
    setDrag(null);
    setEffect(null);
  }
  useLayoutEffect(() => {
    dragRef.current = null;
  }, [epoch]);
  useEffect(
    () =>
      router.subscribe("onLoad", () => {
        setSelected(null);
        setHover(null);
        setDrag(null);
        setSharing(false);
        dragRef.current = null;
      }),
    [router],
  );
  useLayoutEffect(() => {
    gameRef.current = game;
  }, [game]);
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
    const { dataset } = document.documentElement;
    dataset.skin = skin;
    // Other games' blocks are not Blast's to decorate.
    return () => void delete dataset.skin;
  }, [skin]);
  useEffect(() => {
    if (!effect) return;
    const id = setTimeout(() => setEffect(null), 900);
    return () => clearTimeout(id);
  }, [effect]);

  function commit(index: number, row: number, col: number) {
    const current = gameRef.current;
    const piece = current.tray[index];
    const result = placePiece(current, index, row, col);
    if (!piece || !result || !dispatch({ index, row, col })) {
      toast("That piece needs more room. Try another spot.");
      return;
    }
    gameRef.current = result.state;
    setSelected(null);
    setHover(null);
    feedback(result.lineCount > 0, result.state.combo);
    if (result.allClear) {
      const current = appearance.get();
      if (current.autoSkins)
        appearance.set({ ...current, skin: nextSkin(current.skin) });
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
    if (e.button !== 0 || !active || dragRef.current) return;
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
      toast("Challenge link copied. Send it to your people.");
    } catch {
      setSharing(true);
    }
  }

  return (
    <>
      <GameFrame
        label="Block puzzle game"
        modeLabel={
          mode === "daily"
            ? "DAILY CHALLENGE"
            : mode === "challenge"
              ? "FRIEND CHALLENGE"
              : undefined
        }
        topline={
          mode === "daily" && (
            <DailyCountdown className="text-2xs text-muted-foreground" />
          )
        }
        side={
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
        }
        tools={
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
        }
        announcement={
          effect
            ? `${effect.lines} lines cleared, ${effect.points} points.`
            : undefined
        }
        overMessage="No pieces fit."
        overActions={
          <Button variant="link" size="lg" onClick={() => void share()}>
            <Share2 size={16} /> Share this challenge
          </Button>
        }
        controls={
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
        }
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
            <div className="grid min-h-0 grid-cols-8 gap-1" role="row" key={r}>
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
      </GameFrame>
      <GameRail />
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
      {sharing && (
        <Modal title="Challenge a friend" onClose={() => setSharing(false)}>
          <p className="mb-6 text-sm/relaxed text-muted-foreground">
            I scored {format(game.score)}. Can you find a little more room? Copy
            this link to start the same seed. Later sets follow your board, with
            a solution in every new tray.
          </p>
          <Input
            aria-label="Challenge link"
            value={shareUrl}
            readOnly
            onFocus={(e) => e.target.select()}
          />
          <p className="my-5 text-xs/relaxed text-muted-foreground">
            No account needed for challenge links. Challenge scores stay local.
            Eligible signed-in games join leaderboards automatically.
          </p>
        </Modal>
      )}
    </>
  );
}

export const ui: GameUi<GameState, ReplayMove> = {
  Board,
  Help: HelpPanel,
  persistent: true,
};
