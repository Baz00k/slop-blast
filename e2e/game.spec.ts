import { expect, test, type Page } from '@playwright/test';
import { canPlace, newGame, placePiece, validateGameState, type GameState, type Piece } from '../src/game/engine';

const classicKey = 'slop:game:classic';
const pieceButton = (page: Page, index = 0) => page.getByRole('button', { name: new RegExp(`^Piece ${index + 1},`) });
const cell = (page: Page, row: number, col: number) => page.getByRole('gridcell', { name: new RegExp(`^Row ${row + 1}, column ${col + 1},`) });
const score = (page: Page) => page.locator('.current-score strong');

function basicFixture(): GameState {
  const state = newGame(12345);
  state.tray = [
    { id: 'test-single', shape: [[1]], color: 1 },
    { id: 'test-domino', shape: [[1, 1]], color: 2 },
    { id: 'test-square', shape: [[1, 1], [1, 1]], color: 3 },
  ];
  return state;
}

async function loadFixture(page: Page, state = basicFixture()) {
  expect(validateGameState(state), 'Injected fixture must satisfy the persisted-state guard').toBe(true);
  await page.addInitScript(({ state, key }) => {
    // Do not reset the save on reload: persistence tests must read what the app wrote.
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(state));
  }, { state, key: classicKey });
  await page.goto('/');
  await expect(page.getByRole('grid')).toBeVisible();
  await expectSaved(page, state);
}

async function saved(page: Page, key = classicKey): Promise<GameState> {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), key);
}

async function expectSaved(page: Page, state: GameState, key = classicKey) {
  await expect.poll(() => saved(page, key)).toEqual(state);
  await expect(score(page)).toHaveText(state.score.toLocaleString('en-US'));
}

async function selectAndPlace(page: Page, index: number, row: number, col: number) {
  if (test.info().project.name.startsWith('phone')) {
    await pieceButton(page, index).tap();
    await expect(pieceButton(page, index)).toHaveAttribute('aria-pressed', 'true');
    await cell(page, row, col).tap();
  } else {
    await pieceButton(page, index).click();
    await expect(pieceButton(page, index)).toHaveAttribute('aria-pressed', 'true');
    await cell(page, row, col).click();
  }
}

function nextMove(state: GameState) {
  for (let index = 0; index < 3; index++) {
    const piece = state.tray[index];
    if (!piece) continue;
    for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) {
      if (canPlace(state.board, piece, row, col)) return { index, row, col };
    }
  }
  throw new Error('Test seed unexpectedly has no legal move');
}

async function dragDestination(page: Page, piece: Piece, row: number, col: number, touch: boolean) {
  const board = await page.getByRole('grid').boundingBox();
  if (!board) throw new Error('Board not visible');
  const unit = (board.width - 16) / 8;
  // Pointer is centered on the piece, with the app's explicit finger/mouse lift.
  return {
    x: board.x + 8 + (col + piece.shape[0].length / 2) * unit,
    y: board.y + 8 + (row + piece.shape.length / 2) * unit + (touch ? 82 : 18),
  };
}

test('click/tap selection places the chosen piece and survives reload', async ({ page }) => {
  const initial = basicFixture();
  await loadFixture(page, initial);
  await selectAndPlace(page, 1, 2, 3);
  const expected = placePiece(initial, 1, 2, 3)!.state;
  await expectSaved(page, expected);
  await expect(cell(page, 2, 3)).toHaveAccessibleName('Row 3, column 4, occupied');
  await expect(cell(page, 2, 4)).toHaveAccessibleName('Row 3, column 5, occupied');
  await expect(page.getByRole('button', { name: 'Piece 2 used', exact: true })).toBeDisabled();
  await page.reload();
  await expectSaved(page, expected);
  await expect(page.getByRole('gridcell', { name: /occupied$/ })).toHaveCount(2);
});

test('invalid placement leaves the save and score unchanged', async ({ page }) => {
  const initial = basicFixture();
  initial.board[0][0] = 4;
  await loadFixture(page, initial);
  await selectAndPlace(page, 1, 0, 0);
  await expect(page.getByRole('status').filter({ hasText: 'A little more room needed.' })).toBeVisible();
  await expectSaved(page, initial);
  await expect(pieceButton(page, 1)).toBeEnabled();
  await cell(page, 0, 1).click();
  await expectSaved(page, placePiece(initial, 1, 0, 1)!.state);
});

test('real mouse drag previews and commits exactly one placement', async ({ page }) => {
  test.skip(test.info().project.name.startsWith('phone'), 'Mouse coverage belongs to the desktop project');
  const initial = basicFixture();
  await loadFixture(page, initial);
  await pieceButton(page, 2).scrollIntoViewIfNeeded();
  const source = await pieceButton(page, 2).boundingBox();
  if (!source) throw new Error('Tray piece not visible');
  const destination = await dragDestination(page, initial.tray[2]!, 3, 2, false);
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(destination.x, destination.y, { steps: 12 });
  await expect(page.getByRole('gridcell', { selected: true })).toHaveCount(4);
  await page.mouse.up();
  await expectSaved(page, placePiece(initial, 2, 3, 2)!.state);
  await expect(page.locator('.floating-piece')).toHaveCount(0);
});

test('real touchscreen drag previews and commits without scrolling', async ({ page, context }) => {
  test.skip(!test.info().project.name.startsWith('phone'), 'CDP touch coverage belongs to the phone project');
  const initial = basicFixture();
  await loadFixture(page, initial);
  await pieceButton(page, 2).scrollIntoViewIfNeeded();
  const source = await pieceButton(page, 2).boundingBox();
  if (!source) throw new Error('Tray piece not visible');
  const destination = await dragDestination(page, initial.tray[2]!, 3, 2, true);
  const start = { x: source.x + source.width / 2, y: source.y + source.height / 2 };
  const scrollY = await page.evaluate(() => window.scrollY);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...start, id: 1 }] });
  for (let step = 1; step <= 12; step++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: start.x + (destination.x - start.x) * step / 12, y: start.y + (destination.y - start.y) * step / 12, id: 1 }],
    });
  }
  await expect(page.getByRole('gridcell', { selected: true })).toHaveCount(4);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expectSaved(page, placePiece(initial, 2, 3, 2)!.state);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
  await expect(page.locator('.floating-piece')).toHaveCount(0);
  await cdp.detach();
});

test('keyboard selects, navigates and places; Escape deselects', async ({ page }) => {
  const initial = basicFixture();
  await loadFixture(page, initial);
  await pieceButton(page, 0).focus();
  await page.keyboard.press('Enter');
  await expect(pieceButton(page, 0)).toHaveAttribute('aria-pressed', 'true');
  await cell(page, 0, 0).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await expect(cell(page, 1, 1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expectSaved(page, placePiece(initial, 0, 1, 1)!.state);
  await pieceButton(page, 1).focus();
  await page.keyboard.press('Enter');
  await cell(page, 0, 0).focus();
  await page.keyboard.press('Escape');
  await expect(pieceButton(page, 1)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('gridcell', { selected: true })).toHaveCount(0);
});

test('help traps focus, closes with Escape, and restores the opener', async ({ page }) => {
  await loadFixture(page);
  const opener = page.getByRole('button', { name: 'How to play', exact: true });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'A little guide to a good time.' });
  const close = dialog.getByRole('button', { name: 'Close dialog' });
  const play = dialog.getByRole('button', { name: "Got it. Let's play" });
  await expect(dialog).toBeVisible();
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(play).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await play.click();
  await expect(dialog).toHaveCount(0);
});

test('all skins and sound/haptic preferences persist', async ({ page }) => {
  await loadFixture(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Make it feel like you.' });
  for (const [name, theme] of [['Bloom', 'bloom'], ['Midnight', 'mono'], ['Arcade', 'classic'], ['Bloom', 'bloom']]) {
    await dialog.getByRole('button', { name: new RegExp(`^${name}`) }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  }
  await dialog.getByRole('checkbox', { name: /Little sounds/ }).check();
  await dialog.getByRole('checkbox', { name: /A little feedback/ }).uncheck();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'bloom');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: /Little sounds/ })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: /A little feedback/ })).not.toBeChecked();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('slop:settings')!))).toEqual({ theme: 'bloom', sound: true, haptics: false });
});

test('daily mode preserves Classic and resumes its own progress', async ({ page }) => {
  const initial = basicFixture();
  await loadFixture(page, initial);
  await selectAndPlace(page, 0, 0, 0);
  const classic = placePiece(initial, 0, 0, 0)!.state;
  const dailyButton = test.info().project.name.startsWith('phone')
    ? page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('button', { name: 'Daily', exact: true })
    : page.getByRole('navigation', { name: 'Game modes' }).getByRole('button', { name: 'Daily puzzle', exact: true });
  await dailyButton.click();
  await page.getByRole('dialog').getByRole('button', { name: "Play today's puzzle" }).click();
  const dailyKey = await page.evaluate(() => Object.keys(localStorage).find(key => key.startsWith('slop:game:daily:'))!);
  const daily = await saved(page, dailyKey);
  const move = nextMove(daily);
  await selectAndPlace(page, move.index, move.row, move.col);
  const expectedDaily = placePiece(daily, move.index, move.row, move.col)!.state;
  await expectSaved(page, expectedDaily, dailyKey);
  const classicButton = page.getByRole('navigation', { name: test.info().project.name.startsWith('phone') ? 'Mobile navigation' : 'Game modes' }).getByRole('button', { name: 'Classic', exact: true });
  await classicButton.click();
  await expectSaved(page, classic);
  await dailyButton.click();
  await page.getByRole('dialog').getByRole('button', { name: "Play today's puzzle" }).click();
  await expectSaved(page, expectedDaily, dailyKey);
  expect(await saved(page)).toEqual(classic);
});

test('restart requires confirmation; cancelling keeps the current run', async ({ page }) => {
  const initial = basicFixture();
  await loadFixture(page, initial);
  await selectAndPlace(page, 0, 0, 0);
  const played = placePiece(initial, 0, 0, 0)!.state;
  await page.getByRole('button', { name: 'New game', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'A fresh canvas?' });
  await expect(dialog).toContainText('1-point run will be replaced');
  await dialog.getByRole('button', { name: 'Keep this one going' }).click();
  await expectSaved(page, played);
  await page.getByRole('button', { name: 'New game', exact: true }).click();
  await dialog.getByRole('button', { name: 'Start a new game', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(score(page)).toHaveText('0');
  const restarted = await saved(page);
  expect(validateGameState(restarted)).toBe(true);
  expect(restarted.moves).toBe(0);
  expect(restarted.board.flat().every(value => value === 0)).toBe(true);
  expect(restarted.seed).not.toBe(played.seed);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('slop:stats')!).best)).toBe(1);
});

test('line clear awards block, line and all-clear points and updates records', async ({ page }) => {
  const initial = basicFixture();
  initial.board[0] = [0, 2, 2, 2, 2, 2, 2, 2];
  await loadFixture(page, initial);
  await selectAndPlace(page, 0, 0, 0);
  const expected = placePiece(initial, 0, 0, 0)!;
  expect(expected.points).toBe(111);
  await expectSaved(page, expected.state);
  await expect(page.getByRole('gridcell', { name: /occupied$/ })).toHaveCount(0);
  await expect(page.locator('.clear-celebration')).toContainText('Clean sweep!');
  await expect(page.locator('.combo-score strong')).toHaveText('×1');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('slop:stats')!))).toEqual({ best: 111, games: 0, lines: 1, combo: 1 });
  await page.reload();
  await expectSaved(page, expected.state);
});

test('last legal move produces game over, final score and a working replay', async ({ page }) => {
  const initial = basicFixture();
  initial.board = Array.from({ length: 8 }, (_, r) => Array.from({ length: 8 }, (_, c) => (r + c) % 2 ? 4 : 0));
  initial.board[0][1] = 0;
  initial.tray = [
    { id: 'last-domino', shape: [[1, 1]], color: 2 },
    { id: 'blocked-square-a', shape: [[1, 1], [1, 1]], color: 3 },
    { id: 'blocked-square-b', shape: [[1, 1], [1, 1]], color: 5 },
  ];
  await loadFixture(page, initial);
  await selectAndPlace(page, 0, 0, 0);
  const expected = placePiece(initial, 0, 0, 0)!.state;
  expect(expected.over).toBe(true);
  await expectSaved(page, expected);
  await expect(page.getByRole('heading', { name: "That's a wrap." })).toBeVisible();
  await expect(page.locator('.game-over-inner > strong')).toContainText('2');
  await expect(pieceButton(page, 1)).toBeDisabled();
  await expect(pieceButton(page, 2)).toBeDisabled();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('slop:stats')!).games)).toBe(1);
  await page.reload();
  await expect(page.getByRole('heading', { name: "That's a wrap." })).toBeVisible();
  await page.getByRole('button', { name: "Let's go again" }).click();
  await expect(page.getByRole('heading', { name: "That's a wrap." })).toHaveCount(0);
  await expect(score(page)).toHaveText('0');
  await expect(pieceButton(page)).toBeEnabled();
});

test('seeded challenge reproduces pieces across two deals and fresh sessions', async ({ page, browser }) => {
  const seed = 711;
  const key = `slop:game:challenge:${seed}`;
  const initial = newGame(seed);
  const otherContext = await browser.newContext({ baseURL: 'http://127.0.0.1:4173', hasTouch: test.info().project.name.startsWith('phone') });
  try {
    const other = await otherContext.newPage();
    await Promise.all([page.goto(`/?seed=${seed}`), other.goto(`/?seed=${seed}`)]);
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
    await page.getByRole('button', { name: 'New game', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Replay the same puzzle' }).click();
    await expectSaved(page, initial, key);
  } finally {
    await otherContext.close();
  }
});

test('production service worker reloads offline and still saves playable moves', async ({ page, context }) => {
  const initial = basicFixture();
  await loadFixture(page, initial);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  // Prompt-mode workers need a subsequent navigation to control the document.
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await selectAndPlace(page, 0, 1, 1);
  const first = placePiece(initial, 0, 1, 1)!.state;
  await expectSaved(page, first);
  await context.setOffline(true);
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('grid')).toBeVisible();
    await expectSaved(page, first);
    await selectAndPlace(page, 1, 3, 3);
    const second = placePiece(first, 1, 3, 3)!.state;
    await expectSaved(page, second);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expectSaved(page, second);
  } finally {
    await context.setOffline(false);
  }
});

test('phone widths keep the board, tray and dialogs inside the viewport', async ({ page }) => {
  test.skip(!test.info().project.name.startsWith('phone'), 'Responsive phone coverage');
  await loadFixture(page);
  for (const width of [320, 375, 393]) {
    await page.setViewportSize({ width, height: 851 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `Page overflow at ${width}px`).toBeLessThanOrEqual(1);
    for (const locator of [page.getByRole('grid'), page.locator('.tray'), page.getByRole('navigation', { name: 'Mobile navigation' })]) {
      const box = await locator.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
    }
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const box = await page.getByRole('dialog').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    await page.getByRole('button', { name: 'Close dialog' }).click();
  }
});

test('Daily survives reload and replays its original seed after UTC midnight', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-15T23:59:50Z') });
  await loadFixture(page);
  const dailyButton = page.getByRole('navigation', { name: test.info().project.name.startsWith('phone') ? 'Mobile navigation' : 'Game modes' }).getByRole('button', { name: test.info().project.name.startsWith('phone') ? 'Daily' : 'Daily puzzle', exact: true });
  await dailyButton.click();
  await page.getByRole('dialog').getByRole('button', { name: "Play today's puzzle" }).click();
  const key = 'slop:game:daily:20261015';
  await expectSaved(page, newGame(20261015), key);
  await page.clock.setSystemTime(new Date('2026-10-16T00:00:10Z'));
  await page.getByRole('button', { name: 'New game', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Replay the same puzzle' }).click();
  await expectSaved(page, newGame(20261015), key);
  await page.reload();
  await expect(page.locator('.mode-label')).toHaveText('DAILY PUZZLE');
  await expectSaved(page, newGame(20261015), key);
});

test('leaving a challenge clears its URL and restores Classic after reload', async ({ page }) => {
  await page.goto('/?seed=711');
  await expect(page.locator('.mode-label')).toHaveText('FRIEND CHALLENGE');
  await page.getByRole('navigation', { name: test.info().project.name.startsWith('phone') ? 'Mobile navigation' : 'Game modes' }).getByRole('button', { name: 'Classic', exact: true }).click();
  await expect(page).toHaveURL('http://127.0.0.1:4173/');
  await expect(page.locator('.mode-label')).toHaveText('CLASSIC');
  const classic = await saved(page);
  await page.reload();
  await expect(page.locator('.mode-label')).toHaveText('CLASSIC');
  await expectSaved(page, classic);
});

test('other pointers cannot commit a drag and Escape cancels it', async ({ page }) => {
  test.skip(test.info().project.name.startsWith('phone'), 'Physical mouse pointer ownership test');
  const initial = basicFixture();
  await loadFixture(page, initial);
  await pieceButton(page, 2).scrollIntoViewIfNeeded();
  const source = await pieceButton(page, 2).boundingBox();
  const destination = await dragDestination(page, initial.tray[2]!, 3, 2, false);
  await page.mouse.move(source!.x + source!.width / 2, source!.y + source!.height / 2);
  await page.mouse.down();
  await page.mouse.move(destination.x, destination.y, { steps: 8 });
  await expect(page.locator('.floating-piece')).toHaveCount(1);
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 99 })));
  await expect(page.locator('.floating-piece')).toHaveCount(1);
  await expectSaved(page, initial);
  await page.keyboard.press('Escape');
  await expect(page.locator('.floating-piece')).toHaveCount(0);
  await page.mouse.up();
  await expectSaved(page, initial);
});
