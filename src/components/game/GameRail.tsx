import { Link } from "@tanstack/react-router";
import { ArrowRight, Sparkles, Sun, Trophy } from "lucide-react";
import { cn } from "@/lib/utils";
import { buttonVariants } from "../ui/button";
import DailyCountdown from "../../social/DailyCountdown";

export default function GameRail({ leaderboards }: { leaderboards: boolean }) {
  return (
    <aside className="right-rail">
      <div className="daily-card">
        <div className="daily-art">
          <Sun size={39} strokeWidth={1.4} />
        </div>
        <h2 className="font-bold">Daily challenge</h2>
        <p>One shared seed. How far can you go?</p>
        <Link
          to="/daily"
          className={cn(buttonVariants({ size: "lg" }), "w-full")}
        >
          Play the daily challenge <ArrowRight size={17} />
        </Link>
        {leaderboards && (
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
        <DailyCountdown className="daily-date" />
      </div>
      <div className="how-card">
        <div className="rail-title">
          <h3 className="font-bold">Small moves. Big clears.</h3>
          <Sparkles size={18} />
        </div>
        <div className="how-step">
          <span>01</span>
          <p>
            <strong>Find a home</strong>Drag any of the three blocks onto the
            grid.
          </p>
        </div>
        <div className="how-step">
          <span>02</span>
          <p>
            <strong>Make a line</strong>Fill a row or column to clear it. More
            at once, more points.
          </p>
        </div>
        <div className="how-step">
          <span>03</span>
          <p>
            <strong>Keep the rhythm</strong>Clear again within three moves to
            build your combo.
          </p>
        </div>
      </div>
    </aside>
  );
}
