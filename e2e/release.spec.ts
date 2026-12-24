import { expect, test } from "@playwright/test";
import { newGame, placePiece } from "../src/games/blast/engine";

test("a rejected native install prompt falls back to installation instructions", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByRole("grid")).toBeVisible();
  await page.evaluate(() => {
    const event = new Event("beforeinstallprompt", { cancelable: true });
    Object.assign(event, {
      prompt: () => Promise.reject(new Error("Install unavailable")),
      userChoice: Promise.resolve({ outcome: "dismissed" }),
    });
    window.dispatchEvent(event);
  });
  const onPhone = test.info().project.name.startsWith("phone");
  if (onPhone)
    await page.getByRole("link", { name: "Settings", exact: true }).click();
  const install = page.getByRole("button", {
    name: "Install the app",
    exact: true,
  });
  if (onPhone)
    await expect(install).toHaveAccessibleDescription(
      "Full-screen and offline, one tap from your home screen.",
    );
  await install.first().click();
  const dialog = page.getByRole("dialog", {
    name: "Install Slop Blast",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  // The emulated Pixel and desktop Chrome get only their own steps up front.
  await expect(dialog.getByRole("listitem").first()).toContainText(
    onPhone ? "Tap the browser menu" : "Click the install icon",
  );
  expect(errors).toEqual([]);
});

for (const installedMode of ["browser", "display-mode", "safari"] as const) {
  test(`install controls respect ${installedMode} launch and appinstalled events`, async ({
    page,
  }) => {
    await page.addInitScript((mode) => {
      const original = window.matchMedia.bind(window);
      window.matchMedia = (query) => {
        const result = original(query);
        if (query === "(display-mode: standalone)")
          Object.defineProperty(result, "matches", {
            value: mode === "display-mode",
          });
        return result;
      };
      Object.defineProperty(navigator, "standalone", {
        configurable: true,
        value: mode === "safari",
      });
    }, installedMode);
    await page.goto("/");
    const onPhone = test.info().project.name.startsWith("phone");
    if (onPhone)
      await page.getByRole("link", { name: "Settings", exact: true }).click();
    const install = page.getByRole("button", {
      name: /^Install(?: (?:the )?app)?$/,
    });
    if (installedMode !== "browser") {
      await expect(install).toHaveCount(0);
    } else {
      await expect(install.first()).toBeVisible();
      await install.first().click();
      await expect(
        page.getByRole("dialog", { name: "Install Slop Blast", exact: true }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Close dialog", exact: true })
        .click();
      await page.evaluate(() =>
        window.dispatchEvent(new Event("appinstalled")),
      );
      await expect(install).toHaveCount(0);
    }
    if (onPhone)
      await page
        .getByRole("navigation", { name: "Mobile navigation" })
        .getByRole("link", { name: "Classic", exact: true })
        .click();
    await expect(page.getByRole("grid")).toBeVisible();
  });
}

test("all-clear cycles block skin and manual skins preserve the entire run", async ({
  page,
}) => {
  const initial = newGame(22);
  initial.board[0] = [0, 2, 2, 2, 2, 2, 2, 2];
  initial.tray[0] = { id: "clear", shape: [[1]], color: 1 };
  await page.addInitScript(
    (state) =>
      localStorage.setItem("slop:alpha3:game:classic", JSON.stringify(state)),
    initial,
  );
  await page.goto("/");
  const first = page.getByRole("button", { name: /^Piece 1,/ });
  await first.click();
  await page
    .getByRole("gridcell", { name: "Row 1, column 1, empty", exact: true })
    .click();
  const expected = placePiece(initial, 0, 0, 0)!.state;
  await expect(page.locator("html")).toHaveAttribute("data-skin", "jelly");
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  for (const [name, skin] of [
    ["Candy", "candy"],
    ["Pixels", "pixel"],
    ["Gems", "gem"],
  ]) {
    await page
      .getByRole("region", { name: "Settings", exact: true })
      .getByRole("button", { name, exact: true })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-skin", skin);
    expect(
      await page.evaluate(() =>
        JSON.parse(localStorage.getItem("slop:alpha3:game:classic")!),
      ),
    ).toEqual(expected);
  }
  await page
    .getByRole("switch", { name: /Fresh look on a clean sweep/ })
    .uncheck();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-skin", "gem");
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem("slop:alpha3:appearance")!),
    ),
  ).toEqual({ skin: "gem", autoSkins: false });
});

test("font failure never hides the game and modal text", async ({ page }) => {
  await page.route("**/*.woff2", (route) => route.abort());
  await page.goto("/");
  if (test.info().project.name.startsWith("phone")) {
    await expect(
      page.getByRole("heading", { name: "Slop Blast", exact: true }),
    ).toBeVisible();
    expect(
      (await page.locator(".current-score strong").boundingBox())!.height,
    ).toBeGreaterThan(15);
  } else await expect(page.locator(".desktop-title")).toBeVisible();
  await page.getByRole("button", { name: "How to play", exact: true }).click();
  const title = page.getByRole("heading", {
    name: "How to play",
    exact: true,
  });
  await expect(title).toBeVisible();
  expect((await title.boundingBox())!.height).toBeGreaterThan(15);
  await expect(
    page.getByRole("button", { name: "Got it. Let's play" }),
  ).toBeVisible();
});

test("Settings contains appearance and play preferences, not account or backup management", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await expect(settings).toBeVisible();
  await expect(
    settings.getByRole("switch", { name: "Fresh look on a clean sweep" }),
  ).toBeVisible();
  await expect(
    settings.getByRole("switch", { name: "Little sounds" }),
  ).toBeVisible();
  await expect(
    settings.getByRole("button", {
      name: /export|import|backup|account|passkey/i,
    }),
  ).toHaveCount(0);
  await expect(settings.locator('input[type="file"]')).toHaveCount(0);
  await expect(settings).not.toContainText(
    /local backups|account management|export saves|import save/i,
  );
  await page.goBack();
  await expect(page.getByRole("grid")).toBeVisible();
});

test("phone game and touch controls fit without document scrolling, including landscape", async ({
  page,
  context,
}) => {
  test.skip(!test.info().project.name.startsWith("phone"));
  await page.goto("/");
  for (const [width, height] of [
    [320, 480],
    [320, 568],
    [390, 844],
    [431, 725],
    [844, 390],
  ]) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.querySelector(".app-shell")?.getBoundingClientRect()
              .height,
        ),
      )
      .toBe(height);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect
      .poll(() =>
        page.evaluate(() => ({
          height: Math.max(
            document.documentElement.scrollHeight,
            document.body.scrollHeight,
          ),
          width: document.documentElement.scrollWidth,
          innerHeight,
          innerWidth,
          scrollY,
        })),
      )
      .toEqual({
        height,
        width,
        innerHeight: height,
        innerWidth: width,
        scrollY: 0,
      });
    const board = await page.getByRole("grid").boundingBox();
    const tray = await page.locator(".tray").boundingBox();
    const toolbar = await page.locator(".game-toolbar").boundingBox();
    const nav = await page
      .getByRole("navigation", { name: "Mobile navigation" })
      .boundingBox();
    expect(Math.abs(board!.width - board!.height)).toBeLessThan(1);
    if (height > width) {
      expect(tray!.y).toBeGreaterThanOrEqual(board!.y + board!.height - 1);
      expect(
        toolbar!.y + toolbar!.height,
        `Toolbar hidden at ${width}x${height}`,
      ).toBeLessThanOrEqual(nav!.y + 1);
    } else {
      expect(tray!.x).toBeGreaterThanOrEqual(board!.x + board!.width - 1);
      expect(toolbar!.x + toolbar!.width).toBeLessThanOrEqual(nav!.x + 1);
    }
    for (const locator of [
      page.getByRole("grid"),
      page.locator(".tray"),
      page.locator(".game-toolbar"),
      page.getByRole("navigation", { name: "Mobile navigation" }),
      page.getByRole("link", { name: "Settings", exact: true }),
      page.getByRole("button", { name: "How to play", exact: true }),
    ]) {
      const box = await locator.boundingBox();
      expect(box, `Control missing at ${width}x${height}`).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
      expect(box!.y + box!.height).toBeLessThanOrEqual(height + 1);
    }
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: width / 2, y: height * 0.75, id: 1 }],
    });
    for (let step = 1; step <= 8; step++)
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          { x: width / 2, y: height * (0.75 - step * 0.05), id: 1 },
        ],
      });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await cdp.detach();
    for (const selector of [".current-score strong", ".mode-label"])
      expect(
        (await page.locator(selector).boundingBox())!.height,
      ).toBeGreaterThan(8);
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("region", {
      name: "Settings",
      exact: true,
    });
    const sizes = await settings.evaluate((el) => ({
      client: el.clientWidth,
      scroll: el.scrollWidth,
    }));
    expect(
      sizes.scroll,
      `Settings content overflows at ${width}px`,
    ).toBeLessThanOrEqual(sizes.client);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    for (const locator of [
      settings,
      page.getByRole("navigation", { name: "Mobile navigation" }),
    ]) {
      const box = (await locator.boundingBox())!;
      expect(
        box.y,
        `Settings clipped at ${width}x${height}`,
      ).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height + 1);
    }
    await page.goBack();
    await expect(page.getByRole("grid")).toBeVisible();
  }
});

test("skin previews retain their own materials regardless of selected global skin", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.locator(".skin-option").first()).toBeVisible();
  const materials = () =>
    page
      .locator(".skin-option")
      .evaluateAll((items) =>
        items.map(
          (item) =>
            getComputedStyle(item.querySelector(".block")!).backgroundImage,
        ),
      );
  const original = await materials();
  expect(new Set(original).size).toBeGreaterThan(1);
  await page.getByRole("button", { name: "Rainbow", exact: true }).click();
  expect(await materials()).toEqual(original);
  await page.getByRole("button", { name: "Leather", exact: true }).click();
  expect(await materials()).toEqual(original);
});

test("short phone challenge keeps every toolbar button reachable without scrolling", async ({
  page,
}) => {
  test.skip(!test.info().project.name.startsWith("phone"));
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto("/challenge/20261016");
  await expect(page.locator(".mode-label")).toHaveText("FRIEND CHALLENGE");
  const card = await page.locator(".game-card").boundingBox();
  for (const button of await page
    .locator(".game-toolbar :is(button, a)")
    .all()) {
    const box = await button.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(card!.x);
    expect(box!.x + box!.width).toBeLessThanOrEqual(card!.x + card!.width + 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(480);
  }
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(
    480,
  );
  await page.getByRole("link", { name: "Choose a theme", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Settings", exact: true }),
  ).toBeVisible();
});
