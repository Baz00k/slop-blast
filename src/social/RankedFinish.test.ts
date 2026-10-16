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
  it("shows nothing without a completed event, for a different user, or after logout", () => {
    expect(render(null)).toBe("");
    expect(render(finish, account("b"))).toBe("");
    expect(render(finish, account(null))).toBe("");
    expect(render(finish, account("a", false))).toBe("");
  });
});
