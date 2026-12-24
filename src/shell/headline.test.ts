import { afterEach, describe, expect, it, vi } from "vitest";
import { visitHeadline } from "./headline";

const headlines = ["Make a little room.", "Find your next move."];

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
    expect(visitHeadline(headlines)).toBe("Make a little room.");
    expect(visitHeadline(headlines)).toBe("Find your next move.");
  });
  it("has a fallback when browser storage is unavailable", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("Blocked");
      },
    });
    expect(visitHeadline(headlines)).toBe("Make a little room.");
  });
});
