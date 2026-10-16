import { describe, expect, it, vi } from "vitest";
import {
  rankFeedback,
  readRankFeedback,
  savedScoreLabel,
  type FinishLeaderboard,
  type RankedFinish,
} from "./rank-feedback";

const finish: RankedFinish = {
  runId: "finished-run",
  owner: "me",
  mode: "classic",
  seed: 42,
  score: 1234,
};
function board(
  entries: { id: string; rank: number; score?: number }[],
  day: string | null = null,
): FinishLeaderboard {
  return {
    day,
    entries: entries.map(({ id, rank, score = finish.score }) => ({
      user: { id, username: id },
      rank,
      score,
      lines: 1,
      moves: 12,
      submittedAt: 100,
    })),
  };
}

describe("confirmed ranking feedback", () => {
  it("immediately confirms only the mode and acknowledged score, not a rank", () => {
    expect(savedScoreLabel(finish)).toBe("Classic score saved: 1,234.");
    expect(savedScoreLabel({ ...finish, mode: "daily" })).toBe(
      "Daily score saved: 1,234.",
    );
    expect(rankFeedback(finish)).toEqual({
      detail: "",
      scope: "global",
      milestone: false,
    });
  });

  it("uses returned ranks, preferring friends when real competitors appear", () => {
    expect(
      rankFeedback(
        finish,
        board([{ id: "me", rank: 19 }]),
        board([
          { id: "me", rank: 3 },
          { id: "friend", rank: 1 },
        ]),
      ),
    ).toEqual({
      detail: "#3 among friends · #19 overall.",
      scope: "friends",
      milestone: true,
    });
  });

  it("does not celebrate first among friends when self is the only candidate", () => {
    expect(
      rankFeedback(
        finish,
        board([{ id: "me", rank: 50 }]),
        board([{ id: "me", rank: 1 }]),
      ),
    ).toEqual({ detail: "#50 overall.", scope: "global", milestone: false });
  });

  it("qualifies an older higher personal best rather than ranking the current score", () => {
    const result = rankFeedback(
      finish,
      board([{ id: "me", rank: 8, score: 5000 }]),
      board([
        { id: "friend", rank: 1, score: 6000 },
        { id: "me", rank: 2, score: 5000 },
      ]),
    );
    expect(result.detail).toBe(
      "Your best: #2 among friends · Your best: #8 overall.",
    );
    expect(result.scope).toBe("friends");
  });

  it("flags a milestone only for a top-10 rank earned by this run's score", () => {
    const milestone = (rank: number, score = finish.score) =>
      rankFeedback(finish, board([{ id: "me", rank, score }])).milestone;
    expect(milestone(1)).toBe(true);
    expect(milestone(10)).toBe(true);
    expect(milestone(11)).toBe(false);
    expect(milestone(2, 5000)).toBe(false);
  });

  it("does not invent an off-board position or rank from a stale lower best", () => {
    expect(
      rankFeedback(
        finish,
        board([{ id: "me", rank: 51 }]),
        board([
          { id: "friend", rank: 1 },
          { id: "me", rank: 2, score: finish.score - 1 },
        ]),
      ),
    ).toEqual({ detail: "", scope: "friends", milestone: false });
    expect(rankFeedback(finish, board([{ id: "other", rank: 1 }])).detail).toBe(
      "",
    );
  });

  it("never reports a historical Daily finish as today's ranking", () => {
    const daily = { ...finish, mode: "daily" as const, seed: 20261015 };
    const today = board(
      [
        { id: "me", rank: 1 },
        { id: "friend", rank: 2 },
      ],
      "2026-10-16",
    );
    expect(rankFeedback(daily, today, today)).toEqual({
      detail: "",
      scope: "global",
      milestone: false,
    });
    expect(rankFeedback({ ...daily, seed: 20261016 }, today, today)).toEqual({
      detail: "#1 among friends · #1 overall.",
      scope: "friends",
      milestone: true,
    });
  });

  it("checks each board's Daily boundary independently across midnight", () => {
    const daily = { ...finish, mode: "daily" as const, seed: 20261016 };
    expect(
      rankFeedback(
        daily,
        board([{ id: "me", rank: 10 }], "2026-10-16"),
        board(
          [
            { id: "me", rank: 1 },
            { id: "friend", rank: 2 },
          ],
          "2026-10-17",
        ),
      ),
    ).toEqual({ detail: "#10 overall.", scope: "global", milestone: true });
    expect(rankFeedback(daily, board([{ id: "me", rank: 1 }])).detail).toBe("");
  });

  it("ignores invalid ranks and any row outside the actual returned top 50", () => {
    for (const rank of [0, -1, 1.5, NaN, 51])
      expect(rankFeedback(finish, board([{ id: "me", rank }])).detail).toBe("");
    const rows = Array.from({ length: 50 }, (_, index) => ({
      id: `other-${index}`,
      rank: index + 1,
    }));
    rows.push({ id: "me", rank: 1 });
    expect(rankFeedback(finish, board(rows)).detail).toBe("");
  });

  it("performs exactly two read-only requests and preserves a successful board", async () => {
    const call = vi.fn(async (path: string): Promise<FinishLeaderboard> => {
      if (path.endsWith("friends")) throw new Error("Unavailable");
      return board([{ id: "me", rank: 7 }]);
    });
    await expect(readRankFeedback(finish, call)).resolves.toEqual({
      detail: "#7 overall.",
      scope: "global",
      milestone: true,
    });
    expect(call.mock.calls).toEqual([
      ["leaderboard?mode=classic&scope=global"],
      ["leaderboard?mode=classic&scope=friends"],
    ]);
  });

  it("treats both failures as score-saved-only, without a retry loop or sync error", async () => {
    const call = vi.fn(async (): Promise<FinishLeaderboard> => {
      throw new Error("Offline");
    });
    await expect(readRankFeedback(finish, call)).resolves.toEqual({
      detail: "",
      scope: "global",
      milestone: false,
    });
    expect(call).toHaveBeenCalledTimes(2);
  });
});
