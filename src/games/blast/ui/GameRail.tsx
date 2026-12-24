import { Sparkles } from "lucide-react";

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
  return (
    <aside className="flex min-w-0 flex-col gap-6 max-lg:hidden compact:hidden">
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
