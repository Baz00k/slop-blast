import { Link } from "@tanstack/react-router";
import { ArrowRight, Sparkles, Sun, Trophy } from "lucide-react";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { useApp } from "../../../shell/app-context";
import DailyCountdown from "../../../social/DailyCountdown";

const steps = [
  {
    title: "Find a home",
    text: "Drag any of the three blocks onto the grid.",
  },
  {
    title: "Make a line",
    text: "Fill a row or column to clear it. More at once, more points.",
  },
  {
    title: "Keep the rhythm",
    text: "Clear again within three moves to build your combo.",
  },
];

export default function GameRail() {
  const { accountsEnabled } = useApp();
  return (
    <aside className="flex min-w-0 flex-col gap-6 max-lg:hidden compact:hidden">
      <div className="relative overflow-hidden rounded-2xl border border-border bg-card p-6 max-xl:p-4">
        <div className="mb-3 flex h-16 items-center text-accent">
          <Sun size={39} strokeWidth={1.4} className="ml-2 -rotate-10" />
        </div>
        <h2 className="mt-2.5 mb-3 font-display text-2xl/snug font-bold tracking-tight">
          Daily challenge
        </h2>
        <p className="mb-5 text-xs/relaxed text-muted-foreground">
          One shared seed. How far can you go?
        </p>
        <Link
          to="/daily"
          className={cn(buttonVariants({ size: "lg" }), "w-full")}
        >
          Play the daily challenge <ArrowRight size={17} />
        </Link>
        {accountsEnabled && (
          <Link
            to="/leaderboards"
            search={{ mode: "daily" }}
            className={cn(
              buttonVariants({ variant: "secondary", size: "lg" }),
              "mt-2.5 w-full",
            )}
          >
            <Trophy size={16} /> Daily leaderboard
          </Link>
        )}
        <DailyCountdown className="mt-4 block text-center text-2xs tracking-wide text-muted-foreground" />
      </div>
      <div className="px-1">
        <div className="flex items-center justify-between text-muted-foreground">
          <h3 className="text-sm font-bold text-foreground">
            Small moves. Big clears.
          </h3>
          <Sparkles size={18} />
        </div>
        {steps.map((step, index) => (
          <div key={step.title} className="mt-4 flex items-start gap-3">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-2xs text-accent">
              {String(index + 1).padStart(2, "0")}
            </span>
            <p className="text-xs/relaxed text-muted-foreground">
              <strong className="mb-1 block text-foreground">
                {step.title}
              </strong>
              {step.text}
            </p>
          </div>
        ))}
      </div>
    </aside>
  );
}
