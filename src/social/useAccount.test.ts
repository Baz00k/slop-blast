import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAccount } from "./useAccount";

afterEach(() => vi.unstubAllGlobals());

function AccountStatus() {
  const account = useAccount();
  return createElement("p", null, account.online ? "online" : "offline");
}

describe("account hook server rendering", () => {
  it.each([undefined, {}, { onLine: true }, { onLine: false }])(
    "supports a server navigator without touching the network: %s",
    (navigator) => {
      vi.stubGlobal("navigator", navigator);
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      expect(renderToStaticMarkup(createElement(AccountStatus))).toBe(
        `<p>${navigator?.onLine === false ? "offline" : "online"}</p>`,
      );
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});
