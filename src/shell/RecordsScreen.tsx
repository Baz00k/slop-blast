import { Check, Crown, Flame, Grid2X2, Sparkles } from "lucide-react";
import type { GameMeta } from "../games/contract";
import type { Records } from "../games/records";
import { defaultGame } from "../games/registry";

const icons = { flame: Flame, grid: Grid2X2 };

type RecordsScreenProps = {
  game?: GameMeta;
  records: Records | null;
  accountRecords: boolean;
  unavailableReason: "offline" | "sync" | null;
};

export default function RecordsScreen({
  game = defaultGame,
  records,
  accountRecords,
  unavailableReason,
}: RecordsScreenProps) {
  return (
    <>
      <h2 className="my-5 text-2xl font-bold">Records</h2>
      <p className="mb-6 text-sm/relaxed text-muted-foreground">
        {accountRecords
          ? "Your account records."
          : "Your records on this device."}
      </p>
      {!records ? (
        <p className="social-copy" role="status">
          {unavailableReason === "offline"
            ? "Account records are unavailable offline."
            : unavailableReason === "sync"
              ? "Account records are unavailable. Check Account to continue."
              : "Loading records…"}
        </p>
      ) : (
        <div className="stats-grid grid grid-cols-2 gap-2.5">
          {[
            {
              label: "BEST SCORE",
              value: records.best!.toLocaleString(),
              icon: Crown,
            },
            ...Object.entries(game.stats)
              .filter(([, stat]) => stat.records !== "none")
              .map(([id, { label, prefix = "", icon }]) => ({
                label: label.toUpperCase(),
                value: prefix + records[id]!.toLocaleString(),
                icon: icon ? icons[icon] : Sparkles,
              })),
            {
              label: "GAMES FINISHED",
              value: records.games!.toLocaleString(),
              icon: Check,
            },
          ].map(({ label, value, icon: Icon }) => (
            <div
              key={label}
              className="flex flex-col items-center gap-3 rounded-xl border border-solid border-border bg-secondary px-2 py-[22px] text-accent"
            >
              <Icon />
              <strong className="font-display text-[29px] text-foreground">
                {value}
              </strong>
              <span className="text-center text-[11px] tracking-[0.5px] text-muted-foreground">
                {label}
              </span>
            </div>
          ))}
        </div>
      )}
      <p className="my-5 text-xs/relaxed text-muted-foreground">
        {accountRecords
          ? `Account records include completed, verified ${game.rankedModes.map((mode) => game.modes[mode]).join(" and ")} games.`
          : (game.recordsNote ??
            "Device records include every game you finish here.")}
      </p>
    </>
  );
}
