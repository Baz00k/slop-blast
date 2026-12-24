import type { Page } from "@playwright/test";
import {
  newGame,
  placePiece,
  validateGameState,
  type GameState,
  type Piece,
} from "../src/game/engine";
import { DRAG_GAIN, dragLift } from "../src/interaction";
import { skins } from "../src/skins";
import { classicKey, navigation, nextMove } from "./support/game";
import { expect, test } from "./support/test";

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

test(
  "click/tap selection places the chosen piece and survives reload",
  { tag: "@phone" },
  async ({ page }) => {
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
  },
);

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

test(
  "real touchscreen drag previews and commits without scrolling",
  { tag: "@phone-only" },
  async ({ page, context }) => {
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
  },
);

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

test("theme, skin and sound/haptic preferences persist", async ({ page }) => {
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
  await expect(settings.locator(".skin-option")).toHaveCount(skins.length);
  await settings.getByRole("button", { name: "Leather", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-skin", "leather");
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

test(
  "daily mode preserves Classic and resumes its own progress",
  { tag: "@phone" },
  async ({ page }) => {
    const initial = basicFixture();
    await loadFixture(page, initial);
    await selectAndPlace(page, 0, 0, 0);
    const classic = placePiece(initial, 0, 0, 0)!.state;
    const dailyButton = navigation(page).getByRole("link", {
      name: "Daily",
      exact: true,
    });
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
    const classicButton = navigation(page).getByRole("link", {
      name: "Classic",
      exact: true,
    });
    await classicButton.click();
    await expect(page).toHaveURL(/\/$/);
    await expectSaved(page, classic);
    await dailyButton.click();
    await expectSaved(page, expectedDaily, dailyKey);
    expect(await saved(page)).toEqual(classic);
  },
);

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

test("Daily replays its original seed overnight and selects today on reload", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-10-15T23:59:50Z") });
  await loadFixture(page);
  const dailyButton = navigation(page).getByRole("link", {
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
  await navigation(page)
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

test("sounds play for the preview, placements and clears until muted", async ({
  page,
}) => {
  // The envelope and timing of each note are covered in src/audio.test.ts.
  await page.addInitScript(() => {
    const notes: number[] = [];
    Object.assign(window, { __notes: notes });
    const parameter = {
      setValueAtTime() {},
      linearRampToValueAtTime() {},
      exponentialRampToValueAtTime() {},
    };
    const node = { connect() {}, disconnect() {}, start() {}, stop() {} };
    class MockAudioContext {
      state = "running";
      currentTime = 10;
      destination = {};
      createOscillator() {
        const frequency = {
          set value(hz: number) {
            notes.push(hz);
          },
        };
        return { ...node, frequency };
      }
      createGain() {
        return { ...node, gain: parameter };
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
    page.evaluate(() => (window as unknown as { __notes: number[] }).__notes);
  const placement = 240;
  const clear = [523.25, 659.25, 783.99, 1046.5];
  const settings = page.getByRole("link", { name: "Settings", exact: true });
  const sound = page.getByRole("switch", { name: /Little sounds/ });
  await settings.click();
  await sound.check();
  await expect.poll(notes).toEqual([placement]);
  await backToBoard(page);
  await selectAndPlace(page, 1, 2, 2);
  await expect.poll(notes).toEqual([placement, placement]);
  await selectAndPlace(page, 0, 0, 0);
  await expect.poll(notes).toEqual([placement, placement, ...clear]);
  await settings.click();
  await sound.uncheck();
  await backToBoard(page);
  await selectAndPlace(page, 2, 4, 4);
  await expect.poll(async () => (await saved(page)).moves).toBe(3);
  expect(await notes()).toHaveLength(6);
});

test(
  "line clear previews match every skin and disappear on an invalid spot",
  { tag: "@phone" },
  async ({ page, context }) => {
    const initial = basicFixture();
    initial.board[0] = [0, 2, 2, 2, 2, 2, 2, 2];
    for (let row = 1; row < 8; row++) initial.board[row][0] = 3;
    await loadFixture(page, initial);
    const previews = page.locator(".line-preview");
    await pieceButton(page).focus();
    await page.keyboard.press("Enter");
    await cell(page, 0, 0).focus();
    await expect(previews).toHaveCount(15);
    for (const skin of skins) {
      const overlays = await previews.evaluateAll((cells, skin) => {
        document.documentElement.dataset.skin = skin;
        return cells.map((element) => {
          const style = getComputedStyle(element, "::before");
          return {
            shown: style.content !== "none" && Number(style.opacity) > 0,
            filled: style.backgroundColor !== "rgba(0, 0, 0, 0)",
            outlined: style.boxShadow !== "none",
            above: Number(style.zIndex) >= 2,
            pointer: style.pointerEvents,
          };
        });
      }, skin.id);
      for (const overlay of overlays)
        expect(overlay, skin.name).toEqual({
          shown: true,
          filled: true,
          outlined: true,
          above: true,
          pointer: "none",
        });
    }
    // Moving to an occupied square must not leave the previous line lit.
    await page.keyboard.press("ArrowRight");
    await expect(previews).toHaveCount(0);
    await page.keyboard.press("Escape");

    const touch = test.info().project.name.startsWith("phone");
    const source = (await pieceButton(page).boundingBox())!;
    const start = {
      x: source.x + source.width / 2,
      y: source.y + source.height / 2,
    };
    const destination = await dragDestination(
      page,
      initial.tray[0]!,
      0,
      0,
      touch,
      start,
    );
    if (touch) {
      const cdp = await context.newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ ...start, id: 1 }],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ ...destination, id: 1 }],
      });
      await expect(previews).toHaveCount(15);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchCancel",
        touchPoints: [],
      });
    } else {
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(destination.x, destination.y, { steps: 8 });
      await expect(previews).toHaveCount(15);
      await page.keyboard.press("Escape");
      await page.mouse.up();
    }
    await expect(previews).toHaveCount(0);
    await expectSaved(page, initial);
  },
);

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
