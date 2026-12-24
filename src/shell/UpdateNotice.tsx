import { WifiOff, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AppContextValue } from "./app-context";

export default function UpdateNotice({
  needRefresh,
  offlineReady,
  apply,
  dismiss,
}: AppContextValue["update"]) {
  if (!needRefresh && !offlineReady) return null;
  return (
    <div className="mt-5 flex items-center gap-2 rounded-lg bg-accent-soft p-3 text-xs/relaxed text-muted-foreground">
      <WifiOff size={16} className="shrink-0" />
      <span className="min-w-0 flex-1">
        {needRefresh
          ? "A fresh version is ready. Your game is saved."
          : "Ready for offline play."}
      </span>
      {needRefresh && (
        <Button variant="ghost" size="lg" onClick={apply}>
          Update
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-lg"
        aria-label="Dismiss update notice"
        onClick={dismiss}
      >
        <X size={15} />
      </Button>
    </div>
  );
}
