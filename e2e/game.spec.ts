import { expect, test, type Page } from "@playwright/test";
import {
  canPlace,
  newGame,
  placePiece,
  validateGameState,
  type GameState,
  type Piece,
} from "../src/games/blast/engine";
import { DRAG_GAIN, dragLift } from "../src/games/blast/ui/drag";
import { skins } from "../src/games/blast/ui/skins";

const classicKey = "slop:alpha3:game:classic";
const pieceButton = (page: Page, index = 0) =>
  page.getByRole("button", { name: new RegExp(`^Piece ${index + 1},`) });
const cell = (page: Page, row: number, col: number) =>
  page.getByRole("gridcell", {
    name: new RegExp(`^Row ${row + 1}, column ${col + 1},`),
  });
const score = (page: Page) => page.locator(".current-score strong");

function basicFixture(): GameState {
  const state = newGame(12345);
  state.tray = [
    { id: "test-single", shape: [[1]], color: 1 },
    { id: "test-domino", shape: [[1, 1]], color: 2 },
    {
      id: "test-square",
      shape: [
        [1, 1],
        [1, 1],
      ],
      color: 3,
    },
  ];
  return state;
}

async function loadFixture(page: Page, state = basicFixture()) {
  expect(
    validateGameState(state),
    "Injected fixture must satisfy the persisted-state guard",
  ).toBe(true);
  await page.addInitScript(
    ({ state, key }) => {
      // Do not reset the save on reload: persistence tests must read what the app wrote.
      if (!localStorage.getItem(key))
        localStorage.setItem(key, JSON.stringify(state));
    },
    { state, key: classicKey },
  );
  await page.goto("/");
  await expect(page.getByRole("grid")).toBeVisible();
  await expectSaved(page, state);
}

async function saved(page: Page, key = classicKey): Promise<GameState> {
  return page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
    key,
  );
}

async function expectSaved(page: Page, state: GameState, key = classicKey) {
  await expect.poll(() => saved(page, key)).toEqual(state);
  await expect(score(page)).toHaveAttribute("data-score", String(state.score));
  await expect(score(page)).toHaveAccessibleName(`Score ${state.score}`);
}

/** Leave a page that covers the board and wait until the board is usable. */
async function backToBoard(page: Page) {
  await page.goBack();
  await expect(page.getByRole("grid")).toBeVisible();
}

async function selectAndPlace(
  page: Page,
  index: number,
  row: number,
  col: number,
) {
  if (test.info().project.name.startsWith("phone")) {
    await pieceButton(page, index).tap();
    await expect(pieceButton(page, index)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await cell(page, row, col).tap();
  } else {
    await pieceButton(page, index).click();
    await expect(pieceButton(page, index)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await cell(page, row, col).click();
  }
}

function nextMove(state: GameState) {
  for (let index = 0; index < 3; index++) {
    const piece = state.tray[index];
    if (!piece) continue;
    for (let row = 0; row < 8; row++)
      for (let col = 0; col < 8; col++) {
        if (canPlace(state.board, piece, row, col)) return { index, row, col };
      }
  }
  throw new Error("Test seed unexpectedly has no legal move");
}

async function dragDestination(
  page: Page,
  piece: Piece,
  row: number,
  col: number,
  touch: boolean,
  source?: { x: number; y: number },
) {
  const first = await cell(page, row, col).boundingBox();
  const next = await cell(page, row, col < 7 ? col + 1 : col - 1).boundingBox();
  if (!first || !next) throw new Error("Board cells not visible");
  const unit = Math.abs(next.x - first.x);
  // Pointer is centered on the piece, with the app's explicit finger/mouse lift.
  const virtual = {
    x: first.x + first.width / 2 + ((piece.shape[0].length - 1) * unit) / 2,
    y:
      first.y +
      first.height / 2 +
      ((piece.shape.length - 1) * unit) / 2 +
      dragLift(touch, piece.shape.length, unit, unit - first.width),
  };
  if (!touch) return virtual;
  if (!source) throw new Error("Touch destination requires the finger origin");
  return {
    x: source.x + (virtual.x - source.x) / DRAG_GAIN,
    y: source.y + (virtual.y - source.y) / DRAG_GAIN,
  };
}

test("click/tap selection places the chosen piece and survives reload", async ({
  page,
}) => {
  const initial = basicFixture();
  await loadFixture(page, initial);
  await selectAndPlace(page, 1, 2, 3);
  const expected = placePiece(initial, 1, 2, 3)!.state;
  await expectSaved(page, expected);
  await expect(cell(page, 2, 3)).toHaveAccessibleName(
    "Row 3, column 4, occupied",
  );
  await expect(cell(page, 2, 4)).toHaveAccessibleName(
    "Row 3, column 5, occupied",
  );
  await expect(
    page.getByRole("button", { name: "Piece 2 used", exact: true }),
  ).toBeDisabled();
  await page.reload();
  await expectSaved(page, expected);
  await expect(page.getByRole("gridcell", { name: /occupied$/ })).toHaveCount(
    2,
  );
});

test("invalid placement leaves the save and score unchanged", async ({
  page,
}) => {
  const initial = basicFixture();
  initial.board[0][0] = 4;
  await loadFixture(page, initial);
  await selectAndPlace(page, 1, 0, 0);
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "That piece needs more room. Try another spot." }),
  ).toBeVisible();
  await expectSaved(page, initial);
  await expect(pieceButton(page, 1)).toBeEnabled();
  await cell(page, 0, 1).click();
  await expectSaved(page, placePiece(initial, 1, 0, 1)!.state);
});

test("real mouse drag previews and commits exactly one placement", async ({
  page,
}) => {
  test.skip(
    test.info().project.name.startsWith("phone"),
    "Mouse coverage belongs to the desktop project",
  );
  const initial = basicFixture();
  await loadFixture(page, initial);
  await pieceButton(page, 2).scrollIntoViewIfNeeded();
  const source = await pieceButton(page, 2).boundingBox();
  if (!source) throw new Error("Tray piece not visible");
  const destination = await dragDestination(
    page,
    initial.tray[2]!,
    3,
    2,
    false,
  );
  await page.mouse.move(
    source.x + source.width / 2,
    source.y + source.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(destination.x, destination.y, { steps: 12 });
  await expect(page.getByRole("gridcell", { selected: true })).toHaveCount(4);
  await page.mouse.up();
  await expectSaved(page, placePiece(initial, 2, 3, 2)!.state);
  await expect(page.locator(".floating-piece")).toHaveCount(0);
});

test("real touchscreen drag previews and commits without scrolling", async ({
  page,
  context,
}) => {
  test.skip(
    !test.info().project.name.startsWith("phone"),
    "CDP touch coverage belongs to the phone project",
  );
  const initial = basicFixture();
  await loadFixture(page, initial);
  await pieceButton(page, 2).scrollIntoViewIfNeeded();
  const source = await pieceButton(page, 2).boundingBox();
  if (!source) throw new Error("Tray piece not visible");
  const start = {
    x: source.x + source.width / 2,
    y: source.y + source.height / 2,
  };
  const destination = await dragDestination(
    page,
    initial.tray[2]!,
    3,
    2,
    true,
    start,
  );
  const scrollY = await page.evaluate(() => window.scrollY);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ ...start, id: 1 }],
  });
  for (let step = 1; step <= 12; step++) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: start.x + ((destination.x - start.x) * step) / 12,
          y: start.y + ((destination.y - start.y) * step) / 12,
          id: 1,
        },
      ],
    });
  }
  await expect(page.getByRole("gridcell", { selected: true })).toHaveCount(4);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await expectSaved(page, placePiece(initial, 2, 3, 2)!.state);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
  await expect(page.locator(".floating-piece")).toHaveCount(0);
  await cdp.detach();
});

test("keyboard selects, navigates and places; Escape deselects", async ({
  page,
}) => {
  const initial = basicFixture();
  await loadFixture(page, initial);
  await pieceButton(page, 0).focus();
  await page.keyboard.press("Enter");
  await expect(pieceButton(page, 0)).toHaveAttribute("aria-pressed", "true");
  await cell(page, 0, 0).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, 1, 1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expectSaved(page, placePiece(initial, 0, 1, 1)!.state);
  await pieceButton(page, 1).focus();
  await page.keyboard.press("Enter");
  await cell(page, 0, 0).focus();
  await page.keyboard.press("Escape");
  await expect(pieceButton(page, 1)).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("gridcell", { selected: true })).toHaveCount(0);
});

test("help traps focus, closes with Escape, and restores the opener", async ({
  page,
}) => {
  await loadFixture(page);
  await page.setViewportSize({ width: 320, height: 480 });
  const opener = page.getByRole("button", { name: "How to play", exact: true });
  await opener.click();
  const dialog = page.getByRole("dialog", {
    name: "How to play",
    exact: true,
  });
  const close = dialog.getByRole("button", { name: "Close dialog" });
  const play = dialog.getByRole("button", { name: "Got it. Let's play" });
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toContainText(
    "Each placed square earns one point, even without a clear.",
  );
  await expect(dialog.locator('[data-slot="dialog-body"]')).toHaveJSProperty(
    "scrollTop",
    0,
  );
  await expect(dialog).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(play).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(play).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await play.click();
  await expect(dialog).toHaveCount(0);
});

test("all skins and sound/haptic preferences persist", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "vibrate", {
      configurable: true,
      value: () => true,
    }),
  );
  await loadFixture(page);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  for (const [name, theme] of [
    ["Bloom", "bloom"],
    ["Midnight", "mono"],
    ["Arcade", "classic"],
    ["Bloom", "bloom"],
  ]) {
    await settings
      .getByRole("button", { name: new RegExp(`^${name}`) })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  }
  await expect(settings.locator(".skin-option")).toHaveCount(11);
  for (const skin of skins) {
    const option = settings.getByRole("button", {
      name: skin.name,
      exact: true,
    });
    await option.click();
    await expect(option).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveAttribute("data-skin", skin.id);
    await expect
      .poll(() =>
        page.evaluate(() =>
          JSON.parse(localStorage.getItem("slop:alpha3:appearance")!),
        ),
      )
      .toEqual({ skin: skin.id, autoSkins: true });
    // The Settings page covers the board; its saved game must still remain
    // unchanged through every skin.
    await expect.poll(() => saved(page)).toEqual(basicFixture());
  }
  await settings.getByRole("switch", { name: /Little sounds/ }).check();
  await settings
    .getByRole("switch", { name: "Haptics", exact: true })
    .uncheck();
  // Reloading keeps the Settings page open.
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "bloom");
  await expect(page.locator("html")).toHaveAttribute("data-skin", "leather");
  await expect(
    settings.getByRole("button", { name: "Leather", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    settings.getByRole("switch", { name: /Little sounds/ }),
  ).toBeChecked();
  await expect(
    settings.getByRole("switch", { name: "Haptics", exact: true }),
  ).not.toBeChecked();
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.parse(localStorage.getItem("slop:alpha3:settings")!),
      ),
    )
    .toEqual({ theme: "bloom", sound: true, haptics: false });
  await backToBoard(page);
  await expectSaved(page, basicFixture());
});

test("daily mode preserves Classic and resumes its own progress", async ({
  page,
}) => {
  const initial = basicFixture();
  await loadFixture(page, initial);
  await selectAndPlace(page, 0, 0, 0);
  const classic = placePiece(initial, 0, 0, 0)!.state;
  const dailyButton = page
    .getByRole("navigation", {
      name: test.info().project.name.startsWith("phone")
        ? "Mobile navigation"
        : "Main navigation",
    })
    .getByRole("link", { name: "Daily", exact: true });
  await dailyButton.click();
  await expect(page).toHaveURL(/\/daily$/);
  const dailyKey = `slop:alpha3:game:daily:${await page.evaluate(() =>
    new Date().toISOString().slice(0, 10).replaceAll("-", ""),
  )}`;
  await expect.poll(() => saved(page, dailyKey)).not.toBeNull();
  const daily = await saved(page, dailyKey);
  const move = nextMove(daily);
  await selectAndPlace(page, move.index, move.row, move.col);
  const expectedDaily = placePiece(
    daily,
    move.index,
    move.row,
    move.col,
  )!.state;
  await expectSaved(page, expectedDaily, dailyKey);
  const classicButton = page
    .getByRole("navigation", {
      name: test.info().project.name.startsWith("phone")
        ? "Mobile navigation"
        : "Main navigation",
    })
    .getByRole("link", { name: "Classic", exact: true });
  await classicButton.click();
  await expect(page).toHaveURL(/\/$/);
  await expectSaved(page, classic);
  await dailyButton.click();
  await expectSaved(page, expectedDaily, dailyKey);
  expect(await saved(page)).toEqual(classic);
});

test("restart requires confirmation; cancelling keeps the current run", async ({
  page,
}) => {
  const initial = basicFixture();
  await loadFixture(page, initial);
  await selectAndPlace(page, 0, 0, 0);
  const played = placePiece(initial, 0, 0, 0)!.state;
  await page.getByRole("button", { name: "New game", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New game?", exact: true });
  await expect(dialog).toContainText("1-point run will be replaced");
  await dialog
    .getByRole("button", { name: "Keep this one going", exact: true })
    .click();
  await expectSaved(page, played);
  await page.getByRole("button", { name: "New game", exact: true }).click();
  await dialog
    .getByRole("button", { name: "Start a new game", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(score(page)).toHaveAttribute("data-score", "0");
  const restarted = await saved(page);
  expect(validateGameState(restarted)).toBe(true);
  expect(restarted.moves).toBe(0);
  expect(restarted.board.flat().every((value) => value === 0)).toBe(true);
  expect(restarted.seed).not.toBe(played.seed);
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem("slop:alpha3:stats")!).best,
      ),
    )
    .toBe(1);
});

test("line clear awards block, line and all-clear points and updates records", async ({
  page,
}) => {
  const initial = basicFixture();
  initial.board[0] = [0, 2, 2, 2, 2, 2, 2, 2];
  await loadFixture(page, initial);
  await selectAndPlace(page, 0, 0, 0);
  const expected = placePiece(initial, 0, 0, 0)!;
  expect(expected.points).toBe(111);
  await expect(page.locator(".clear-celebration strong")).toHaveCount(0);
  await expect(page.locator(".clear-fragments .clear-fragment")).toHaveCount(8);
  await expectSaved(page, expected.state);
  await expect(page.getByRole("gridcell", { name: /occupied$/ })).toHaveCount(
    0,
  );
  await expect(page.locator(".clear-celebration")).toContainText(
    "Clean sweep!",
  );
  await expect(page.locator(".combo-score strong")).toHaveText("×1");
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.parse(localStorage.getItem("slop:alpha3:stats")!),
      ),
    )
    .toEqual({ best: 111, games: 0, lines: 1, combo: 1 });
  await page.reload();
  await expectSaved(page, expected.state);
});

test("last legal move produces game over, final score and a working replay", async ({
  page,
}) => {
  const initial = basicFixture();
  initial.board = Array.from({ length: 8 }, (_, r) =>
    Array.from({ length: 8 }, (_, c) => ((r + c) % 2 ? 4 : 0)),
  );
  initial.board[0][1] = 0;
  initial.tray = [
    { id: "last-domino", shape: [[1, 1]], color: 2 },
    {
      id: "blocked-square-a",
      shape: [
        [1, 1],
        [1, 1],
      ],
      color: 3,
    },
    {
      id: "blocked-square-b",
      shape: [
        [1, 1],
        [1, 1],
      ],
      color: 5,
    },
  ];
  await loadFixture(page, initial);
  await selectAndPlace(page, 0, 0, 0);
  const expected = placePiece(initial, 0, 0, 0)!.state;
  expect(expected.over).toBe(true);
  await expectSaved(page, expected);
  await expect(
    page.getByRole("heading", { name: "That's a wrap." }),
  ).toBeVisible();
  await expect(page.locator(".game-over-inner > strong")).toContainText("2");
  await expect(pieceButton(page, 1)).toBeDisabled();
  await expect(pieceButton(page, 2)).toBeDisabled();
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem("slop:alpha3:stats")!).games,
      ),
    )
    .toBe(1);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "That's a wrap." }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Let's go again" }).click();
  await expect(
    page.getByRole("heading", { name: "That's a wrap." }),
  ).toHaveCount(0);
  await expect(score(page)).toHaveAttribute("data-score", "0");
  await expect(pieceButton(page)).toBeEnabled();
});

test("seeded challenge reproduces pieces across two deals and fresh sessions", async ({
  page,
  browser,
  baseURL,
}) => {
  const seed = 711;
  const key = `slop:alpha3:game:challenge:${seed}`;
  const initial = newGame(seed);
  const otherContext = await browser.newContext({
    baseURL,
    hasTouch: test.info().project.name.startsWith("phone"),
  });
  try {
    const other = await otherContext.newPage();
    await Promise.all([
      page.goto(`/challenge/${seed}`),
      other.goto(`/challenge/${seed}`),
    ]);
    let expected = initial;
    await expectSaved(page, expected, key);
    await expectSaved(other, expected, key);
    for (let turn = 0; turn < 6; turn++) {
      const move = nextMove(expected);
      await selectAndPlace(page, move.index, move.row, move.col);
      await selectAndPlace(other, move.index, move.row, move.col);
      expected = placePiece(expected, move.index, move.row, move.col)!.state;
      await expectSaved(page, expected, key);
      await expectSaved(other, expected, key);
    }
    expect(expected.round).toBeGreaterThanOrEqual(3);
    await page.reload();
    await expectSaved(page, expected, key);
    await page.getByRole("button", { name: "New game", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Replay the same seed" })
      .click();
    await expectSaved(page, initial, key);
  } finally {
    await otherContext.close();
  }
});

test("production service worker reloads offline and still saves playable moves", async ({
  page,
  context,
}) => {
  const initial = basicFixture();
  await loadFixture(page, initial);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // Prompt-mode workers need a subsequent navigation to control the document.
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
    .toBe(true);
  await selectAndPlace(page, 0, 1, 1);
  const first = placePiece(initial, 0, 1, 1)!.state;
  await expectSaved(page, first);
  await context.setOffline(true);
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("grid")).toBeVisible();
    await expectSaved(page, first);
    await selectAndPlace(page, 1, 3, 3);
    const second = placePiece(first, 1, 3, 3)!.state;
    await expectSaved(page, second);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expectSaved(page, second);
  } finally {
    await context.setOffline(false);
  }
});

test("phone widths keep the board, tray and dialogs inside the viewport", async ({
  page,
}) => {
  test.skip(
    !test.info().project.name.startsWith("phone"),
    "Responsive phone coverage",
  );
  await loadFixture(page);
  for (const width of [320, 375, 393]) {
    await page.setViewportSize({ width, height: 851 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
      `Page overflow at ${width}px`,
    ).toBeLessThanOrEqual(1);
    for (const locator of [
      page.getByRole("grid"),
      page.locator(".tray"),
      page.getByRole("navigation", { name: "Mobile navigation" }),
    ]) {
      const box = await locator.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
    }
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    const box = await page
      .getByRole("region", { name: "Settings", exact: true })
      .boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    await backToBoard(page);
  }
});

test("Daily replays its original seed overnight and selects today on reload", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-10-15T23:59:50Z") });
  await loadFixture(page);
  const dailyButton = page
    .getByRole("navigation", {
      name: test.info().project.name.startsWith("phone")
        ? "Mobile navigation"
        : "Main navigation",
    })
    .getByRole("link", {
      name: "Daily",
      exact: true,
    });
  await dailyButton.click();
  await expect(page).toHaveURL(/\/daily$/);
  await expect(page.locator(".game-topline")).toContainText(
    "Resets in 1 minute",
  );
  await expect(page.locator(".game-topline")).not.toContainText("00:00 UTC");
  const key = "slop:alpha3:game:daily:20261015";
  await expectSaved(page, newGame(20261015), key);
  await expect(page.locator(".game-topline")).not.toContainText("20261015");
  await page.clock.setSystemTime(new Date("2026-10-16T00:00:10Z"));
  await page.getByRole("button", { name: "New game", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Replay the same seed" })
    .click();
  await expectSaved(page, newGame(20261015), key);
  await page.reload();
  await expect(page.locator(".mode-label")).toHaveText("DAILY CHALLENGE");
  await expectSaved(page, newGame(20261016), "slop:alpha3:game:daily:20261016");
  expect(await saved(page, key)).toEqual(newGame(20261015));
});

test("leaving a challenge clears its URL and restores Classic after reload", async ({
  page,
  baseURL,
}) => {
  await page.goto("/challenge/711");
  await expect(page.locator(".mode-label")).toHaveText("FRIEND CHALLENGE");
  await page
    .getByRole("navigation", {
      name: test.info().project.name.startsWith("phone")
        ? "Mobile navigation"
        : "Main navigation",
    })
    .getByRole("link", { name: "Classic", exact: true })
    .click();
  await expect(page).toHaveURL(new URL("/", baseURL).href);
  await expect(page.locator(".mode-label")).toHaveText("CLASSIC");
  const classic = await saved(page);
  await page.reload();
  await expect(page.locator(".mode-label")).toHaveText("CLASSIC");
  await expectSaved(page, classic);
});

test("other pointers cannot commit a drag and Escape cancels it", async ({
  page,
}) => {
  test.skip(
    test.info().project.name.startsWith("phone"),
    "Physical mouse pointer ownership test",
  );
  const initial = basicFixture();
  await loadFixture(page, initial);
  await pieceButton(page, 2).scrollIntoViewIfNeeded();
  const source = await pieceButton(page, 2).boundingBox();
  const destination = await dragDestination(
    page,
    initial.tray[2]!,
    3,
    2,
    false,
  );
  await page.mouse.move(
    source!.x + source!.width / 2,
    source!.y + source!.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(destination.x, destination.y, { steps: 8 });
  await expect(page.locator(".floating-piece")).toHaveCount(1);
  await page.evaluate(() =>
    window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 99 })),
  );
  await expect(page.locator(".floating-piece")).toHaveCount(1);
  await expectSaved(page, initial);
  await page.keyboard.press("Escape");
  await expect(page.locator(".floating-piece")).toHaveCount(0);
  await page.mouse.up();
  await expectSaved(page, initial);
});

test("Daily starts empty, refills after three uses and reproduces moves after replay", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-10-15T12:00:00Z") });
  const seed = 20261015;
  const key = `slop:alpha3:game:daily:${seed}`;
  await page.addInitScript(() =>
    localStorage.setItem(
      "slop:alpha3:session",
      JSON.stringify({ mode: "daily", seed: 20261015 }),
    ),
  );
  await page.goto("/daily");
  const initial = newGame(seed);
  await expectSaved(page, initial, key);
  await expect(page.getByRole("gridcell", { name: /occupied$/ })).toHaveCount(
    0,
  );
  const moves: { index: number; row: number; col: number }[] = [];
  let expected = initial;
  for (let turn = 0; turn < 6; turn++) {
    const move = nextMove(expected);
    moves.push(move);
    await selectAndPlace(page, move.index, move.row, move.col);
    expected = placePiece(expected, move.index, move.row, move.col)!.state;
    await expectSaved(page, expected, key);
    if (turn === 2) {
      expect(expected.round).toBe(initial.round + 1);
      expect(expected.tray.every(Boolean)).toBe(true);
      expect(expected.over).toBe(false);
    }
  }
  const played = expected;
  await page.reload();
  await expectSaved(page, played, key);
  await page.getByRole("button", { name: "New game", exact: true }).click();
  await page
    .getByRole("button", { name: "Replay the same seed", exact: true })
    .click();
  await expectSaved(page, initial, key);
  expected = initial;
  for (const move of moves) {
    await selectAndPlace(page, move.index, move.row, move.col);
    expected = placePiece(expected, move.index, move.row, move.col)!.state;
    await expectSaved(page, expected, key);
  }
  expect(expected).toEqual(played);
});

test("enabled haptic preference calls the Vibration API and disabled preference does not", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const calls: (number | number[])[] = [];
    Object.assign(window, { __vibrationCalls: calls });
    Object.defineProperty(navigator, "vibrate", {
      configurable: true,
      value: (pattern: number | number[]) => {
        calls.push(pattern);
        return true;
      },
    });
  });
  const initial = basicFixture();
  initial.board[0] = [0, 2, 2, 2, 2, 2, 2, 2];
  await loadFixture(page, initial);
  await selectAndPlace(page, 1, 2, 2);
  await selectAndPlace(page, 0, 0, 0);
  const calls = () =>
    page.evaluate(
      () =>
        (window as unknown as { __vibrationCalls: (number | number[])[] })
          .__vibrationCalls,
    );
  await expect.poll(calls).toEqual([8, [15, 25, 25]]);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const feedback = page.getByRole("switch", { name: "Haptics", exact: true });
  await expect(feedback).toBeEnabled();
  await feedback.uncheck();
  await backToBoard(page);
  await selectAndPlace(page, 2, 4, 4);
  await expectSaved(
    page,
    placePiece(
      placePiece(placePiece(initial, 1, 2, 2)!.state, 0, 0, 0)!.state,
      2,
      4,
      4,
    )!.state,
  );
  expect(await calls()).toEqual([8, [15, 25, 25]]);
});

test("haptic preference is disabled and unchecked when vibration is unavailable", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "vibrate", {
      configurable: true,
      value: undefined,
    }),
  );
  await loadFixture(page);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const feedback = page.getByRole("switch", { name: "Haptics", exact: true });
  await expect(feedback).toBeDisabled();
  await expect(feedback).not.toBeChecked();
  await expect(
    page.getByRole("region", { name: "Settings", exact: true }),
  ).toContainText("Unavailable in this browser");
});

test("enabled sound schedules Web Audio notes for preview, placement and clears; muted moves do not", async ({
  page,
}) => {
  // Observe Web Audio API calls, not physical speaker output.
  await page.addInitScript(() => {
    const log: {
      frequency: number;
      start: number;
      stop: number;
      ramps: number[];
      connected: boolean;
    }[] = [];
    Object.assign(window, { __audioNotes: log });
    class MockAudioContext {
      state = "suspended";
      currentTime = 10;
      destination = {};
      resume() {
        this.state = "running";
        return Promise.resolve();
      }
      createOscillator() {
        const note = {
          frequency: 0,
          start: 0,
          stop: 0,
          ramps: [] as number[],
          connected: false,
        };
        log.push(note);
        return {
          type: "",
          frequency: {
            set value(hz: number) {
              note.frequency = hz;
            },
          },
          connect() {
            note.connected = true;
          },
          disconnect() {},
          start(time: number) {
            note.start = time;
          },
          stop(time: number) {
            note.stop = time;
          },
          onended: null,
        };
      }
      createGain() {
        const note = log.at(-1)!;
        return {
          gain: {
            setValueAtTime(value: number) {
              note.ramps.push(value);
            },
            linearRampToValueAtTime(value: number) {
              note.ramps.push(value);
            },
            exponentialRampToValueAtTime(value: number) {
              note.ramps.push(value);
            },
          },
          connect() {},
          disconnect() {},
        };
      }
    }
    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      value: MockAudioContext,
    });
  });
  const initial = basicFixture();
  initial.board[0] = [0, 2, 2, 2, 2, 2, 2, 2];
  await loadFixture(page, initial);
  const notes = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            __audioNotes: {
              frequency: number;
              start: number;
              stop: number;
              ramps: number[];
              connected: boolean;
            }[];
          }
        ).__audioNotes,
    );
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("switch", { name: /Little sounds/ }).check();
  await expect.poll(async () => (await notes()).length).toBe(1);
  await backToBoard(page);
  await selectAndPlace(page, 1, 2, 2);
  await expect.poll(async () => (await notes()).length).toBe(2);
  await selectAndPlace(page, 0, 0, 0);
  await expect.poll(async () => (await notes()).length).toBe(6);
  const scheduled = await notes();
  expect(scheduled[0].frequency).toBe(240);
  expect(scheduled[1].frequency).toBe(240);
  expect(scheduled.slice(2).map((note) => note.frequency)).toEqual([
    523.25, 659.25, 783.99, 1046.5,
  ]);
  for (const note of scheduled) {
    expect(note.start).toBeGreaterThanOrEqual(10.015);
    expect(note.stop - note.start).toBeCloseTo(0.2);
    expect(note.ramps).toEqual([0, 0.12, 0.001, 0]);
    expect(note.connected).toBe(true);
  }
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("switch", { name: /Little sounds/ }).uncheck();
  await backToBoard(page);
  await selectAndPlace(page, 2, 4, 4);
  await expectSaved(
    page,
    placePiece(
      placePiece(placePiece(initial, 1, 2, 2)!.state, 0, 0, 0)!.state,
      2,
      4,
      4,
    )!.state,
  );
  expect(await notes()).toHaveLength(6);
});

for (const direction of ["row", "column", "intersection"] as const) {
  test(`all eleven skins show ${direction} clear previews before placement and clear invalid previews`, async ({
    page,
    context,
  }) => {
    const initial = basicFixture();
    if (direction !== "column") initial.board[0] = [0, 2, 2, 2, 2, 2, 2, 2];
    if (direction !== "row")
      for (let row = 1; row < 8; row++) initial.board[row][0] = 3;
    await loadFixture(page, initial);
    const touch = test.info().project.name.startsWith("phone");
    const cdp = touch ? await context.newCDPSession(page) : null;
    const expectedCells = Array.from(
      { length: 64 },
      (_, index) => index,
    ).filter(
      (index) =>
        (direction !== "column" && Math.floor(index / 8) === 0) ||
        (direction !== "row" && index % 8 === 0),
    );
    for (const skin of skins) {
      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await page.getByRole("button", { name: skin.name, exact: true }).click();
      // The board reappears where the skin was clicked; a pointer resting over
      // it would hover a cell and replace the keyboard preview.
      if (!cdp) await page.mouse.move(0, 0);
      await backToBoard(page);
      await pieceButton(page).focus();
      await page.keyboard.press("Enter");
      await cell(page, 0, 0).focus();
      const assertPreview = async () => {
        await expect(page.locator(".line-preview")).toHaveCount(
          direction === "intersection" ? 15 : 8,
        );
        expect(
          await page
            .getByRole("gridcell")
            .evaluateAll((cells) =>
              cells.flatMap((el, index) =>
                el.classList.contains("line-preview") ? [index] : [],
              ),
            ),
        ).toEqual(expectedCells);
        const overlays = await page
          .locator(".line-preview")
          .evaluateAll((cells) =>
            cells.map((el) => {
              const style = getComputedStyle(el, "::before");
              return {
                content: style.content,
                background: style.backgroundColor,
                shadow: style.boxShadow,
                z: Number(style.zIndex),
                pointer: style.pointerEvents,
                opacity: style.opacity,
              };
            }),
          );
        for (const overlay of overlays) {
          expect(overlay.content).not.toBe("none");
          expect(overlay.background).not.toBe("rgba(0, 0, 0, 0)");
          expect(overlay.shadow).not.toBe("none");
          expect(overlay.z).toBeGreaterThanOrEqual(2);
          expect(overlay.pointer).toBe("none");
          expect(Number(overlay.opacity)).toBeGreaterThan(0);
        }
      };
      await assertPreview();
      // Keyboard navigation to an occupied square must not leave the previous line lit.
      await page.keyboard.press(
        direction === "column" ? "ArrowDown" : "ArrowRight",
      );
      await expect(page.locator(".line-preview")).toHaveCount(0);
      await page.keyboard.press("Escape");
      const source = await pieceButton(page).boundingBox();
      const start = {
        x: source!.x + source!.width / 2,
        y: source!.y + source!.height / 2,
      };
      const destination = await dragDestination(
        page,
        initial.tray[0]!,
        0,
        0,
        touch,
        start,
      );
      if (cdp) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ ...start, id: 1 }],
        });
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ ...destination, id: 1 }],
        });
      } else {
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(destination.x, destination.y, { steps: 8 });
      }
      await assertPreview();
      await expectSaved(page, initial);
      if (cdp)
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchCancel",
          touchPoints: [],
        });
      else {
        await page.keyboard.press("Escape");
        await page.mouse.up();
      }
      await expect(page.locator(".line-preview")).toHaveCount(0);
      await expectSaved(page, initial);
    }
    await cdp?.detach();
  });
}

test("score reels carry across digits, handle consecutive moves, and reset without exposing digit sheets", async ({
  page,
}) => {
  const initial = basicFixture();
  initial.score = 99;
  await loadFixture(page, initial);
  const assertReels = async (value: number) => {
    await expect(score(page)).toHaveAttribute("data-score", String(value));
    await expect(score(page)).toHaveAttribute("aria-label", `Score ${value}`);
    await expect(score(page)).toHaveAccessibleName(`Score ${value}`);
    await expect(score(page).locator(".score-reel")).toHaveCount(
      String(value).length,
    );
    expect(
      await score(page)
        .locator(".score-reel")
        .evaluateAll((reels) =>
          reels.map((el) => el.getAttribute("data-digit")).join(""),
        ),
    ).toBe(String(value));
    await expect(
      score(page).locator('.score-reel:not([aria-hidden="true"])'),
    ).toHaveCount(0);
    await expect
      .poll(() =>
        score(page)
          .locator(".score-reel")
          .evaluateAll((reels) =>
            reels
              .map((el) => {
                const strip = el.querySelector(".score-reel-strip")!;
                const height = el.getBoundingClientRect().height;
                const position =
                  -new DOMMatrixReadOnly(getComputedStyle(strip).transform)
                    .m42 / height;
                return (
                  Math.abs(position - Math.round(position)) < 0.01 &&
                  Math.round(position) % 10 ===
                    Number(el.getAttribute("data-digit"))
                );
              })
              .every(Boolean),
          ),
      )
      .toBe(true);
  };
  await assertReels(99);
  await selectAndPlace(page, 0, 0, 0);
  await expect(score(page)).toHaveAttribute("data-score", "100");
  await selectAndPlace(page, 1, 2, 2);
  await assertReels(102);
  await page.getByRole("button", { name: "New game", exact: true }).click();
  await page
    .getByRole("button", { name: "Start a new game", exact: true })
    .click();
  await assertReels(0);
});

test("reduced motion snaps score reels to the new digits without a transition", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const initial = basicFixture();
  initial.score = 99;
  await loadFixture(page, initial);
  await selectAndPlace(page, 0, 0, 0);
  await expect(score(page)).toHaveAccessibleName("Score 100");
  const reels = await score(page)
    .locator(".score-reel")
    .evaluateAll((elements) =>
      elements.map((el) => {
        const style = getComputedStyle(el.querySelector(".score-reel-strip")!);
        return {
          duration: style.transitionDuration,
          position:
            -new DOMMatrixReadOnly(style.transform).m42 /
            el.getBoundingClientRect().height,
        };
      }),
    );
  expect(reels.map(({ duration }) => duration)).toEqual(["0s", "0s", "0s"]);
  expect(reels.map(({ position }) => Math.round(position) || 0)).toEqual([
    1, 0, 0,
  ]);
});

test("Daily explains the next UTC reset in hours and minutes without board seed metadata", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-10-16T22:30:00Z"));
  await page.goto("/");
  const navigation = page.getByRole("navigation", {
    name: test.info().project.name.startsWith("phone")
      ? "Mobile navigation"
      : "Main navigation",
  });
  const topline = page.locator(".game-topline");
  await navigation.getByRole("link", { name: "Daily", exact: true }).click();
  await expect(topline).toContainText("Resets in 2 hours");
  await navigation.getByRole("link", { name: "Classic", exact: true }).click();
  await expect(topline).not.toContainText("Resets in");
  await page.clock.setFixedTime(new Date("2026-10-16T23:41:00Z"));
  await navigation.getByRole("link", { name: "Daily", exact: true }).click();
  await expect(topline).toContainText("Resets in 19 minutes");
  await expectSaved(page, newGame(20261016), "slop:alpha3:game:daily:20261016");
  await expect(page.locator(".game-topline")).not.toContainText(
    /20261016|UTC|ranked|submit/i,
  );
});
