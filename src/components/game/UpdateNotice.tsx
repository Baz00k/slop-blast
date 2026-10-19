import { WifiOff, X } from "lucide-react";
import { Button } from "../ui/button";
import type { AppContextValue } from "../../app-context";

export default function UpdateNotice({
  needRefresh,
  offlineReady,
  apply,
  dismiss,
}: AppContextValue["update"]) {
  if (!needRefresh && !offlineReady) return null;
  return (
    <div className="update-box">
      <WifiOff size={16} />
      <span>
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
