import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAG_GAIN, dragPosition, visitHeadline } from "./interaction";

describe("responsive drag mapping", () => {
  it("keeps mouse tracking one-to-one and gives touch a modest gain", () => {
    expect(dragPosition(100, 150, false)).toBe(150);
    expect(dragPosition(100, 150, true)).toBe(100 + 50 * DRAG_GAIN);
    expect(dragPosition(100, 50, true)).toBe(100 - 50 * DRAG_GAIN);
    expect(dragPosition(100, 100, true)).toBe(100);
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
