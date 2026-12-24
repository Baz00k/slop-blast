import { createHash } from "node:crypto";
import type { Page } from "@playwright/test";
import { newGame, placePiece, type GameState } from "../src/games/blast/engine";
import { startupThemeScript } from "../src/startup";
import { classicKey, navigation, nextMove } from "./support/game";
import { expect, test } from "./support/test";

const challengeKey = (seed: number) => `slop:alpha3:game:challenge:${seed}`;

async function expectSave(page: Page, key: string, state: GameState) {
  await expect(page.getByRole("grid")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
        key,
      ),
    )
    .toEqual(state);
  await expect(page.locator(".current-score strong")).toHaveAccessibleName(
    `Score ${state.score}`,
  );
}

async function playMove(page: Page, state: GameState, key: string) {
  const { index, row, col } = nextMove(state);
  const piece = page.getByRole("button", {
    name: new RegExp(`^Piece ${index + 1},`),
  });
  await piece.click();
  await expect(piece).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("gridcell", {
      name: `Row ${row + 1}, column ${col + 1}, empty`,
      exact: true,
    })
    .click();
  const expected = placePiece(state, index, row, col)!.state;
  await expectSave(page, key, expected);
  return expected;
}

function watchClientErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (
      ["warning", "error"].includes(message.type()) &&
      /hydrat|server rendered|server-rendered|did not match/i.test(
        message.text(),
      )
    )
      errors.push(message.text());
  });
  return errors;
}

function expectBootstrapPolicy(html: string, policy: string) {
  const directive = policy
    .split("; ")
    .find((part) => part.startsWith("script-src "));
  expect(directive).toBeTruthy();
  expect(directive).not.toContain("'unsafe-inline'");
  const inlineScripts = [
    ...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi),
  ].filter(([, attrs, body]) => !/\bsrc\s*=/i.test(attrs) && body.trim());
  const theme = inlineScripts.find(([, attrs]) =>
    /\bid="slop-theme"/.test(attrs),
  );
  expect(theme?.[2]).toBe(startupThemeScript);
  const hashes = [
    ...new Set(
      inlineScripts.map(
        ([, , body]) =>
          `'sha256-${createHash("sha256").update(body).digest("base64")}'`,
      ),
    ),
  ];
  expect(directive?.split(" ").slice(2).sort()).toEqual(hashes.sort());
}

test.describe("prepaint shell with the browser game delayed", () => {
  // Routing must really intercept the lazy chunk, not a warmed SW precache hit.
  test.use({ serviceWorkers: "block" });

  // The validation matrix and every palette live in src/startup.test.ts.
  test("the saved theme is painted before hydration and stays while the game chunk is frozen", async ({
    page,
  }) => {
    const errors = watchClientErrors(page);
    await page.addInitScript(() =>
      localStorage.setItem(
        "slop:alpha3:settings",
        JSON.stringify({ theme: "bloom", sound: false, haptics: true }),
      ),
    );
    const delayed = await delayGame(page);
    try {
      await page.goto("/", { waitUntil: "commit" });
      await expectBloomPrepaint(page);
      delayed.releaseBootstrap();
      await expect.poll(delayed.gameRequested).toBe(true);
      await expectBloomPrepaint(page);
    } finally {
      delayed.releaseBootstrap();
      delayed.releaseGame();
    }
    await expect(page.getByRole("grid")).toBeVisible();
    await expect(page.locator("[data-game-shell]")).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "bloom");
    expect(errors).toEqual([]);
  });
});

async function delayGame(page: Page) {
  let releaseBootstrap!: () => void;
  let releaseGame!: () => void;
  let gameRequested = false;
  const bootstrap = new Promise<void>((resolve) => {
    releaseBootstrap = resolve;
  });
  const game = new Promise<void>((resolve) => {
    releaseGame = resolve;
  });
  await page.route(/\/assets\/[^/]+\.js(?:\?.*)?$/, async (route) => {
    if (/\/shell-[^/]+\.js(?:\?.*)?$/.test(route.request().url())) {
      gameRequested = true;
      await game;
    } else {
      await bootstrap;
    }
    await route.continue();
  });
  return { releaseBootstrap, releaseGame, gameRequested: () => gameRequested };
}

async function expectBloomPrepaint(page: Page) {
  const background = "rgb(246, 238, 231)";
  await expect(page.locator("html")).toHaveAttribute("data-theme", "bloom");
  await expect(page.locator("html")).toHaveCSS("background-color", background);
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    "content",
    "#f6eee7",
  );
  await expect(page.locator("body")).toHaveCSS("background-color", background);
  const shell = page.locator("[data-game-shell]");
  await expect(shell).toBeVisible();
  await expect(shell).toHaveAttribute("aria-busy", "true");
  await expect(page.getByRole("grid")).toHaveCount(0);
  // innerText includes visually clipped statuses; only a small decorative mark
  // may be visible, with accessible progress kept out of the painted content.
  expect(
    await shell.evaluate((element) => {
      const status = element.querySelector('[role="status"]')!;
      const style = getComputedStyle(status);
      return {
        clip: style.clipPath,
        width: status.getBoundingClientRect().width,
      };
    }),
  ).toEqual({ clip: "inset(50%)", width: 1 });
}

test("production health GET is JSON and explicitly non-cacheable", async ({
  request,
}) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toMatch(/^application\/json\b/i);
  expect(response.headers()["cache-control"]).toMatch(
    /(?:^|[,\s])no-store(?:$|[,\s])/i,
  );
  expect(await response.json()).toEqual({ status: "ok" });
});

test("unknown API and static URLs never fall through to the HTML app", async ({
  request,
}) => {
  // Accept HTML deliberately: browser navigation must not turn API/assets into the shell.
  for (const path of [
    "/api",
    "/api/foundation-missing",
    "/assets/foundation-missing.js",
    "/foundation-missing.css",
  ]) {
    const response = await request.get(path, {
      headers: { Accept: "text/html" },
    });
    expect(response.status(), path).toBe(404);
    expect(response.headers()["content-type"] ?? "", path).not.toMatch(
      /text\/html/i,
    );
    expect(await response.text(), path).not.toMatch(
      /<!doctype html|<html\b|app-shell/i,
    );
  }
});

test("API routes reject unsupported methods without rendering the HTML document", async ({
  request,
}) => {
  // Start renders the document when a route lacks this method's handler.
  for (const method of ["POST", "PUT", "DELETE"]) {
    const response = await request.fetch("/api/health", {
      method,
      headers: { Accept: "text/html" },
    });
    expect(response.status(), method).toBe(404);
    expect(response.headers()["content-type"] ?? "", method).not.toMatch(
      /text\/html/i,
    );
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(await response.text(), method).not.toMatch(
      /<!doctype html|<html\b/i,
    );
  }
});

test("the offline shell's meta CSP matches the served policy apart from header-only framing", async ({
  request,
}) => {
  const response = await request.get("/offline.html");
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html).toContain('data-game-shell=""');
  expect(html).not.toMatch(/class="[^"]*\bapp-shell\b|role="grid"/);
  expectBootstrapPolicy(html, response.headers()["content-security-policy"]);
  const meta = html.match(
    /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/,
  )?.[1];
  expect(meta).toMatch(/script-src 'self' 'sha256-/);
  expect(meta?.replaceAll("&quot;", '"')).toBe(
    response
      .headers()
      ["content-security-policy"].replace("; frame-ancestors 'none'", ""),
  );
});

test("the production server renders an HTML shell without importing browser-only game globals and returns true 404s", async ({
  request,
}) => {
  const response = await request.get("/");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toMatch(/text\/html/i);
  const html = await response.text();
  expect(html).toMatch(/<!doctype html/i);
  expect(html).toMatch(/<script\b/);
  expect(html).toContain('data-game-shell=""');
  expect(html).not.toMatch(/class="[^"]*\bapp-shell\b|role="grid"/);
  expect(response.headers()["cache-control"]).toBe("no-store");
  expectBootstrapPolicy(html, response.headers()["content-security-policy"]);
  const missing = await request.get("/foundation-missing-page");
  expect(missing.status()).toBe(404);
  expect(await missing.text()).not.toContain('class="app-shell"');
});

test("client hydration preserves existing classic and seeded saves, URL seed, and subsequent progress", async ({
  page,
}) => {
  const errors = watchClientErrors(page);
  const seed = 711;
  const classic = newGame(12345);
  const initial = newGame(seed);
  const move = nextMove(initial);
  const seeded = placePiece(initial, move.index, move.row, move.col)!.state;
  await page.addInitScript(
    ({ classic, seeded, classicKey, key }) => {
      // Seed only once: reloads must read the application's writes, not reset the fixture.
      if (!localStorage.getItem(classicKey))
        localStorage.setItem(classicKey, JSON.stringify(classic));
      if (!localStorage.getItem(key))
        localStorage.setItem(key, JSON.stringify(seeded));
    },
    { classic, seeded, classicKey, key: challengeKey(seed) },
  );
  await page.goto(`/challenge/${seed}`);
  await expect(page).toHaveURL(new RegExp(`/challenge/${seed}$`));
  await expectSave(page, challengeKey(seed), seeded);
  const played = await playMove(page, seeded, challengeKey(seed));
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/challenge/${seed}$`));
  await expectSave(page, challengeKey(seed), played);
  await navigation(page)
    .getByRole("link", { name: "Classic", exact: true })
    .click();
  await expectSave(page, classicKey, classic);
  const classicPlayed = await playMove(page, classic, classicKey);
  await page.reload();
  await expectSave(page, classicKey, classicPlayed);
  await page.goto(`/challenge/${seed}`);
  await expectSave(page, challengeKey(seed), played);
  expect(errors, "No browser-global crashes or hydration diagnostics").toEqual(
    [],
  );
});

test("challenge links keep the rules their game was dealt with", async ({
  page,
}) => {
  const errors = watchClientErrors(page);
  const legacy = newGame(711, 3);
  await page.goto("/challenge/711?rules=3");
  await expectSave(page, challengeKey(711), legacy);
  const played = await playMove(page, legacy, challengeKey(711));
  await page.reload();
  await expect(page).toHaveURL(/\/challenge\/711\?rules=3$/);
  await expectSave(page, challengeKey(711), played);
  // A current-rules link to the same seed is a different puzzle.
  await page.goto("/challenge/711");
  await expectSave(page, challengeKey(711), newGame(711));
  expect(errors).toEqual([]);
});

test("guest play and local saves work without the secure-context randomUUID API", async ({
  page,
}) => {
  const errors = watchClientErrors(page);
  await page.addInitScript(() => {
    Object.defineProperty(crypto, "randomUUID", {
      configurable: true,
      value: undefined,
    });
  });
  await page.goto("/challenge/711");
  expect(await page.evaluate(() => typeof crypto.randomUUID)).toBe("undefined");
  const initial = newGame(711);
  await expectSave(page, challengeKey(711), initial);
  const played = await playMove(page, initial, challengeKey(711));
  await page.reload();
  await expectSave(page, challengeKey(711), played);
  await page
    .getByRole("link", {
      name: "Account",
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("region", { name: "Account", exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

// Signed-in offline play is in automatic.spec.ts. This covers a guest opening a
// previously unvisited seed URL, plus API isolation for a warmed worker.
test("the warmed production worker opens offline seed links without caching API responses or falling back to the shell", async ({
  page,
  context,
}) => {
  const errors = watchClientErrors(page);
  await page.goto("/");
  await expect(page.getByRole("grid")).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
    .toBe(true);
  // Warm health while online so accidental runtime caching is caught as well.
  expect(
    await page.evaluate(async () => (await fetch("/api/health")).json()),
  ).toEqual({ status: "ok" });
  const seed = 92517;
  const initial = newGame(seed);
  await context.setOffline(true);
  try {
    await page.goto(`/challenge/${seed}`, { waitUntil: "domcontentloaded" });
    await expectSave(page, challengeKey(seed), initial);
    const played = await playMove(page, initial, challengeKey(seed));
    await page.reload({ waitUntil: "domcontentloaded" });
    await expectSave(page, challengeKey(seed), played);
    for (const path of ["/api/health", "/api/foundation-missing"]) {
      const result = await page.evaluate(async (path) => {
        try {
          const response = await fetch(path);
          return {
            failed: false,
            ok: response.ok,
            type: response.headers.get("content-type") ?? "",
            body: await response.text(),
          };
        } catch {
          return { failed: true, ok: false, type: "", body: "" };
        }
      }, path);
      expect(
        result.ok,
        `${path} must fail offline, even after warming health`,
      ).toBe(false);
      expect(result.type).not.toMatch(/text\/html/i);
      expect(result.body).not.toMatch(/<!doctype html|<html\b|app-shell/i);
      // Navigation requests use a separate Workbox path from fetch requests.
      // Use a separate page: Chromium commits its network-error document after
      // rejecting goto(), which can otherwise interrupt the game's next visit.
      const apiPage = await context.newPage();
      const navigation = await apiPage
        .goto(path, { waitUntil: "domcontentloaded" })
        .catch((error: Error) => {
          expect(error.message).toMatch(/net::ERR_|NS_ERROR|NetworkError/i);
          return null;
        });
      if (navigation) {
        expect(navigation.ok(), path).toBe(false);
        expect(navigation.headers()["content-type"] ?? "").not.toMatch(
          /text\/html/i,
        );
        expect(await navigation.text()).not.toMatch(
          /<!doctype html|<html\b|app-shell/i,
        );
      }
      await apiPage.close();
      await page.goto(`/challenge/${seed}`, {
        waitUntil: "domcontentloaded",
      });
      await expectSave(page, challengeKey(seed), played);
    }
    await playMove(page, played, challengeKey(seed));
    // A game's own address opens offline too, without ever having been visited.
    await page.goto("/play/blast", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("grid")).toBeVisible();
    await expect(page).toHaveURL(/\/play\/blast$/);
    expect(errors).toEqual([]);
  } finally {
    await context.setOffline(false);
  }
});

test("portaled dialogs inherit the selected theme", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("grid")).toBeVisible();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: /^Bloom/ }).click();
  await page.getByRole("button", { name: "How to play", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "How to play" });
  await expect(dialog).toHaveCSS("background-color", "rgb(255, 249, 242)");
  await expect(dialog).toHaveCSS("color", "rgb(73, 60, 59)");
  expect(
    await dialog.evaluate((element) => !element.closest(".app-shell")),
    "Dialog must exercise the portal, not app-subtree inheritance",
  ).toBe(true);
});
