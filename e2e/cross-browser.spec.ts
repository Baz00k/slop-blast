import { newGame } from "../src/game/engine";
import { SOCIAL_PREFIX } from "../src/social/proof";
import { expect, test } from "./support/test";

test("score reels roll forward through a carry, a settled zero and an interruption", async ({
  page,
}) => {
  const initial = newGame(12345);
  initial.score = 99;
  initial.tray = [1, 2, 3].map((color) => ({
    id: `single-${color}`,
    shape: [[1]],
    color,
  }));
  await page.addInitScript((game) => {
    localStorage.setItem("slop:alpha3:game:classic", JSON.stringify(game));
  }, initial);
  await page.goto("/");
  await expect(page.getByRole("grid")).toBeVisible();
  // Software-rendered engines can miss a whole 420ms roll. Stretch it so each
  // roll waits to be inspected, then finish it explicitly.
  await page.evaluate(() => {
    const slow = new CSSStyleSheet();
    slow.replaceSync(".score-reel-strip { transition-duration: 600s; }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, slow];
  });
  const place = async (turn: number) => {
    // Keyboard activation avoids depending on engine-specific touch injection.
    await page
      .getByRole("button", { name: new RegExp(`^Piece ${turn},`) })
      .press("Enter");
    await page
      .getByRole("gridcell", {
        name: `Row 1, column ${turn}, empty`,
        exact: true,
      })
      .press("Enter");
    const score = page.getByRole("img", {
      name: `Score ${99 + turn}`,
      exact: true,
    });
    await expect(score).toBeVisible();
    return score.locator(".score-reel");
  };
  // How many digits the units reel rolls. Engines may represent a settled zero
  // at position 0 or just below 10.
  const unitsTravel = (reels: Awaited<ReturnType<typeof place>>) =>
    reels.last().evaluate((reel) => {
      const [roll] = reel.querySelector(".score-reel-strip")!.getAnimations();
      const frames = (roll.effect as KeyframeEffect).getKeyframes();
      const [start, end] = [frames[0], frames.at(-1)!].map(
        (frame) => new DOMMatrixReadOnly(String(frame.transform)).m42,
      );
      return (start - end) / reel.getBoundingClientRect().height;
    });
  const settledDigits = (reels: Awaited<ReturnType<typeof place>>) =>
    reels.evaluateAll((elements) =>
      elements.map((reel) => {
        const strip = reel.querySelector(".score-reel-strip")!;
        for (const roll of strip.getAnimations()) roll.finish();
        const offset = new DOMMatrixReadOnly(getComputedStyle(strip).transform)
          .m42;
        return Math.round(-offset / reel.getBoundingClientRect().height) % 10;
      }),
    );
  const carry = await place(1);
  expect(await unitsTravel(carry)).toBeCloseTo(1, 1);
  expect(await settledDigits(carry)).toEqual([1, 0, 0]);
  const fromZero = await place(2);
  expect(await unitsTravel(fromZero)).toBeCloseTo(1, 1);
  // The unfinished roll has barely left zero, so the next one covers both steps.
  const interrupted = await place(3);
  expect(await unitsTravel(interrupted)).toBeCloseTo(2, 0);
  expect(await settledDigits(interrupted)).toEqual([1, 0, 2]);
});

test("board layout, themes and switches work across engines", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  const board = page.getByRole("grid");
  await expect(board).toBeVisible();
  const box = await board.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.abs(box!.width - box!.height)).toBeLessThan(1);
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);

  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  const panel = settings.locator(".social-screen-inner");
  for (const [name, background] of [
    ["Bloom", "rgb(255, 249, 242)"],
    ["Midnight", "rgb(19, 37, 48)"],
    ["Arcade", "rgb(22, 34, 63)"],
  ]) {
    await settings
      .getByRole("button", { name: new RegExp(`^${name}`) })
      .click();
    await expect(panel).toHaveCSS("background-color", background);
  }
  const automaticSkins = settings.getByRole("switch", {
    name: "Fresh look on a clean sweep",
  });
  const settingRow = settings.locator("label").filter({
    has: page.getByRole("switch", { name: "Fresh look on a clean sweep" }),
  });
  await expect(settingRow).toHaveCSS("border-top-width", "1px");
  for (const side of ["right", "bottom", "left"])
    await expect(settingRow).toHaveCSS(`border-${side}-width`, "0px");
  await automaticSkins.uncheck();
  await expect(automaticSkins).not.toBeChecked();
  await page.goBack();
  await expect(board).toBeVisible();
  expect(errors).toEqual([]);
});

test("a failed background session refresh offers an in-app retry", async ({
  page,
}) => {
  let fail = false;
  await page.route("**/api/social/session", async (route) => {
    if (fail)
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Unavailable" }),
      });
    return route.continue();
  });
  await page.goto("/leaderboards");
  const refresh = page.getByRole("button", { name: "Refresh leaderboard" });
  await expect(refresh).toBeEnabled();
  fail = true;
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  const retry = page.getByRole("button", { name: "Retry account connection" });
  await expect(retry).toBeEnabled();
  await expect(
    page.getByText("Loading leaderboard…", { exact: true }),
  ).toHaveCount(0);
  fail = false;
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(refresh).toBeEnabled();
});

test("background identity checks preserve loaded results without refetching", async ({
  page,
}) => {
  let reads = 0;
  let sessionRequests = 0;
  let waitForRefresh: Promise<void> | undefined;
  await page.route("**/api/social/leaderboard?*", async (route) => {
    reads++;
    await route.fulfill({
      json: {
        entries: [
          {
            rank: 1,
            user: { id: "public-player", username: "public_player" },
            score: 100,
            lines: 10,
            moves: 20,
            submittedAt: 1,
          },
        ],
        day: null,
      },
    });
  });
  await page.route("**/api/social/session", async (route) => {
    sessionRequests++;
    await waitForRefresh;
    await route.continue();
  });
  await page.goto("/leaderboards");
  const results = page.getByRole("list", { name: "Top 50 scores" });
  await expect(results).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Refresh leaderboard" }),
  ).toBeEnabled();
  const initialReads = reads;
  for (const event of ["visibilitychange", "online"]) {
    let release!: () => void;
    waitForRefresh = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = sessionRequests;
    await results.evaluate((element) => {
      element.setAttribute("data-preserved", "true");
      element.setAttribute("tabindex", "0");
      (element as HTMLElement).focus();
    });
    try {
      // The app ignores the event while the previous check is still settling.
      await expect(async () => {
        await page.evaluate(
          (event) =>
            (event === "visibilitychange" ? document : window).dispatchEvent(
              new Event(event),
            ),
          event,
        );
        expect(sessionRequests).toBeGreaterThan(before);
      }).toPass();
      // Background checks keep the verified view and its controls stable.
      await expect(
        page.getByText("Refreshing your account connection…", { exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Refresh leaderboard" }),
      ).toBeEnabled();
      await expect(results).toHaveAttribute("data-preserved", "true");
      await expect(results).toBeFocused();
      await expect(
        page.getByText("Loading leaderboard…", { exact: true }),
      ).toHaveCount(0);
      expect(reads).toBe(initialReads);
    } finally {
      release();
      waitForRefresh = undefined;
    }
    await expect(
      page.getByText("Refreshing your account connection…", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Refresh leaderboard" }),
    ).toBeEnabled();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(results).toHaveAttribute("data-preserved", "true");
    await expect(results).toBeFocused();
    expect(reads).toBe(initialReads);
  }
  // A real preauth bootstrap rotates the guest's CSRF identity. Unlike a
  // same-identity focus check, the next refresh must invalidate the old result.
  expect(
    await page.evaluate(
      async () =>
        (
          await fetch("/api/social/session", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          })
        ).ok,
    ),
  ).toBe(true);
  await expect(async () => {
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    expect(reads).toBe(initialReads + 1);
  }).toPass();
  await expect(results).toBeVisible();
  await expect(results).not.toHaveAttribute("data-preserved", "true");
});

test("switching Classic to Daily and back does not resurrect a previous result", async ({
  page,
}) => {
  let reads = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/social/leaderboard?*", async (route) => {
    reads++;
    if (reads > 1) await held;
    await route.fulfill({ json: { entries: [], day: null } }).catch(() => {});
  });
  await page.goto("/leaderboards");
  const empty = page.getByText("No scores yet.", { exact: true });
  const loading = page.getByText("Loading leaderboard…", { exact: true });
  await expect(empty).toBeVisible();
  try {
    await page.getByRole("tab", { name: "Daily", exact: true }).click();
    await expect.poll(() => reads).toBe(2);
    await expect(loading).toBeVisible();
    await page.getByRole("tab", { name: "Classic", exact: true }).click();
    await expect.poll(() => reads).toBe(3);
    await expect(loading).toBeVisible();
    await expect(empty).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Refresh leaderboard" }),
    ).toBeDisabled();
  } finally {
    release();
  }
  await expect(empty).toBeVisible();
});

test("cross-tab invalidation hides old results and retries cancelled same-identity reads", async ({
  page,
  context,
}) => {
  let reads = 0;
  let holdRead: Promise<void> | undefined;
  let holdSession: Promise<void> | undefined;
  await page.route("**/api/social/leaderboard?*", async (route) => {
    reads++;
    await holdRead;
    await route.fulfill({ json: { entries: [], day: null } }).catch(() => {
      // Forced invalidation deliberately aborts this held request.
    });
  });
  await page.route("**/api/social/session", async (route) => {
    await holdSession;
    await route.continue();
  });
  await page.goto("/leaderboards");
  const empty = page.getByText("No scores yet.", { exact: true });
  const refresh = page.getByRole("button", { name: "Refresh leaderboard" });
  await expect(empty).toBeVisible();
  await expect(refresh).toBeEnabled();
  const other = await context.newPage();
  await other.goto("/api/health");
  for (const pendingRead of [false, true]) {
    let releaseRead = () => {};
    let releaseSession!: () => void;
    if (pendingRead) {
      holdRead = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      const before = reads;
      await refresh.click();
      await expect.poll(() => reads).toBe(before + 1);
    }
    const beforeInvalidation = reads;
    holdSession = new Promise<void>((resolve) => {
      releaseSession = resolve;
    });
    try {
      await other.evaluate(
        (key) => localStorage.setItem(key, crypto.randomUUID()),
        `${SOCIAL_PREFIX}session-event`,
      );
      await expect(
        page.getByText("Refreshing your account connection…", { exact: true }),
      ).toBeVisible();
      await expect(empty).toHaveCount(0);
      releaseRead();
      holdRead = undefined;
    } finally {
      releaseRead();
      releaseSession();
      holdRead = undefined;
      holdSession = undefined;
    }
    await expect(empty).toBeVisible();
    await expect(refresh).toBeEnabled();
    await expect.poll(() => reads).toBe(beforeInvalidation + 1);
  }
  await other.close();
});
