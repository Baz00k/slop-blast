import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { newGame } from "../game/engine";
import type { AccountController } from "./useAccount";
import SocialPanel, { type AccountSync } from "./SocialPanel";
import { FriendsScreen, LeaderboardsScreen } from "./SocialScreens";

function account(signedIn = true): AccountController {
  return {
    session: {
      enabled: true,
      csrfToken: "csrf",
      user: signedIn ? { id: "player-1", username: "player_one" } : null,
    },
    ready: true,
    refreshing: false,
    online: true,
    busy: "",
    error: "",
    notice: "",
    call: async <T>(): Promise<T> => {
      throw new Error("Unexpected API call during server render");
    },
    run: vi.fn<AccountController["run"]>(),
    refresh: vi.fn<AccountController["refresh"]>(),
    authenticate: vi.fn<AccountController["authenticate"]>(),
    addPasskey: vi.fn<AccountController["addPasskey"]>(),
    logout: vi.fn<AccountController["logout"]>(),
    setNotice: vi.fn(),
    setError: vi.fn(),
  };
}
const sync = (overrides: Partial<AccountSync> = {}): AccountSync => ({
  syncState: "saved",
  conflict: null,
  keepLocal: vi.fn(),
  useRemote: vi.fn(),
  retrySync: vi.fn(),
  error: "",
  notice: "",
  ...overrides,
});
const render = (element: ReactElement) => renderToStaticMarkup(element);
const actions = (markup: string) =>
  [...markup.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map(
    (match) => ({
      attributes: match[1],
      text: match[2].replace(/<[^>]*>/g, ""),
    }),
  );

describe("account dialog content", () => {
  it("contains passkeys and sign out without nested social/cloud navigation", () => {
    const markup = render(createElement(SocialPanel, { account: account() }));
    expect(markup).toContain("player_one");
    expect(markup).toContain("Your passkeys");
    expect(markup).toContain("Sign out everywhere");
    expect(markup).not.toContain("social-tabs");
    expect(markup).not.toMatch(/revision|Start ranked|Submit verified|Cloud/);
    expect(markup).not.toMatch(/Your corner|A little|without an email/);
    expect(markup.match(/Losing every passkey/g)).toHaveLength(1);
  });

  it("explicitly styles refresh, sign-out-everywhere and all other actions", () => {
    const buttons = actions(
      render(createElement(SocialPanel, { account: account() })),
    );
    expect(buttons.length).toBeGreaterThan(4);
    for (const button of buttons) {
      expect(button.attributes).toMatch(
        /data-variant="(?:action|default|secondary)"/,
      );
      expect(button.attributes).toMatch(/class="[^\"]+"/);
    }
    for (const text of ["Refresh", "Sign out everywhere"])
      expect(
        buttons.find((button) => button.text.trim() === text)?.attributes,
      ).toContain('data-variant="action"');
  });

  it("offers passkey authentication with one concise access-loss warning", () => {
    const markup = render(
      createElement(SocialPanel, { account: account(false) }),
    );
    expect(markup).toContain("Sign in with a passkey");
    expect(markup).toContain("Create account with a passkey");
    expect(markup).toContain('name="username"');
    expect(markup.match(/Losing every passkey/g)).toHaveLength(1);
  });

  it("shows a compact save status and no conflict controls during normal saving", () => {
    const markup = render(
      createElement(SocialPanel, {
        account: account(),
        social: sync({ syncState: "saving" }),
      }),
    );
    expect(markup).toContain("Saving…");
    expect(markup).not.toMatch(/Keep this game|Use other game|revision|Cloud/);
  });

  it("keeps account progress notices in Account instead of on the board", () => {
    const markup = render(
      createElement(SocialPanel, {
        account: account(),
        social: sync({
          syncState: "off",
          notice: "Start a new game to save progress to this account.",
        }),
      }),
    );
    expect(markup).toContain(
      "Start a new game to save progress to this account.",
    );
    expect(markup).not.toContain("Keep this game");
  });

  it("shows the two actual games only for a genuine conflict", () => {
    const local = {
      version: 1 as const,
      mode: "classic" as const,
      game: { ...newGame(1), score: 123 },
    };
    const remote = {
      version: 1 as const,
      mode: "daily" as const,
      game: { ...newGame(2), score: 456 },
    };
    const markup = render(
      createElement(SocialPanel, {
        account: account(),
        social: sync({
          syncState: "conflict",
          conflict: { local, remote },
          error:
            "Two copies of this game changed. Choose which one to continue.",
        }),
      }),
    );
    expect(markup).toContain("Current game: 123 points");
    expect(markup).toContain("Other device: 456 points");
    expect(markup).toContain("Keep this game");
    expect(markup).toContain("Use other game");
    expect(markup.match(/Choose which one to continue/g)).toHaveLength(1);
    expect(markup).not.toContain("Choose a game to continue.");
    expect(markup).not.toMatch(/revision|Cloud/);
  });
});

describe("dedicated social screens", () => {
  it("renders Friends with a real username request form, without Account tabs", () => {
    const markup = render(
      createElement(FriendsScreen, { account: account(), onAccount: vi.fn() }),
    );
    expect(markup).toContain("<h2>Friends</h2>");
    expect(markup).toContain("Exact username");
    expect(markup).toContain("Send friend request");
    expect(markup).not.toMatch(/role="dialog"|Your passkeys|social-tabs/);
  });

  it("offers Account from the signed-out Friends screen", () => {
    const markup = render(
      createElement(FriendsScreen, {
        account: account(false),
        onAccount: vi.fn(),
      }),
    );
    expect(markup).toContain("Open Account");
    expect(markup).not.toContain("Send friend request");
  });

  it.each(["classic", "daily"] as const)(
    "opens the %s leaderboard directly",
    (initialMode) => {
      const markup = render(
        createElement(LeaderboardsScreen, {
          account: account(),
          onAccount: vi.fn(),
          initialMode,
        }),
      );
      const tabs = actions(markup).filter((button) =>
        button.attributes.includes('role="tab"'),
      );
      expect(tabs).toHaveLength(2);
      expect(
        tabs.find((button) =>
          button.attributes.includes(`id="leaderboard-tab-${initialMode}"`),
        )?.attributes,
      ).toContain('aria-selected="true"');
      expect(markup).toContain("Everyone");
      expect(markup).toContain("Friends");
      expect(markup).not.toMatch(
        /<select|Start ranked|Submit verified|Play a ranked|role="dialog"/,
      );
      if (initialMode === "daily") expect(markup).toContain("Resets in ");
      expect(markup).not.toMatch(/Seed|midnight UTC/);
      expect(
        actions(markup).find((button) => button.text.trim() === "Refresh")
          ?.attributes,
      ).toContain('data-variant="action"');
    },
  );
});
