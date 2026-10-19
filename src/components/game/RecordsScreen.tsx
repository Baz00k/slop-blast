import { Check, Crown, Flame, Grid2X2 } from "lucide-react";
import type { Stats } from "../../storage";

type RecordsScreenProps = {
  records: Stats | null;
  accountRecords: boolean;
  unavailableReason: "offline" | "sync" | null;
};

export default function RecordsScreen({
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
              value: records.best.toLocaleString(),
              icon: Crown,
            },
            { label: "BEST COMBO", value: `×${records.combo}`, icon: Flame },
            {
              label: "LINES CLEARED",
              value: records.lines.toLocaleString(),
              icon: Grid2X2,
            },
            {
              label: "GAMES FINISHED",
              value: records.games.toLocaleString(),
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
          ? "Account records include completed, verified Classic and Daily games."
          : "Device records include Classic, Daily and friend challenges."}
      </p>
    </>
  );
}
