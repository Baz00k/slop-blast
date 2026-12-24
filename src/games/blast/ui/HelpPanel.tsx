import { ArrowRight, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function HelpPanel({ onPlay }: { onPlay: () => void }) {
  return (
    <>
      <p className="mb-6 text-sm/relaxed text-muted-foreground">
        No clock. No rush. Just an 8 × 8 grid and a little possibility.
      </p>
      <ol className="my-3 list-decimal pl-6 text-sm/relaxed text-muted-foreground *:mb-4 *:pl-1.5 [&_strong]:block [&_strong]:text-foreground">
        <li>
          <strong>Make room.</strong> Drag a piece from the tray, or select it
          and tap its top-left destination. Pieces don't rotate.
        </li>
        <li>
          <strong>Clear the way.</strong> Fill any row or column. All completed
          lines clear together. Use all three pieces to get a fresh set.
        </li>
        <li>
          <strong>Find your rhythm.</strong> Clear within three placements of
          your last clear to grow your combo. Three moves without clearing
          resets it.
        </li>
      </ol>
      <div className="my-5 flex gap-3 rounded-lg border border-border bg-accent-soft p-4 text-accent">
        <Zap size={20} className="shrink-0" />
        <div>
          <strong className="text-sm text-foreground">
            Every point, explained.
          </strong>
          <p className="mt-1 text-xs/relaxed text-muted-foreground">
            1 per block placed + 10 × lines² × combo.
            <br />
            Clear the entire board for a 100-point bonus.
          </p>
        </div>
      </div>
      <p className="my-5 text-xs/relaxed text-muted-foreground">
        Your run ends when none of the remaining pieces fits. No revives, paid
        boosts, timers, or forced breaks. Every new Classic set has a solution.
        Plan the order and use clears to make room. Your moves can block the
        remaining pieces.
      </p>
      <p className="my-5 text-xs/relaxed text-muted-foreground">
        Daily is a shared puzzle with a new challenge each day. Everyone starts
        with the same three pieces, and identical moves produce identical future
        trays. Your Classic run stays saved while you play.
      </p>
      <p className="my-5 text-xs/relaxed text-muted-foreground">
        Keyboard: Tab to a piece and press Enter. Tab to the grid, use arrow
        keys to find a spot, and Enter to place. Escape deselects.
      </p>
      <Button size="lg" className="mt-5 w-full" onClick={onPlay}>
        Got it. Let's play <ArrowRight size={17} />
      </Button>
    </>
  );
}
