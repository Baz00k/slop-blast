import { describe, expect, it } from "vitest";
import { dailyResetLabel } from "./DailyCountdown";

describe("daily reset countdown", () => {
  it.each([
    ["2026-10-16T00:00:00.000Z", "Resets in 24 hours"],
    ["2026-10-16T15:00:00.000Z", "Resets in 9 hours"],
    ["2026-10-16T23:00:00.000Z", "Resets in 1 hour"],
    ["2026-10-16T23:01:00.000Z", "Resets in 59 minutes"],
    ["2026-10-16T23:58:00.000Z", "Resets in 2 minutes"],
    ["2026-10-16T23:59:59.999Z", "Resets in 1 minute"],
    ["2026-12-31T23:59:59.999Z", "Resets in 1 minute"],
    ["2028-02-29T23:00:00.000Z", "Resets in 1 hour"],
  ])("formats %s relative to the next UTC day", (date, expected) => {
    expect(dailyResetLabel(Date.parse(date))).toBe(expected);
  });

  it("rolls over to the following day, never zero or negative minutes", () => {
    const midnight = Date.parse("2026-10-17T00:00:00Z");
    expect(dailyResetLabel(midnight - 1)).toBe("Resets in 1 minute");
    expect(dailyResetLabel(midnight)).toBe("Resets in 24 hours");
    expect(dailyResetLabel(midnight + 60_000)).toBe("Resets in 24 hours");
  });
});
