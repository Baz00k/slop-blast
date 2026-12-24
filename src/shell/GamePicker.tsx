import { Button } from "@/components/ui/button";
import type { GameId } from "../games/contract";
import { games } from "../games/registry";

/** Picks whose records or leaderboard a page shows. */
export function GamePicker({
  value,
  onChange,
}: {
  value: GameId;
  onChange: (game: GameId) => void;
}) {
  if (games.length < 2) return null;
  return (
    <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Game">
      {games.map(({ id, title }) => (
        <Button
          key={id}
          variant={id === value ? "secondary" : "ghost"}
          aria-pressed={id === value}
          onClick={() => onChange(id)}
        >
          {title}
        </Button>
      ))}
    </div>
  );
}
