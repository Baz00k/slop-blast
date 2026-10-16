import { expect, test } from "@playwright/test";
import { newGame } from "../src/game/engine";

test("board, score animation, themed dialogs and switches work across engines", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const initial = newGame(12345);
  initial.score = 99;
  initial.tray[0] = { id: "single", shape: [[1]], color: 1 };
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
  await expect(page.locator(".placement-points")).toHaveCount(0);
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
