import { expect, test } from '@playwright/test';
import { newGame, placePiece } from '../src/game/engine';

test('all-clear cycles block skin and manual skins preserve the entire run', async ({ page }) => {
  const initial = newGame(22);
  initial.board[0] = [0, 2, 2, 2, 2, 2, 2, 2];
  initial.tray[0] = { id: 'clear', shape: [[1]], color: 1 };
  await page.addInitScript(state => localStorage.setItem('slop:game:classic', JSON.stringify(state)), initial);
  await page.goto('/');
  const first = page.getByRole('button', { name: /^Piece 1,/ });
  await first.click();
  await page.getByRole('gridcell', { name: 'Row 1, column 1, empty', exact: true }).click();
  const expected = placePiece(initial, 0, 0, 0)!.state;
  await expect(page.locator('html')).toHaveAttribute('data-skin', 'jelly');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  for (const [name, skin] of [['Candy', 'candy'], ['Pixels', 'pixel'], ['Gems', 'gem']]) {
    await page.getByRole('dialog').getByRole('button', { name, exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('slop:game:classic')!))).toEqual(expected);
  }
  await page.getByRole('checkbox', { name: /Fresh look on a clean sweep/ }).uncheck();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-skin', 'gem');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('slop:appearance')!))).toEqual({ skin: 'gem', autoSkins: false });
});

test('font failure never hides the game and modal text', async ({ page }) => {
  await page.route('**/*.woff2', route => route.abort());
  await page.goto('/');
  if (test.info().project.name.startsWith('phone')) {
    await expect(page.getByRole('heading', { name: 'Slop Blast', exact: true })).toBeVisible();
    expect((await page.locator('.current-score strong').boundingBox())!.height).toBeGreaterThan(15);
  } else await expect(page.getByRole('heading', { name: 'Make a little room.' })).toBeVisible();
  await page.getByRole('button', { name: 'How to play', exact: true }).click();
  const title = page.getByRole('heading', { name: 'A little guide to a good time.' });
  await expect(title).toBeVisible();
  expect((await title.boundingBox())!.height).toBeGreaterThan(15);
  await expect(page.getByRole('button', { name: "Got it. Let's play" })).toBeVisible();
});

test('exports a valid portable backup and requires confirmation before restoring', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export saves', exact: true }).click();
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  const buffers = [];
  for await (const chunk of stream!) buffers.push(chunk);
  const text = Buffer.concat(buffers).toString();
  const backup = JSON.parse(text);
  expect(backup.format).toBe('slop-blast-backup');
  expect(backup.entries['slop:game:classic']).toBeTruthy();
  await page.getByLabel('Import save file').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await expect(page.getByRole('dialog', { name: 'Restore your saved games?' })).toBeVisible();
  await page.getByRole('button', { name: 'Keep current saves', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Make it feel like you.' })).toBeVisible();
});

test('phone game and touch controls fit above navigation, including short viewports', async ({ page }) => {
  test.skip(!test.info().project.name.startsWith('phone'));
  await page.goto('/');
  for (const [width, height] of [[320, 568], [375, 667], [431, 725], [390, 844]]) {
    await page.setViewportSize({ width, height });
    const board = await page.getByRole('grid').boundingBox();
    const tray = await page.locator('.tray').boundingBox();
    const toolbar = await page.locator('.game-toolbar').boundingBox();
    const nav = await page.getByRole('navigation', { name: 'Mobile navigation' }).boundingBox();
    expect(Math.abs(board!.width - board!.height)).toBeLessThan(1);
    expect(tray!.y).toBeGreaterThanOrEqual(board!.y + board!.height - 1);
    expect(toolbar!.y + toolbar!.height, `Toolbar hidden at ${width}x${height}`).toBeLessThanOrEqual(nav!.y + 1);
    for (const selector of ['.current-score strong', '.mode-label']) expect((await page.locator(selector).boundingBox())!.height).toBeGreaterThan(8);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const sizes = await page.locator('.modal').evaluate(el => ({ client: el.clientWidth, scroll: el.scrollWidth }));
    expect(sizes.scroll, `Settings content overflows at ${width}px`).toBeLessThanOrEqual(sizes.client);
    await page.getByRole('button', { name: 'Close dialog', exact: true }).click();
  }
});
