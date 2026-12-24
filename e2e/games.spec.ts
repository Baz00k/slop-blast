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

test("links and saves from before Daily was removed still open a game", async ({
  page,
}) => {
  const daily = JSON.stringify(newGame(20261016));
  const read = (key: string) =>
    page.evaluate((key) => localStorage.getItem(key), `slop:alpha3:${key}`);
  await page.addInitScript((daily) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("slop:alpha3:game:daily:20261016", daily);
    localStorage.setItem(
      "slop:alpha3:session",
      JSON.stringify({ mode: "daily", seed: 20261016 }),
    );
  }, daily);
  const mode = page.locator(".mode-label");
  await page.goto("/records");
  await page.goto("/daily");
  await expect(page).toHaveURL(/:\d+\/$/);
  await expect(mode).toHaveText("CLASSIC");
  await expect
    .poll(async () => JSON.parse((await read("session"))!).mode)
    .toBe("classic");
  expect(await read("game:daily:20261016")).toBe(daily);

  // A shared result names a seed, which deals the same game as a challenge.
  await page.goto("/daily?seed=20261016");
  await expect(page).toHaveURL(/\/challenge\/20261016$/);
  await expect(mode).toHaveText("FRIEND CHALLENGE");
  await expect
    .poll(() => read("game:challenge:20261016"))
    .toEqual(JSON.stringify(newGame(20261016)));

  await page.goto("/leaderboards?mode=daily");
  await expect(
    page.getByRole("region", { name: "Leaderboards", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Daily" })).toHaveCount(0);
});
