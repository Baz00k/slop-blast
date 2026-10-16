import { memo } from "react";
import type { Piece } from "../../game/engine";

type PieceViewProps = {
  piece: Piece;
  cell?: number;
  className?: string;
};

function PieceView({ piece, cell = 23, className = "" }: PieceViewProps) {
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
        row.map((value, c) => (
          <span
            key={`${r}-${c}`}
            className={value ? `block color-${piece.color}` : "piece-space"}
          />
        )),
      )}
    </span>
  );
}

export default memo(PieceView);
