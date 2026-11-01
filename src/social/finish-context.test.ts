import { describe, expect, it } from "vitest";
import { bestNote, friendNote, type FinishedRun } from "./finish-context";
import type { FinishLeaderboard } from "./rank-feedback";

const run: FinishedRun = { mode: "classic", seed: 42, score: 1000 };
function board(
  entries: { id: string; rank: number; score: number }[],
  day: string | null = null,
): FinishLeaderboard {
  return {
    day,
    entries: entries.map(({ id, rank, score }) => ({
      user: { id, username: id },
      rank,
      score,
      lines: 1,
      moves: 12,
      submittedAt: 100,
    })),
  };
}

describe("personal best context", () => {
  it("says nothing without an earlier best to compare", () => {
    expect(bestNote(500, null)).toBeNull();
    expect(bestNote(500, 0)).toBeNull();
  });

  it("states the exact gap above, at or below the previous best", () => {
    expect(bestNote(1500, 1200)).toBe("+300 over your previous best.");
    expect(bestNote(1200, 1200)).toBe("Tied your best.");
    expect(bestNote(800, 2040)).toBe("1,240 short of your best of 2,040.");
  });
});

describe("next friend context", () => {
  it("names the closest friend above this score", () => {
    expect(
      friendNote(
        run,
        "me",
        board([
          { id: "ana", rank: 1, score: 5000 },
          { id: "bo", rank: 2, score: 1820 },
          { id: "me", rank: 3, score: 900 },
          { id: "cy", rank: 4, score: 400 },
        ]),
      ),
    ).toBe("Next friend up: bo, 820 ahead of this score.");
  });

  it("measures from an older higher best, and says so", () => {
    const entries = [
      { id: "ana", rank: 1, score: 5000 },
      { id: "me", rank: 2, score: 4000 },
      { id: "bo", rank: 3, score: 1820 },
    ];
    expect(friendNote(run, "me", board(entries))).toBe(
      "Next friend up: ana, 1,000 ahead of your Classic best.",
    );
    expect(
      friendNote(
        { ...run, mode: "daily", seed: 20261102 },
        "me",
        board(entries, "2026-11-02"),
      ),
    ).toBe("Next friend up: ana, 1,000 ahead of your best today.");
  });

  it("picks the friend directly above among equal scores", () => {
    expect(
      friendNote(
        run,
        "me",
        board([
          { id: "ana", rank: 1, score: 1500 },
          { id: "bo", rank: 2, score: 1500 },
          { id: "me", rank: 3, score: 1000 },
        ]),
      ),
    ).toBe("Next friend up: bo, 500 ahead of this score.");
  });

  it("reports leading or tying at the top only when no friend is above", () => {
    expect(
      friendNote(run, "me", board([{ id: "bo", rank: 1, score: 999 }])),
    ).toBe("This score tops your friends' board.");
    expect(
      friendNote(
        run,
        "me",
        board([
          { id: "me", rank: 1, score: 3000 },
          { id: "bo", rank: 2, score: 999 },
        ]),
      ),
    ).toBe("Your Classic best tops your friends' board.");
    expect(
      friendNote(run, "me", board([{ id: "bo", rank: 1, score: 1000 }])),
    ).toBe("This score ties bo at the top of your friends' board.");
  });

  it("says nothing without friends on the board", () => {
    expect(friendNote(run, "me", null)).toBeNull();
    expect(friendNote(run, "me", board([]))).toBeNull();
    expect(
      friendNote(run, "me", board([{ id: "me", rank: 1, score: 50 }])),
    ).toBeNull();
  });

  it("never compares a Daily run with another day's board", () => {
    const daily = { ...run, mode: "daily" as const, seed: 20261101 };
    expect(
      friendNote(
        daily,
        "me",
        board([{ id: "bo", rank: 1, score: 2000 }], "2026-11-02"),
      ),
    ).toBeNull();
  });

  it("does not guess when a full top 50 may hide a closer friend", () => {
    const rows = Array.from({ length: 50 }, (_, index) => ({
      id: `friend-${index}`,
      rank: index + 1,
      score: 10_000 - index * 100,
    }));
    // The last visible row scores 5,100; friends between it and 1,000 are unseen.
    expect(friendNote(run, "me", board(rows))).toBeNull();
    expect(friendNote({ ...run, score: 5150 }, "me", board(rows))).toBe(
      "Next friend up: friend-48, 50 ahead of this score.",
    );
  });
});
