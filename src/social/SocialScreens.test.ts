import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { newGame } from "../games/blast/engine";
import { defaultGame } from "../games/registry";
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
    epoch: 0,
    online: true,
    busy: "",
    error: "",
    notice: "",
    feedbackScope: "account",
    call: async <T>(): Promise<T> => {
      throw new Error("Unexpected API call during server render");
    },
    run: vi.fn<AccountController["run"]>(),
    refresh: vi.fn<AccountController["refresh"]>(),
    authenticate: vi.fn<AccountController["authenticate"]>(),
    addPasskey: vi.fn<AccountController["addPasskey"]>(),
    removePasskey: vi.fn<AccountController["removePasskey"]>(),
    logout: vi.fn<AccountController["logout"]>(),
    setNotice: vi.fn(),
    setError: vi.fn(),
  };
}
const sync = (overrides: Partial<AccountSync> = {}): AccountSync => ({
  syncState: "saved",
  conflict: null,
  keepLocal: vi.fn(),
  adoptRemote: vi.fn(),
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
    expect(markup).not.toMatch(
      /Verify my passkey again|recent verification|Passkey verified/,
    );
    expect(markup).not.toMatch(/Your corner|A little|without an email/);
    expect(markup.match(/Losing every passkey/g)).toHaveLength(1);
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
    expect(markup).toContain("Saving your game…");
    expect(markup).not.toMatch(/Keep this game|Use other game|revision|Cloud/);
  });

  it("explains that Saved refers to the current game saved to the account", () => {
    const markup = render(
      createElement(SocialPanel, { account: account(), social: sync() }),
    );
    expect(markup).toContain("Your current game is saved to your account.");
    expect(markup).not.toMatch(/>Saved</);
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
      mode: "classic" as const,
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

describe("scoped account feedback and offline views", () => {
  it.each(["account", "friends", "leaderboard"] as const)(
    "offers an enabled connection retry on %s after a retained session refresh fails",
    (section) => {
      const markup = render(
        createElement(SocialPanel, {
          account: { ...account(), ready: false, refreshing: false },
          section,
        }),
      );
      expect(markup).toContain(
        "Your account connection couldn&#x27;t be refreshed.",
      );
      const retry = actions(markup).find(
        (action) => action.text.trim() === "Retry account connection",
      );
      expect(retry).toBeDefined();
      expect(retry!.attributes).not.toMatch(/\sdisabled=/);
      expect(markup).not.toMatch(
        /Loading passkeys|Loading friends|Loading leaderboard/,
      );
      expect(markup).not.toMatch(
        /No friends or requests yet|No passkeys loaded/,
      );
    },
  );
  it.each(["account", "friends", "leaderboard"] as const)(
    "keeps account feedback scoped away from %s unless it is Account",
    (section) => {
      const markup = render(
        createElement(SocialPanel, {
          account: {
            ...account(),
            busy: "Account action pending",
            error: "Account action failed",
            notice: "Signed in as player_one.",
          },
          section,
        }),
      );
      for (const text of [
        "Account action pending",
        "Account action failed",
        "Signed in as player_one.",
      ])
        expect(markup.includes(text)).toBe(section === "account");
    },
  );

  it.each([
    "Passkey verified. You can retry the protected action.",
    "Signed in as player_one.",
  ])(
    "never leaks a stale successful authentication notice to Leaderboards: %s",
    (notice) => {
      const markup = render(
        createElement(LeaderboardsScreen, {
          account: { ...account(), notice },
          onChange: vi.fn(),
          mode: "classic",
        }),
      );
      expect(markup).not.toContain(notice);
    },
  );

  it.each(["account", "friends", "leaderboard"] as const)(
    "shows Friends mutation feedback only on Friends, not %s",
    (section) => {
      const markup = render(
        createElement(SocialPanel, {
          account: {
            ...account(),
            feedbackScope: "friends",
            error: "Friend request failed",
            busy: "Sending request…",
          },
          section,
        }),
      );
      expect(markup.includes("Friend request failed")).toBe(
        section === "friends",
      );
      expect(markup.includes("Sending request…")).toBe(section === "friends");
    },
  );

  it.each(["account", "friends", "leaderboard"] as const)(
    "renders just one offline notice on %s with no disabled retry or stale account feedback",
    (section) => {
      const markup = render(
        createElement(SocialPanel, {
          account: {
            ...account(),
            online: false,
            error: "You're offline. Reconnect.",
            notice: "Signed in as player_one.",
          },
          social: sync({
            syncState: "error",
            error: "You're offline. Reconnect.",
            notice: "Offline",
          }),
          section,
        }),
      );
      expect(markup.match(/Offline|offline/g)).toHaveLength(1);
      expect(markup).not.toMatch(
        /Checking account availability|Try again|Try saving again|Signed in as/,
      );
    },
  );

  it.each(["account", "friends", "leaderboard"] as const)(
    "does not claim to be checking account availability offline without a session on %s",
    (section) => {
      const markup = render(
        createElement(SocialPanel, {
          account: { ...account(), session: null, online: false, ready: false },
          section,
        }),
      );
      expect(markup.match(/Offline|offline/g)).toHaveLength(1);
      expect(markup).not.toMatch(
        /Checking account availability|Retry|Try again/,
      );
    },
  );

  it("keeps online availability failures actionable only in Account", () => {
    const unavailable = {
      ...account(),
      session: null,
      ready: false,
      error: "Server could not be reached",
    };
    const markup = render(createElement(SocialPanel, { account: unavailable }));
    expect(markup).toContain("Server could not be reached");
    expect(
      actions(markup).find((button) => button.text === "Retry")?.attributes,
    ).not.toMatch(/\sdisabled(?:=|\s|$)/);
    const leaderboard = render(
      createElement(SocialPanel, {
        account: unavailable,
        section: "leaderboard",
      }),
    );
    expect(leaderboard).not.toMatch(
      /Server could not be reached|Checking account availability|Retry/,
    );
  });
});

describe("dedicated social screens", () => {
  it("renders Friends with a real username request form, without Account tabs", () => {
    const markup = render(
      createElement(FriendsScreen, { account: account(), onAccount: vi.fn() }),
    );
    expect(markup).toMatch(/<h2[^>]*>Friends<\/h2>/);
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

  it("opens the leaderboard without tabs for a single ranked mode", () => {
    const markup = render(
      createElement(LeaderboardsScreen, {
        account: account(),
        onChange: vi.fn(),
        mode: "classic",
      }),
    );
    expect(markup).not.toContain('role="tab"');
    expect(markup).toContain("Everyone");
    expect(markup).toContain("Friends");
    expect(markup).not.toMatch(
      /<select|Start ranked|Submit verified|Play a ranked|role="dialog"/,
    );
  });
  it("offers a tab for each ranked mode of a game that has several", () => {
    const markup = render(
      createElement(LeaderboardsScreen, {
        account: account(),
        game: {
          ...defaultGame,
          modes: { ...defaultGame.modes, zen: "Zen" },
          rankedModes: ["classic", "zen"],
        },
        onChange: vi.fn(),
        mode: "zen",
      }),
    );
    const tabs = actions(markup).filter((button) =>
      button.attributes.includes('role="tab"'),
    );
    expect(tabs.map((tab) => tab.text)).toEqual(["Classic", "Zen"]);
    expect(tabs[1]!.attributes).toContain('aria-selected="true"');
  });
  it("shows the Friends scope from the address", () => {
    const markup = render(
      createElement(LeaderboardsScreen, {
        account: account(),
        onChange: vi.fn(),
        mode: "classic",
        scope: "friends",
      }),
    );
    expect(
      actions(markup).find((button) => button.text === "Friends")?.attributes,
    ).toContain('aria-pressed="true"');
    expect(
      actions(markup).find((button) => button.text === "Everyone")?.attributes,
    ).toContain('aria-pressed="false"');
  });
});
