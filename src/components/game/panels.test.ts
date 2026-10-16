import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isHapticsSupported } from "../../audio";
import type { Piece } from "../../game/engine";
import HelpPanel from "./HelpPanel";
import PieceView from "./PieceView";
import RecordsScreen from "./RecordsScreen";
import SettingsPanel from "./SettingsPanel";

vi.mock("../../audio", () => ({
  isHapticsSupported: vi.fn(() => false),
  playSound: vi.fn(),
  unlockAudio: vi.fn(),
}));

afterEach(() => vi.clearAllMocks());

describe("game panels", () => {
  it("keeps the scoring explanation once alongside keyboard instructions", () => {
    const markup = renderToStaticMarkup(
      createElement(HelpPanel, { onPlay: vi.fn() }),
    );
    expect(markup.match(/1 per block placed/g)).toHaveLength(1);
    expect(markup).not.toContain("Each placed square earns one point");
    expect(markup).toContain("Escape deselects");
    expect(markup).toContain("Got it. Let&#x27;s play");
    expect(markup).toContain('data-variant="default"');
  });

  it("renders all record totals with the matching account scope", () => {
    const markup = renderToStaticMarkup(
      createElement(RecordsScreen, {
        records: { best: 1234, combo: 6, lines: 123, games: 42 },
        accountRecords: true,
        unavailableReason: null,
      }),
    );
    for (const value of ["1,234", "×6", "123", "42"]) {
      expect(markup).toContain(value);
    }
    expect(markup).toContain("Your account records.");
    expect(markup).toContain("completed, verified Classic and Daily games");
    expect(markup).not.toContain("Loading records");
  });

  it.each([
    ["offline", "Account records are unavailable offline."],
    ["sync", "Account records are unavailable. Check Account to continue."],
    [null, "Loading records…"],
  ] as const)("explains unavailable records for %s", (reason, message) => {
    const markup = renderToStaticMarkup(
      createElement(RecordsScreen, {
        records: null,
        accountRecords: true,
        unavailableReason: reason,
      }),
    );
    expect(markup).toContain(message);
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain("BEST SCORE");
  });

  it("keeps device records distinct from verified account records", () => {
    const markup = renderToStaticMarkup(
      createElement(RecordsScreen, {
        records: { best: 0, combo: 0, lines: 0, games: 0 },
        accountRecords: false,
        unavailableReason: "offline",
      }),
    );
    expect(markup).toContain("Your records on this device.");
    expect(markup).toContain("Classic, Daily and friend challenges");
    expect(markup).not.toContain("unavailable");
  });

  const renderSettings = (installable: boolean) =>
    renderToStaticMarkup(
      createElement(SettingsPanel, {
        settings: { theme: "bloom", sound: false, haptics: true },
        onSettingsChange: vi.fn(),
        appearance: { skin: "jelly", autoSkins: true },
        onAppearanceChange: vi.fn(),
        rulesVersion: 3,
        onHelp: vi.fn(),
        onInstall: installable ? vi.fn() : undefined,
      }),
    );

  it("uses typed switches and selected appearance options without unsupported haptics", () => {
    vi.mocked(isHapticsSupported).mockReturnValue(false);
    const markup = renderSettings(true);
    expect(markup.match(/role="switch"/g)).toHaveLength(3);
    expect(markup.match(/aria-pressed="true"/g)).toHaveLength(2);
    const haptics = markup.match(/<button[^>]*aria-label="Haptics"[^>]*>/)?.[0];
    expect(haptics).toContain('aria-checked="false"');
    expect(haptics).toMatch(/\sdisabled=""/);
    expect(haptics).toContain("aria-describedby=");
    expect(markup).toContain("Unavailable in this browser");
    expect(markup).toContain("Install the app");
  });

  it("enables supported haptics and hides installation when already installed", () => {
    vi.mocked(isHapticsSupported).mockReturnValue(true);
    const markup = renderSettings(false);
    const haptics = markup.match(/<button[^>]*aria-label="Haptics"[^>]*>/)?.[0];
    expect(haptics).toContain('aria-checked="true"');
    expect(haptics).not.toMatch(/\sdisabled=""/);
    expect(markup).toContain("Vibration on this device");
    expect(markup).not.toContain("Install the app");
  });

  it("preserves piece geometry, empty spaces, and specialized color selectors", () => {
    const piece: Piece = {
      id: "test-piece",
      color: 2,
      shape: [
        [1, 0],
        [1, 1],
      ],
    };
    const markup = renderToStaticMarkup(
      createElement(PieceView, { piece, cell: 30 }),
    );
    expect(markup).toContain("grid-template-columns:repeat(2, 30px)");
    expect(markup).toContain("grid-auto-rows:30px");
    expect(markup.match(/block color-2/g)).toHaveLength(3);
    expect(markup.match(/piece-space/g)).toHaveLength(1);
    expect(markup).toContain('aria-hidden="true"');
  });
});
