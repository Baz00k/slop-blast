import { afterEach, describe, expect, it, vi } from "vitest";
import { dragLift, dragPosition, visitHeadline } from "./interaction";

describe("responsive drag mapping", () => {
  it("keeps mouse tracking one-to-one and gives touch a modest gain", () => {
    expect(dragPosition(100, 150, false)).toBe(150);
    expect(dragPosition(100, 150, true)).toBe(162.5);
    expect(dragPosition(100, 60, true)).toBe(50);
    expect(dragPosition(100, 100, true)).toBe(100);
  });
});
describe("drag lift", () => {
  it("uses a small fixed lift for the mouse", () => {
    expect(dragLift(false, 5, 45, 3)).toBe(18);
  });
  it("keeps short touch pieces at the minimum lift", () => {
    expect(dragLift(true, 1, 45, 3)).toBe(82);
  });
  it("keeps the bottom edge of tall pieces clear of the finger", () => {
    for (const rows of [3, 4, 5]) {
      const height = rows * 45 - 3;
      const lift = dragLift(true, rows, 45, 3);
      expect(lift - height / 2).toBeGreaterThanOrEqual(40);
    }
  });
});
describe("visit headlines", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("rotates without consuming game randomness", () => {
    let value: string | null = null;
    vi.stubGlobal("sessionStorage", {
      getItem: () => value,
      setItem: (_: string, next: string) => {
        value = next;
      },
    });
    expect(visitHeadline()).toBe("Make a little room.");
    expect(visitHeadline()).toBe("Find your next move.");
  });
  it("has a fallback when browser storage is unavailable", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("Blocked");
      },
    });
    expect(visitHeadline()).toBe("Make a little room.");
  });
});
