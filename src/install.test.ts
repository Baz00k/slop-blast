import { afterEach, describe, expect, it, vi } from "vitest";
import { isStandalone } from "./install";

describe("installed app display mode", () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each(["standalone", "fullscreen", "minimal-ui"])(
    "recognizes %s mode",
    (mode) => {
      vi.stubGlobal("window", {
        matchMedia: (query: string) => ({
          matches: query === `(display-mode: ${mode})`,
        }),
      });
      vi.stubGlobal("navigator", {});
      expect(isStandalone()).toBe(true);
    },
  );
  it("recognizes iOS standalone flag without UA detection", () => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    vi.stubGlobal("navigator", { standalone: true });
    expect(isStandalone()).toBe(true);
  });
  it("keeps installation available in regular browser windows", () => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    vi.stubGlobal("navigator", {});
    expect(isStandalone()).toBe(false);
  });
});
