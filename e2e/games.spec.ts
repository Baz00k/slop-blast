import { globSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { newGame } from "../src/games/blast/engine";

const LAST_GAME = "slop:alpha3:lastGame";

test("the root opens Blast when the last game no longer exists", async ({
  page,
}) => {
  const saved = newGame(4242);
  await page.addInitScript(
    ([key, saved]) => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem(key!, '"a-removed-game"');
      localStorage.setItem("slop:alpha3:game:classic", saved!);
    },
    [LAST_GAME, JSON.stringify(saved)],
  );
  await page.goto("/");
  await expect(page.getByRole("grid")).toBeVisible();
  await expect(page).toHaveURL(/:\d+\/$/);
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), LAST_GAME))
    .toBe('"blast"');
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem("slop:alpha3:game:classic")!),
    ),
  ).toEqual(saved);
});

test("a game's own address opens it and an unknown one is not found", async ({
  page,
}) => {
  await page.goto("/play/blast");
  await expect(page.getByRole("grid")).toBeVisible();
  await expect(page).toHaveTitle("Slop Blast");
  await page.goto("/play/not-a-game");
  await expect(page.getByText("Page not found")).toBeVisible();
  await expect(page.getByRole("grid")).toBeHidden();
});

test("nothing offers to switch games while there is only one", async ({
  page,
}) => {
  test.skip(globSync("src/games/*/meta.ts").length > 1, "There are more now.");
  for (const path of ["/", "/records", "/leaderboards"]) {
    await page.goto(path);
    await expect(
      page.getByRole("button", { name: "How to play" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Games" })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Game" })).toHaveCount(0);
  }
});

test("leaderboard links from before there were games open Blast's boards", async ({
  page,
}) => {
  await page.goto("/leaderboards?mode=daily");
  await expect(page.getByRole("tab", { name: "Daily" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page).toHaveURL(/\/leaderboards\?mode=daily$/);
});
