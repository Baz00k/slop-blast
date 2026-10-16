import { expect, test } from "@playwright/test";
import { newGame } from "../src/game/engine";
import { SOCIAL_PREFIX } from "../src/social/proof";

test("board, score animation, themed dialogs and switches work across engines", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const initial = newGame(12345);
  initial.score = 99;
  initial.tray[0] = { id: "single", shape: [[1]], color: 1 };
  initial.tray[1] = { id: "next-single", shape: [[1]], color: 2 };
  await page.addInitScript((game) => {
    localStorage.setItem("slop:alpha3:game:classic", JSON.stringify(game));
  }, initial);
  await page.goto("/");
  const board = page.getByRole("grid");
  await expect(board).toBeVisible();
  const box = await board.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.abs(box!.width - box!.height)).toBeLessThan(1);
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);

  // Keyboard activation avoids depending on engine-specific touch injection.
  await page.getByRole("button", { name: /^Piece 1,/ }).press("Enter");
  await page
    .getByRole("gridcell", { name: "Row 1, column 1, empty", exact: true })
    .press("Enter");
  const score = page.getByRole("img", { name: "Score 100", exact: true });
  await expect(score).toBeVisible();
  await expect
    .poll(() =>
      score.locator(".score-reel").evaluateAll((reels) =>
        reels.every((reel) => {
          const strip = reel.querySelector(".score-reel-strip")!;
          const position =
            -new DOMMatrixReadOnly(getComputedStyle(strip).transform).m42 /
            reel.getBoundingClientRect().height;
          return (
            Math.abs(position - Math.round(position)) < 0.01 &&
            Math.round(position) % 10 ===
              Number(reel.getAttribute("data-digit"))
          );
        }),
      ),
    )
    .toBe(true);

  // After a completed rollover, the next transition must start at normalized
  // zero, not roll backward from position ten. Inspect keyframes, not timing.
  const units = score.locator('.score-reel[data-place="0"]');
  await units.evaluate(async (reel) => {
    const strip = reel.querySelector(".score-reel-strip")!;
    await Promise.all(
      strip.getAnimations().map((animation) => animation.finished),
    );
  });
  await units.evaluate((reel) => {
    const strip = reel.querySelector<HTMLElement>(".score-reel-strip")!;
    strip.addEventListener(
      "transitionrun",
      () => {
        const animation = strip.getAnimations()[0];
        const first = (animation.effect as KeyframeEffect).getKeyframes()[0];
        const start =
          -new DOMMatrixReadOnly(String(first.transform)).m42 /
          reel.getBoundingClientRect().height;
        reel.setAttribute("data-transition-start", String(start));
      },
      { once: true },
    );
  });
  await page.getByRole("button", { name: /^Piece 2,/ }).press("Enter");
  await page
    .getByRole("gridcell", { name: "Row 1, column 2, empty", exact: true })
    .press("Enter");
  const nextUnits = page
    .getByRole("img", { name: "Score 101", exact: true })
    .locator('.score-reel[data-place="0"]');
  await expect(nextUnits).toHaveAttribute("data-transition-start");
  expect(
    Math.abs(Number(await nextUnits.getAttribute("data-transition-start"))),
  ).toBeLessThan(0.01);

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  for (const [name, background] of [
    ["Bloom", "rgb(255, 249, 242)"],
    ["Midnight", "rgb(19, 37, 48)"],
    ["Arcade", "rgb(22, 34, 63)"],
  ]) {
    await dialog.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    await expect(dialog).toHaveCSS("background-color", background);
  }
  const automaticSkins = dialog.getByRole("switch", {
    name: "Fresh look on a clean sweep",
  });
  const settingRow = dialog.locator("label").filter({
    has: page.getByRole("switch", { name: "Fresh look on a clean sweep" }),
  });
  await expect(settingRow).toHaveCSS("border-top-width", "1px");
  for (const side of ["right", "bottom", "left"])
    await expect(settingRow).toHaveCSS(`border-${side}-width`, "0px");
  await automaticSkins.uncheck();
  await expect(automaticSkins).not.toBeChecked();
  await dialog.getByRole("button", { name: "Close dialog" }).click();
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
  await page.goto("/?view=leaderboards");
  const refresh = page.getByRole("button", { name: "Refresh leaderboard" });
  await expect(refresh).toBeEnabled();
  fail = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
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
    await waitForRefresh;
    await route.continue();
  });
  await page.goto("/?view=leaderboards");
  const results = page.getByRole("list", { name: "Top 50 scores" });
  await expect(results).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Refresh leaderboard" }),
  ).toBeEnabled();
  const initialReads = reads;
  for (const event of ["focus", "online"]) {
    let release!: () => void;
    waitForRefresh = new Promise<void>((resolve) => {
      release = resolve;
    });
    await results.evaluate((element) => {
      element.setAttribute("data-preserved", "true");
      element.setAttribute("tabindex", "0");
      (element as HTMLElement).focus();
    });
    try {
      await page.evaluate(
        (event) => window.dispatchEvent(new Event(event)),
        event,
      );
      await expect(
        page.getByText("Refreshing your account connection…", { exact: true }),
      ).toBeVisible();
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
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => reads).toBe(initialReads + 1);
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
  await page.goto("/?view=leaderboards");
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

test("reconnecting hides the previous query result until its fresh read completes", async ({
  page,
  context,
}) => {
  let reads = 0;
  let holdRead: Promise<void> | undefined;
  await page.route("**/api/social/leaderboard?*", async (route) => {
    reads++;
    await holdRead;
    await route.fulfill({ json: { entries: [], day: null } });
  });
  await page.goto("/?view=leaderboards");
  const empty = page.getByText("No scores yet.", { exact: true });
  const loading = page.getByText("Loading leaderboard…", { exact: true });
  await expect(empty).toBeVisible();
  const initialReads = reads;
  await context.setOffline(true);
  await expect(empty).toHaveCount(0);

  let release!: () => void;
  holdRead = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await context.setOffline(false);
    await expect.poll(() => reads).toBe(initialReads + 1);
    await expect(loading).toBeVisible();
    await expect(empty).toHaveCount(0);
  } finally {
    release();
  }
  await expect(empty).toBeVisible();
  await expect(loading).toHaveCount(0);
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
  await page.goto("/?view=leaderboards");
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
