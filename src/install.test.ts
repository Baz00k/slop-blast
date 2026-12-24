import { afterEach, describe, expect, it, vi } from "vitest";
import { hasOwnStorage, installPlatform, isStandalone } from "./install";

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

describe("install instructions platform", () => {
  const iphone =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  const mac =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  it.each([
    [`${iphone} Version/18.5 Mobile/15E148 Safari/604.1`, 0, "ios-safari"],
    [`${mac} Version/18.5 Safari/605.1.15`, 5, "ios-safari"],
    [
      `${iphone} CriOS/141.0.7390.41 Mobile/15E148 Safari/604.1`,
      5,
      "ios-browser",
    ],
    [`${iphone} FxiOS/143.0 Mobile/15E148 Safari/605.1.15`, 5, "ios-browser"],
    [
      `${iphone} Version/18.5 EdgiOS/141.0 Mobile/15E148 Safari/605.1.15`,
      5,
      "ios-browser",
    ],
    [`${iphone} Mobile/15E148 Instagram 400.0`, 5, "ios-browser"],
    [
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36",
      5,
      "android",
    ],
    [`${mac} Version/18.5 Safari/605.1.15`, 0, "desktop"],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
      0,
      "desktop",
    ],
  ])(
    "reads %s with %i touch points as %s",
    (userAgent, touchPoints, platform) => {
      expect(installPlatform(userAgent, touchPoints)).toBe(platform);
    },
  );
});

it.each([
  ["iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit/605", true],
  [
    "Safari on a Mac",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605 Version/18.0 Safari/605",
    true,
  ],
  [
    "Chrome on a Mac",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537 Chrome/150.0 Safari/537",
    false,
  ],
  ["Android", "Mozilla/5.0 (Linux; Android 16) Chrome/150.0 Mobile", false],
])("knows whether an app installed on %s has its own storage", (_, ua, own) => {
  expect(hasOwnStorage(ua, 0)).toBe(own);
});
