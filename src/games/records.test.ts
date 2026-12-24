import { expect, it } from "vitest";
import { emptyRecords, recordMove, validRecords } from "./records";
import { arrows, arrowsMeta } from "./testing/arrows";
import { blast } from "./testing/blast";
import { terminal } from "../social/automation-test-support";

it("counts Blast placement by placement, as its device records always have", () => {
  let records = emptyRecords(blast.meta);
  const steps = terminal(42);
  for (const { before, after } of steps) {
    records = recordMove(blast, records, before, after);
    expect(records).toEqual({
      best: after.score,
      games: Number(after.over),
      lines: after.lines,
      combo: after.bestCombo,
    });
  }
  expect(validRecords(blast.meta, records)).toBe(true);
});

it("counts other games once, when a run ends", () => {
  const start = arrows.newRun("sprint", 2);
  const next = arrows.play(start, "right")!;
  const empty = emptyRecords(arrowsMeta);
  expect(recordMove(arrows, empty, start, next)).toBe(empty);
  const over = arrows.update(next, { x: 1, goal: 3, hits: 4, fuel: 0 });
  const once = recordMove(arrows, empty, next, over);
  expect(once).toEqual({ best: 40, games: 1, hits: 4, streak: 3 });
  expect(recordMove(arrows, once, next, over)).toEqual({
    best: 40,
    games: 2,
    hits: 8,
    streak: 3,
  });
});
