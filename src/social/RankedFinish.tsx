import { useEffect, useRef, useState } from "react";
import { Trophy, X } from "lucide-react";
import type { GameMeta } from "../games/contract";
import { defaultGame } from "../games/registry";
import { Button } from "../components/ui/button";
import type { AccountController } from "./useAccount";
import {
  readRankFeedback,
  savedScoreLabel,
  type LeaderboardScope,
  type RankedFinish as Finish,
  type RankFeedback,
} from "./rank-feedback";

const NOTIFICATION_MS = 8000;

type Props = {
  game?: GameMeta;
  finish: Finish | null;
  account: AccountController;
  onView: (mode: Finish["mode"], scope: LeaderboardScope) => void;
  onDismiss?: () => void;
};

export default function RankedFinish({
  game = defaultGame,
  finish,
  account,
  onView,
  onDismiss,
}: Props) {
  const owner = account.session?.user?.id ?? null;
  const key = finish ? `${finish.owner}:${finish.runId}` : null;
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [result, setResult] = useState<{
    key: string;
    feedback: RankFeedback;
  } | null>(null);
  // One cached promise prevents repeated reads on rerenders, refreshes and
  // StrictMode's setup/cleanup cycle. No polling, retry timer or event history.
  const read = useRef<{
    key: string;
    work: Promise<RankFeedback>;
  } | null>(null);
  const visible = !!(
    finish &&
    owner === finish.owner &&
    account.ready &&
    key !== dismissed
  );
  useEffect(() => {
    if (!finish || owner !== finish.owner) {
      read.current = null;
      return;
    }
    if (!visible || !account.online || !key) return;
    let active = true;
    if (read.current?.key !== key)
      read.current = {
        key,
        work: readRankFeedback(finish, account.call, game),
      };
    void read.current.work
      .then((feedback) => {
        if (active) setResult({ key, feedback });
      })
      .catch(() => {
        // Optional rank enrichment must never turn a saved score into an error.
      });
    return () => {
      active = false;
    };
  }, [finish, key, owner, visible, account.online, account.call, game]);

  const feedback = result?.key === key ? result.feedback : null;
  const shown = visible && !!feedback?.milestone;
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => {
      setDismissed(key);
      onDismiss?.();
    }, NOTIFICATION_MS);
    return () => clearTimeout(timer);
  }, [shown, key, onDismiss]);

  if (!shown || !finish || !feedback) return null;
  return (
    <div
      className="ranked-finish fixed bottom-21 left-1/2 z-75 grid w-[min(27.5rem,calc(100vw-1.5rem))] -translate-x-1/2 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2.5 rounded-xl border border-border bg-card p-3 text-xs/normal text-foreground shadow-xl"
      role="status"
      aria-live="polite"
    >
      <Trophy size={20} aria-hidden="true" className="mt-1 text-gold" />
      <div>
        <strong className="block text-sm">
          {savedScoreLabel(finish, game)}
        </strong>
        {feedback.detail && (
          <p className="my-1 wrap-anywhere text-muted-foreground">
            {feedback.detail}
          </p>
        )}
        <Button
          variant="ghost"
          onClick={() => {
            setDismissed(key);
            onDismiss?.();
            onView(finish.mode, feedback.scope);
          }}
        >
          View leaderboard
        </Button>
      </div>
      <Button
        variant="ghost"
        size="icon-lg"
        aria-label="Dismiss score notification"
        onClick={() => {
          setDismissed(key);
          onDismiss?.();
        }}
      >
        <X size={16} aria-hidden="true" />
      </Button>
    </div>
  );
}
