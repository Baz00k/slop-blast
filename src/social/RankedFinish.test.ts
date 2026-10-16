import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import RankedFinish from "./RankedFinish";
import type { RankedFinish as Finish } from "./rank-feedback";
import type { AccountController } from "./useAccount";

const finish: Finish = {
  runId: "run-a",
  owner: "a",
  mode: "classic",
  seed: 42,
  score: 1234,
};
const account = (owner: string | null = "a", ready = true, online = true) =>
  ({
    session: {
      enabled: true,
      csrfToken: "csrf",
      user: owner ? { id: owner, username: owner } : null,
    },
    ready,
    online,
    call: vi.fn(async () => {
      throw new Error("No requests during SSR");
    }),
  }) as unknown as AccountController;

function render(nextFinish: Finish | null = finish, nextAccount = account()) {
  return renderToStaticMarkup(
    createElement(RankedFinish, {
      finish: nextFinish,
      account: nextAccount,
      onView: vi.fn(),
    }),
  );
}

describe("ranked finish status", () => {
  it("announces acknowledged score immediately, without a loading or invented rank", () => {
    const current = account();
    const markup = render(finish, current);
    expect(markup).toContain('class="ranked-finish"');
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-live="polite"');
    expect(markup).toContain("Classic score saved: 1,234.");
    expect(markup).toContain("View leaderboard");
    expect(markup).toContain('aria-label="Dismiss score notification"');
    expect(markup.match(/data-variant="action"/g)).toHaveLength(2);
    expect(markup).not.toMatch(
      /#1|among friends|overall|Loading|dialog|error/i,
    );
    expect(current.call).not.toHaveBeenCalled();
  });

  it("shows nothing without a completed event, for a different user, or after logout", () => {
    expect(render(null)).toBe("");
    expect(render(finish, account("b"))).toBe("");
    expect(render(finish, account(null))).toBe("");
    expect(render(finish, account("a", false))).toBe("");
  });

  it("retains the saved acknowledgement when offline without claiming a rank", () => {
    const current = account("a", true, false);
    expect(render(finish, current)).toContain("Classic score saved: 1,234.");
    expect(current.call).not.toHaveBeenCalled();
  });

  it("keeps historical Daily copy neutral until a matching board is returned", () => {
    const markup = render({ ...finish, mode: "daily", seed: 20261015 });
    expect(markup).toContain("Daily score saved: 1,234.");
    expect(markup).not.toMatch(/today|#\d|among friends|overall/i);
  });
});
