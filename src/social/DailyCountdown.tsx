import { useEffect, useState } from "react";

/** UTC is the puzzle boundary; the displayed duration needs no time zone. */
export function dailyResetLabel(now: number): string {
  const current = new Date(now);
  const midnight = Date.UTC(
    current.getUTCFullYear(),
    current.getUTCMonth(),
    current.getUTCDate() + 1,
  );
  const minutes = Math.max(1, Math.ceil((midnight - now) / 60_000));
  if (minutes < 60)
    return `Resets in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.ceil(minutes / 60);
  return `Resets in ${hours} ${hours === 1 ? "hour" : "hours"}`;
}

export default function DailyCountdown({ className }: { className?: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, 60_000);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return <span className={className}>{dailyResetLabel(now)}</span>;
}
