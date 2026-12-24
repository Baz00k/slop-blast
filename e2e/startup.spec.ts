import { expect, test } from "@playwright/test";
import { newGame } from "../src/games/blast/engine";

test.use({ serviceWorkers: "block" });

test("a Start hydration failure keeps a complete document and a working retry", async ({
  page,
}) => {
  let fail = true;
  await page.route(/\/assets\/index-[^/]+\.js(?:\?.*)?$/, async (route) => {
    if (!fail) return route.continue();
    const response = await route.fetch();
    await route.fulfill({
      response,
      body:
        'Object.defineProperty(window,"__TSS_START_OPTIONS__",{configurable:true,set(){throw new Error("startup-test-private-detail")}});\n' +
        (await response.text()),
    });
  });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Your board couldn't open." }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page).toHaveTitle(/Slop Blast/);
  await expect(page.locator("body")).not.toContainText(
    "startup-test-private-detail",
  );
  fail = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("grid")).toBeVisible();
});

for (const [failure, chunk] of [
  ["network", "shell"],
  ["module", "shell"],
  ["network", "blast-core"],
  ["network", "blast-ui"],
  ["module", "blast-ui"],
] as const) {
  test(`a ${failure} ${chunk} chunk failure offers a safe reload that preserves the share URL and save`, async ({
    page,
  }) => {
    const saved = newGame(12345);
    let fail = true;
    await page.route(new RegExp(`/${chunk}-[^/]+\\.js(?:\\?.*)?$`), (route) =>
      fail
        ? failure === "network"
          ? route.abort()
          : route.fulfill({
              contentType: "text/javascript",
              body: 'throw new Error("startup-test-private-detail");',
            })
        : route.continue(),
    );
    await page.goto("/challenge/711");
    await page.evaluate(
      (saved) =>
        localStorage.setItem("slop:alpha3:game:classic", JSON.stringify(saved)),
      saved,
    );
    await expect(
      page.getByRole("heading", { name: "Your board couldn't open." }),
    ).toBeVisible();
    await expect(page.locator("[data-game-shell]")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(
      "startup-test-private-detail",
    );
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    fail = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page).toHaveURL(/\/challenge\/711$/);
    await expect(page.getByRole("grid")).toBeVisible();
    expect(
      await page.evaluate(() =>
        JSON.parse(localStorage.getItem("slop:alpha3:game:classic") ?? "null"),
      ),
    ).toEqual(saved);
  });
}
