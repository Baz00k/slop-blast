import { memo } from "react";
import { cn } from "@/lib/utils";
import type { Piece } from "../../game/engine";
import { blockColor, blockMaterial } from "./block";

type PieceViewProps = {
  piece: Piece;
  cell?: number;
  className?: string;
};

function PieceView({ piece, cell = 23, className }: PieceViewProps) {
  return (
    <span
      className={cn(
        "pointer-events-none inline-grid shrink-0 gap-0.5 drop-shadow-md",
        className,
      )}
      style={{
        gridTemplateColumns: `repeat(${piece.shape[0].length}, ${cell}px)`,
        gridAutoRows: `${cell}px`,
      }}
      aria-hidden="true"
    >
      {piece.shape.flatMap((row, r) =>
        row.map((value, c) => (
          <span
            key={`${r}-${c}`}
            className={
              value
                ? cn(blockMaterial, blockColor[piece.color], "rounded-xs")
                : "invisible"
            }
          />
        )),
      )}
    </span>
  );
}

export default memo(PieceView);
