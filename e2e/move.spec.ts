import type { Page } from "@playwright/test";
import { newGame, placePiece, type GameState } from "../src/games/blast/engine";
import { classicKey, nextMove } from "./support/game";
import { expect, test as base, withServer } from "./support/test";

// One server answers for both addresses, which share a parent domain as in
// production: browsers separate storage by site as well as by origin.
const test = base.extend<object, { oldAddress: string }>({
  appServer: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) =>
      withServer(
        (port) => ({
          PUBLIC_ORIGIN: `http://arcade.slop.localhost:${port}`,
          PREVIOUS_ORIGIN: `http://blast.slop.localhost:${port}`,
        }),
        use,
      ),
    { scope: "worker", timeout: 30_000 },
  ],
  oldAddress: [
    async ({ appServer }, use) => use(appServer.replace("arcade", "blast")),
    { scope: "worker" },
  ],
});

const statsKey = "slop:alpha3:stats";
function played(seed: number, moves = 2): GameState {
  let game = newGame(seed);
  for (let i = 0; i < moves; i++) {
    const { index, row, col } = nextMove(game);
    game = placePiece(game, index, row, col)!.state;
  }
  return game;
}
const records = (best: number) => ({ best, combo: 1, lines: 3, games: 2 });

/** Saves games at an address. `move.html` is the old one's only plain page. */
async function store(
  page: Page,
  address: string,
  game: GameState,
  best: number,
) {
  await page.goto(`${address}/move.html`);
  await page.evaluate(
    (saves) => {
      for (const [key, value] of Object.entries(saves))
        localStorage.setItem(key, JSON.stringify(value));
    },
    {
      [classicKey]: game,
      [statsKey]: records(best),
      "slop:alpha3:session": { mode: "classic", seed: game.seed },
      "slop:alpha3:settings": { theme: "bloom", sound: false, haptics: true },
    },
  );
}
const read = (page: Page, key: string) =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key);
/** Shown once, after the first transfer. */
async function dismissWelcome(page: Page) {
  const dialog = page.getByRole("dialog", {
    name: "Slop Blast is now Slop Arcade",
  });
  await expect(dialog).toContainText("pick up where you left off");
  await dialog.getByRole("button", { name: "Keep playing" }).click();
  await expect(dialog).toHaveCount(0);
}
async function expectGame(page: Page, game: GameState, best: number) {
  await expect(page.getByRole("grid")).toBeVisible();
  await expect.poll(() => read(page, classicKey)).toEqual(game);
  expect(await read(page, statsKey)).toEqual(records(best));
}

test("a first visit to the new address brings the old games along", async ({
  page,
  oldAddress,
  baseURL,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (/hydrat|did not match|Content.Security/i.test(message.text()))
      errors.push(message.text());
  });
  const game = played(4242);
  await store(page, oldAddress, game, 900);
  await page.goto("/");
  await expect(page).toHaveURL(`${baseURL}/`);
  await dismissWelcome(page);
  await expectGame(page, game, 900);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "bloom");
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a visitor without old games just starts playing", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("grid")).toBeVisible();
  await expect.poll(async () => (await read(page, classicKey))?.moves).toBe(0);
});

test("an old link opens the same page at the new address", async ({
  page,
  oldAddress,
  baseURL,
}) => {
  const game = played(4242);
  await store(page, oldAddress, game, 900);
  await page.goto(`${oldAddress}/challenge/711?rules=3`);
  await expect(page).toHaveURL(`${baseURL}/challenge/711?rules=3`);
  await expect(page.locator(".mode-label")).toHaveText("FRIEND CHALLENGE");
  await dismissWelcome(page);
  await expectGame(page, game, 900);
});

test("later play at the old address still arrives, and conflicts are the player's choice", async ({
  page,
  oldAddress,
  baseURL,
}) => {
  await store(page, oldAddress, played(1), 100);
  await page.goto("/");
  await dismissWelcome(page);
  await expectGame(page, played(1), 100);

  // Played on at the old address only: nothing to ask.
  await store(page, oldAddress, played(2), 200);
  await page.goto(`${oldAddress}/`);
  await expect(page).toHaveURL(`${baseURL}/`);
  await expectGame(page, played(2), 200);

  // Played on at both.
  const here = played(3);
  await page.evaluate(
    ([key, value]) => localStorage.setItem(key!, value!),
    [classicKey, JSON.stringify(here)],
  );
  await store(page, oldAddress, played(4), 400);
  await page.goto(`${oldAddress}/`);
  const question = page.getByRole("heading", {
    name: "Which games do you want to keep?",
  });
  await expect(question).toBeVisible();
  await page.getByRole("button", { name: /^Games from here/ }).click();
  await expect(page).toHaveURL(`${baseURL}/`);
  await expectGame(page, here, 200);

  // Answered, so the same old games are not offered again.
  await page.goto(`${oldAddress}/`);
  await expect(page).toHaveURL(`${baseURL}/`);
  await expectGame(page, here, 200);

  await store(page, oldAddress, played(5), 500);
  await page.goto(`${oldAddress}/`);
  await page
    .getByRole("button", { name: /^Games from blast\.slop.*\(best 500\)/ })
    .click();
  await expect(page).toHaveURL(`${baseURL}/`);
  await expectGame(page, played(5), 500);
});

test("games stay put when the old address doesn't answer", async ({
  page,
  baseURL,
}) => {
  await page.route("**/move.html", (route) => route.abort());
  await page.clock.install();
  await page.goto("/move?to=https://elsewhere.example/");
  await expect(async () => {
    await page.clock.runFor(11_000);
    await expect(
      page.getByRole("heading", { name: "Your games couldn't be moved." }),
    ).toBeVisible({ timeout: 100 });
  }).toPass();
  await page.getByRole("button", { name: "Continue without them" }).click();
  await expect(page).toHaveURL(`${baseURL}/`);
});

test.describe("a copy already installed at the old address", () => {
  /** Its service worker answers every page, so no redirect reaches it. */
  async function install(page: Page, oldAddress: string) {
    await store(page, oldAddress, played(4242), 900);
    await page.evaluate(async () => {
      const { installing, waiting, active } =
        await navigator.serviceWorker.register("/sw.js");
      const worker = installing ?? waiting ?? active!;
      while (worker.state !== "activated")
        await new Promise((resolve) =>
          worker.addEventListener("statechange", resolve, { once: true }),
        );
    });
  }

  test("moves on from a browser tab by itself", async ({
    page,
    oldAddress,
    baseURL,
  }) => {
    await install(page, oldAddress);
    await page.goto(`${oldAddress}/records`);
    await expect(page).toHaveURL(`${baseURL}/records`);
    expect(await read(page, classicKey)).toEqual(played(4242));
  });

  test("explains the move in its own window and keeps working", async ({
    page,
    oldAddress,
    baseURL,
  }) => {
    await page.addInitScript(() => {
      const original = window.matchMedia.bind(window);
      window.matchMedia = (query) =>
        original(query.includes("standalone") ? "all" : query);
    });
    await install(page, oldAddress);
    await page.goto(`${oldAddress}/`);
    const dialog = page.getByRole("dialog", {
      name: "Slop Blast is now Slop Arcade",
    });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("grid")).toBeVisible();
    await expect(page).toHaveURL(`${oldAddress}/`);
    await page.reload();
    await dialog.getByRole("link", { name: "Open Slop Arcade" }).click();
    await expect(page).toHaveURL(`${baseURL}/`);
    await dismissWelcome(page);
    await expectGame(page, played(4242), 900);
  });
});
