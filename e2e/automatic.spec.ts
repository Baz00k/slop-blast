import { randomUUID } from "node:crypto";
import type { Page, Request, Route } from "@playwright/test";
import {
  RULES_VERSION,
  newGame,
  placePiece,
  type GameState,
} from "../src/game/engine";
import { MAX_PROGRESS_MOVES } from "../src/game/progress";
import type {
  AccountRecords,
  CloudSave,
  PlayCheckpoint,
  LeaderboardEntry,
  PasskeyEntry,
  ReplayMove,
  SaveSnapshot,
  SocialSession,
} from "../src/social-types";
import { dailySeed } from "../src/storage";
import {
  copyPasskeys,
  createPasskeyProvider,
  mutate,
  newAuthenticator,
  read,
  register,
  success,
  test,
  username,
  type Actor,
  type AuthResult,
} from "./support/account";
import { classicKey, navigation, nextMove, quickGame } from "./support/game";
import { expect } from "./support/test";

/** Leaving the page flushes queued saves without waiting for the autosave delay. */
async function flushSaves(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
}

/** Saving can take several rounds, so keep flushing until the server agrees. */
async function syncUntil(page: Page, check: () => Promise<void>) {
  await expect(async () => {
    await flushSaves(page);
    await check();
  }).toPass({ timeout: 20_000, intervals: [100, 250, 500] });
}

async function localGame(
  page: Page,
  key = classicKey,
): Promise<GameState | null> {
  return page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
    key,
  );
}

async function openGame(actor: Actor, game: GameState) {
  // Only guest game data is seeded. Authentication still comes exclusively
  // from genuine verified WebAuthn ceremonies and the server's cookies.
  await actor.page.evaluate(
    ({ key, game }) => localStorage.setItem(key, JSON.stringify(game)),
    {
      key: classicKey,
      game,
    },
  );
  await actor.page.goto("/");
  await expect(actor.page.getByRole("grid")).toBeVisible();
  await expect.poll(() => localGame(actor.page)).toEqual(game);
}

async function playGameMove(
  page: Page,
  before: GameState,
  move = nextMove(before),
  key = classicKey,
) {
  const piece = page.getByRole("button", {
    name: new RegExp(`^Piece ${move.index + 1},`),
  });
  await piece.click();
  await expect(piece).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("gridcell", {
      // Sparse pieces can legally anchor over an occupied cell when their
      // top-left shape cell is empty; only filled shape cells must fit.
      name: `Row ${move.row + 1}, column ${move.col + 1}, ${before.board[move.row][move.col] ? "occupied" : "empty"}`,
      exact: true,
    })
    .click();
  const next = placePiece(before, move.index, move.row, move.col)!.state;
  await expect.poll(() => localGame(page, key)).toEqual(next);
  await expect(page.locator(".current-score strong")).toHaveAccessibleName(
    `Score ${next.score}`,
  );
  return next;
}

async function playMoves(
  page: Page,
  game: GameState,
  moves: ReplayMove[],
  key = classicKey,
) {
  for (const move of moves) game = await playGameMove(page, game, move, key);
  return game;
}

async function assertNoStoredSecrets(actor: Actor) {
  const session = success(await read<SocialSession>(actor, "session"));
  const stored = await actor.page.evaluate(() =>
    JSON.stringify({
      local: Object.fromEntries(Object.entries(localStorage)),
      session: Object.fromEntries(Object.entries(sessionStorage)),
    }),
  );
  expect(stored).not.toContain(session.csrfToken);
  const cookies = await actor.context.cookies();
  const authCookies = cookies.filter((cookie) => cookie.httpOnly);
  expect(authCookies.length).toBeGreaterThan(0);
  for (const cookie of authCookies) expect(stored).not.toContain(cookie.value);
  const cacheEntries = await actor.page.evaluate(async () => {
    const entries: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      entries.push(...(await cache.keys()).map((request) => request.url));
    }
    return entries;
  });
  expect(
    cacheEntries.filter((url) =>
      new URL(url).pathname.startsWith("/api/social/"),
    ),
  ).toEqual([]);
}

// Account is only a passkey/save page. Friends and rankings live on their own
// pages, so there is intentionally no accountView/tab helper.
function accountPage(actor: Actor) {
  return actor.page.getByRole("region", { name: "Account", exact: true });
}

async function openAccount(actor: Actor) {
  await actor.page.getByRole("link", { name: "Account", exact: true }).click();
  await expect(actor.page).toHaveURL(/\/account$/);
  const account = accountPage(actor);
  await expect(account).toBeVisible();
  await expect(account.getByRole("tab")).toHaveCount(0);
  await expect(
    account.getByRole("navigation", { name: "Account sections" }),
  ).toHaveCount(0);
  return account;
}

/** Back returns to whatever Account was opened from. */
async function closeAccount(actor: Actor) {
  await actor.page.goBack();
  await expect(accountPage(actor)).toHaveCount(0);
}

async function registerThroughUI(actor: Actor, name = username()) {
  const dialog = accountPage(actor);
  await dialog
    .getByRole("textbox", { name: "Public username", exact: true })
    .fill(name);
  await dialog
    .getByRole("button", { name: "Create account with a passkey", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        success(await read<SocialSession>(actor, "session")).user?.username,
    )
    .toBe(name);
  await expect(
    dialog.getByRole("button", {
      name: "Sign out on this device",
      exact: true,
    }),
  ).toBeVisible();
  actor.session = success(await read<SocialSession>(actor, "session"));
  await assertNoStoredSecrets(actor);
}

function isSaveWrite(request: { method(): string; url(): string }) {
  return (
    request.method() === "PUT" &&
    new URL(request.url()).pathname === "/api/social/save"
  );
}

async function savedCloud(actor: Actor) {
  return success(await read<CloudSave>(actor, "save?mode=classic"));
}

async function expectCloudSaved(actor: Actor) {
  const dialog = accountPage(actor);
  await expect(
    dialog.getByRole("status").filter({
      hasText: "Your current game is saved to your account.",
    }),
  ).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(
    dialog.getByRole("button", {
      name: /Keep this game|Use other game|Start ranked|Submit|Confirm upload|Resume cloud/i,
    }),
  ).toHaveCount(0);
}

// Model an aged session's explicit denial, then use real assertions, cookie
// rotation and the original protected action. Server expiry is covered by API tests.
async function requireRecentPasskey(
  actor: Actor,
  path: string,
  beforeRetry?: () => Promise<void>,
) {
  let denied = false;
  await actor.page.route(`**/api/social/${path}`, async (route) => {
    if (!denied && route.request().method() !== "GET") {
      denied = true;
      await route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({
          error: "Confirm your passkey again before this action.",
          code: "RECENT_AUTH_REQUIRED",
        }),
      });
    } else {
      if (route.request().method() !== "GET") await beforeRetry?.();
      await route.continue();
    }
  });
}

async function addPasskeyWithReauthentication(actor: Actor) {
  const previous = success(await read<SocialSession>(actor, "session"));
  await actor.page.bringToFront();
  const dialog = accountPage(actor);
  await requireRecentPasskey(actor, "passkeys/options", async () => {
    // Reauthentication uses the existing key, then the user chooses a different
    // provider for the NEW key. A virtual authenticator correctly refuses an
    // excluded existing resident credential if we leave it selected.
    await actor.cdp.send("WebAuthn.removeVirtualAuthenticator", {
      authenticatorId: actor.authenticatorId,
    });
    actor.authenticatorId = await newAuthenticator(actor.cdp);
  });
  const verified = actor.page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/social/login/verify",
  );
  await dialog
    .getByRole("button", { name: "Add another passkey", exact: true })
    .click();
  const response = await verified;
  expect(response.status()).toBe(200);
  const auth = (await response.json()) as AuthResult;
  expect(auth.user).toEqual(previous.user);
  expect(auth.csrfToken).not.toBe(previous.csrfToken);
  await expect(
    dialog.getByRole("status").filter({ hasText: /Passkey added/i }),
  ).toBeVisible();
  await expect(dialog).not.toContainText("Passkey verified");
  await actor.page.unroute(`**/api/social/passkeys/options`);
  actor.session = success(await read<SocialSession>(actor, "session"));
  expect(actor.session).toMatchObject(auth);
  return { previous, auth };
}

async function archives(page: Page) {
  return page.evaluate(() =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith("slop:social:v1:archive:"))
      .map(
        (key) =>
          JSON.parse(localStorage.getItem(key)!) as { snapshot: SaveSnapshot },
      ),
  );
}

function legacyGame(seed = 219781) {
  const initial = newGame(seed);
  const move = nextMove(initial);
  return placePiece(initial, move.index, move.row, move.col)!.state;
}

test(
  "a normal signed-in New game saves, resumes after reload and ranks automatically at game over",
  { tag: "@phone" },
  async ({ makeActor }) => {
    const actor = await makeActor();
    const { user } = await register(actor);
    const friend = await makeActor();
    await register(friend);
    success(
      await mutate(actor, "friends", {
        username: friend.session.user!.username,
      }),
    );
    const connection = success(
      await read<{ friends: { id: string }[] }>(friend, "friends"),
    ).friends[0];
    success(await mutate(friend, "friends/accept", { id: connection.id }));
    const friendRun = success(
      await mutate<PlayCheckpoint>(friend, "play/start", {
        clientRunId: randomUUID(),
        mode: "classic",
        seed: 42,
        rulesVersion: RULES_VERSION,
      }),
    );
    success(
      await mutate(friend, "play/progress", {
        runId: friendRun.runId,
        revision: 0,
        mutationId: randomUUID(),
        moves: quickGame(newGame(42)),
      }),
    );
    // Historical device records are not account authority. Authentication still
    // comes only from the genuine passkey ceremony above.
    await actor.page.evaluate(() =>
      localStorage.setItem(
        "slop:alpha3:stats",
        JSON.stringify({ best: 999999999, games: 99, lines: 8888, combo: 77 }),
      ),
    );
    await openGame(actor, legacyGame());
    await syncUntil(actor.page, async () =>
      expect((await savedCloud(actor)).snapshot?.game).toEqual(legacyGame()),
    );
    const starts: PlayCheckpoint[] = [];
    const progress: {
      runId: string;
      revision: number;
      mutationId: string;
      moves: ReplayMove[];
    }[] = [];
    const manualRequests: string[] = [];
    actor.page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== "POST") return;
      if (path === "/api/social/play/progress")
        progress.push(request.postDataJSON());
      if (["/api/social/runs", "/api/social/scores"].includes(path))
        manualRequests.push(path);
    });
    actor.page.on("response", async (response) => {
      if (
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/social/play/start" &&
        response.ok()
      )
        starts.push((await response.json()) as PlayCheckpoint);
    });
    const issued = actor.page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/social/play/start",
    );
    await actor.page
      .getByRole("button", { name: "New game", exact: true })
      .click();
    await actor.page
      .getByRole("dialog")
      .getByRole("button", { name: "Start a new game", exact: true })
      .click();
    const response = await issued;
    expect(response.status()).toBe(200);
    const run = (await response.json()) as PlayCheckpoint;
    let game = newGame(run.seed);
    expect(run).toMatchObject({
      mode: "classic",
      revision: 0,
      state: game,
      completed: false,
    });
    await expect.poll(() => localGame(actor.page)).toEqual(game);
    await expect(actor.page.getByRole("dialog")).toHaveCount(0);
    await expect(
      actor.page.getByRole("button", { name: /start ranked|submit.*score/i }),
    ).toHaveCount(0);
    const moves = quickGame(game);
    // Everywhere else flushes explicitly; here the autosave delay must do it.
    game = await playMoves(actor.page, game, moves.slice(0, 3));
    expect(game.over).toBe(false);
    await expect
      .poll(
        async () =>
          success(
            await read<PlayCheckpoint>(
              actor,
              `play/checkpoint?runId=${run.runId}`,
            ),
          ).state,
        { timeout: 15_000 },
      )
      .toEqual(game);
    await expect
      .poll(async () => (await savedCloud(actor)).snapshot, { timeout: 15_000 })
      .toMatchObject({
        game,
        checkpoint: { runId: run.runId, moves: game.moves },
      });
    await actor.page.reload();
    await expect(actor.page.getByRole("grid")).toBeVisible();
    await expect.poll(() => localGame(actor.page)).toEqual(game);
    game = await playMoves(actor.page, game, moves.slice(3));
    expect(game.over).toBe(true);
    await expect(
      actor.page.getByRole("region", { name: "That's a wrap." }),
    ).toBeVisible();
    await expect(
      actor.page.getByRole("button", { name: /start ranked|submit.*score/i }),
    ).toHaveCount(0);
    await expect
      .poll(
        async () =>
          success(
            await read<PlayCheckpoint>(
              actor,
              `play/checkpoint?runId=${run.runId}`,
            ),
          ),
        { timeout: 15_000 },
      )
      .toMatchObject({ completed: true, state: game });
    const records: AccountRecords = {
      best: game.score,
      games: 1,
      lines: game.lines,
      combo: game.bestCombo,
    };
    await expect
      .poll(async () => success(await read<AccountRecords>(actor, "records")))
      .toEqual(records);
    expect(progress.length).toBeGreaterThan(1);
    for (const packet of progress) {
      expect(packet.runId).toBe(run.runId);
      expect(packet.moves.length).toBeGreaterThan(0);
      expect(packet.moves.length).toBeLessThanOrEqual(MAX_PROGRESS_MOVES);
      expect(Object.keys(packet).sort()).toEqual([
        "moves",
        "mutationId",
        "revision",
        "runId",
      ]);
    }
    expect(new Set(starts.map((start) => start.runId))).toEqual(
      new Set([run.runId]),
    );
    expect(manualRequests).toEqual([]);
    const friendBoard = success(
      await read<{ entries: LeaderboardEntry[] }>(
        actor,
        "leaderboard?mode=classic&scope=friends",
      ),
    );
    const friendRank = friendBoard.entries.find(
      (entry) => entry.user.id === user.id,
    )!.rank;
    const finish = actor.page.locator(".ranked-finish");
    await expect(finish).toContainText(`#${friendRank} among friends`);
    await expect(finish).toContainText(game.score.toLocaleString());
    const noticeBox = (await finish.boundingBox())!;
    const viewport = actor.page.viewportSize()!;
    expect(noticeBox.x).toBeGreaterThanOrEqual(0);
    expect(noticeBox.x + noticeBox.width).toBeLessThanOrEqual(viewport.width);
    expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(viewport.height);
    await finish
      .getByRole("button", { name: "View leaderboard", exact: true })
      .click();
    const board = actor.page.getByRole("region", {
      name: "Leaderboards",
      exact: true,
    });
    await expect(board).toBeVisible();
    await expect(actor.page.getByRole("dialog")).toHaveCount(0);
    await expect(
      board.getByRole("tab", { name: "Classic", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      board
        .getByRole("group", { name: "Players" })
        .getByRole("button", { name: "Friends", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    const ownEntry = board
      .getByRole("list", { name: "Top 50 scores" })
      .getByRole("listitem")
      .filter({ hasText: `${user.username} (you)` });
    await expect(ownEntry).toHaveCount(1);
    await expect(ownEntry.locator("b")).toHaveText(game.score.toLocaleString());
    await expect(ownEntry.locator("small")).toHaveText(
      `${game.lines.toLocaleString()} lines · ${game.moves.toLocaleString()} moves`,
    );
    await actor.page.goBack();
    await expect(actor.page.getByRole("grid")).toBeVisible();
    await expect(actor.page.locator(".ranked-finish")).toHaveCount(0);
    await actor.page.reload();
    await expect(
      actor.page.getByRole("region", { name: "That's a wrap." }),
    ).toBeVisible();
    await openAccount(actor);
    await expectCloudSaved(actor);
    await closeAccount(actor);
    await expect(actor.page.locator(".ranked-finish")).toHaveCount(0);
    expect(await localGame(actor.page)).toEqual(game);
    expect(success(await read<AccountRecords>(actor, "records"))).toEqual(
      records,
    );
    await navigation(actor.page)
      .getByRole("link", { name: "Records", exact: true })
      .click();
    const recordScreen = actor.page.getByRole("region", {
      name: "Records",
      exact: true,
    });
    await expect(recordScreen).toContainText("Your account records.");
    for (const [label, value] of [
      ["BEST SCORE", game.score.toLocaleString()],
      ["BEST COMBO", `×${game.bestCombo}`],
      ["LINES CLEARED", game.lines.toLocaleString()],
      ["GAMES FINISHED", "1"],
    ])
      await expect(
        recordScreen
          .locator(".stats-grid > div")
          .filter({ hasText: label })
          .locator("strong"),
      ).toHaveText(value);
    await actor.page.goBack();
    await expect(actor.page.getByRole("grid")).toBeVisible();
    expect(await localGame(actor.page)).toEqual(game);
  },
);

test(
  "Friends and Leaderboards are navigable full screens, keep independent Daily tabs and preserve the board on Back",
  { tag: "@phone" },
  async ({ makeActor }) => {
    const actor = await makeActor();
    const initial = legacyGame();
    await openGame(actor, initial);
    const game = await playGameMove(actor.page, initial);
    await navigation(actor.page)
      .getByRole("link", { name: "Friends", exact: true })
      .click();
    await expect(actor.page).toHaveURL(/\/friends$/);
    await expect(
      actor.page.getByRole("region", { name: "Friends", exact: true }),
    ).toBeVisible();
    await expect(actor.page.getByRole("grid")).toBeHidden();
    await expect(actor.page.getByRole("dialog")).toHaveCount(0);
    await actor.page.reload();
    await expect(
      actor.page.getByRole("region", { name: "Friends", exact: true }),
    ).toBeVisible();
    expect(await localGame(actor.page)).toEqual(game);
    await navigation(actor.page)
      .getByRole("link", { name: "Leaderboards", exact: true })
      .click();
    await expect(actor.page).toHaveURL(/\/leaderboards$/);
    const board = actor.page.getByRole("region", {
      name: "Leaderboards",
      exact: true,
    });
    await expect(
      board.getByRole("tab", { name: "Classic", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await board.getByRole("tab", { name: "Daily", exact: true }).click();
    await expect(
      board.getByRole("tab", { name: "Daily", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    const dailyTabId = await board
      .getByRole("tab", { name: "Daily", exact: true })
      .getAttribute("id");
    expect(dailyTabId).toBeTruthy();
    await expect(board.getByRole("tabpanel")).toHaveAttribute(
      "aria-labelledby",
      dailyTabId!,
    );
    await expect(actor.page.getByRole("dialog")).toHaveCount(0);
    expect(await localGame(actor.page)).toEqual(game);
    await actor.page.goBack();
    await expect(
      actor.page.getByRole("region", { name: "Friends", exact: true }),
    ).toBeVisible();
    await actor.page.goBack();
    await expect(actor.page.getByRole("grid")).toBeVisible();
    expect(await localGame(actor.page)).toEqual(game);
    await navigation(actor.page)
      .getByRole("link", { name: "Daily", exact: true })
      .click();
    await expect(actor.page).toHaveURL(/\/daily$/);
    await expect
      .poll(() =>
        actor.page.evaluate(
          () => JSON.parse(localStorage.getItem("slop:alpha3:session")!).mode,
        ),
      )
      .toBe("daily");
    await navigation(actor.page)
      .getByRole("link", { name: "Leaderboards", exact: true })
      .click();
    // A navbar visit starts at Classic, independent of the current game mode.
    await expect(
      board.getByRole("tab", { name: "Classic", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await actor.page.goBack();
    await expect(actor.page.getByRole("grid")).toBeVisible();
    await expect(actor.page.locator(".mode-label")).toHaveText(
      "DAILY CHALLENGE",
    );
    expect(await localGame(actor.page)).toEqual(game);
  },
);

test("signed-in Daily and challenge choices are not replaced by older cloud seeds", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  await register(actor);
  const yesterday = new Date();
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const previousDaily = newGame(dailySeed(yesterday));
  success(
    await mutate<CloudSave>(
      actor,
      "save?mode=daily",
      {
        revision: 0,
        mutationId: randomUUID(),
        snapshot: { version: 1, mode: "daily", game: previousDaily },
      },
      "PUT",
    ),
  );
  await actor.page.goto("/");
  await expect(actor.page.getByRole("grid")).toBeVisible();
  await navigation(actor.page)
    .getByRole("link", { name: "Daily", exact: true })
    .click();
  const today = dailySeed();
  await syncUntil(actor.page, async () =>
    expect(
      success(await read<CloudSave>(actor, "save?mode=daily")).snapshot?.game
        .seed,
    ).toBe(today),
  );
  await expect(actor.page.locator(".mode-label")).toHaveText("DAILY CHALLENGE");
  await expect
    .poll(() =>
      actor.page.evaluate(
        (seed) =>
          JSON.parse(
            localStorage.getItem(`slop:alpha3:game:daily:${seed}`) ?? "null",
          )?.seed,
        today,
      ),
    )
    .toBe(today);
  for (const seed of [711, 912]) {
    await actor.page.goto(`/challenge/${seed}`);
    await expect(actor.page.getByRole("grid")).toBeVisible();
    await syncUntil(actor.page, async () =>
      expect(
        success(await read<CloudSave>(actor, "save?mode=challenge")).snapshot
          ?.game.seed,
      ).toBe(seed),
    );
    await expect(actor.page).toHaveURL(new RegExp(`/challenge/${seed}$`));
    await expect(actor.page.locator(".mode-label")).toHaveText(
      "FRIEND CHALLENGE",
    );
  }
  expect(
    (await archives(actor.page)).some(
      (entry) => entry.snapshot.game.seed === 711,
    ),
  ).toBe(true);
});

test("a Classic tab cannot prune another tab's newer Daily journal or offline terminal result", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  await register(actor);
  await actor.page.goto("/");
  await expect(actor.page.getByRole("grid")).toBeVisible();
  const classic = await localGame(actor.page);
  expect(classic).not.toBeNull();
  await syncUntil(actor.page, async () =>
    expect((await savedCloud(actor)).snapshot?.game).toEqual(classic),
  );
  const dailyPage = await actor.context.newPage();
  const seed = dailySeed();
  const key = `slop:alpha3:game:daily:${seed}`;
  await dailyPage.goto(`/daily?seed=${seed}`);
  await expect(dailyPage.getByRole("grid")).toBeVisible();
  let game = newGame(seed);
  const moves = quickGame(game);
  game = await playMoves(dailyPage, game, moves.slice(0, 3), key);
  await syncUntil(dailyPage, async () =>
    expect(
      success(await read<CloudSave>(actor, "save?mode=daily")).snapshot?.game,
    ).toEqual(game),
  );
  const linkKey = `slop:social:v1:automation:local:daily:${seed}`;
  const journalId = await dailyPage.evaluate(
    (key) => JSON.parse(localStorage.getItem(key)!).journalId,
    linkKey,
  );
  expect(journalId).toBeTruthy();
  const sweep = () =>
    actor.page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("online"));
    });
  await sweep();
  await actor.context.setOffline(true);
  game = await playMoves(dailyPage, game, moves.slice(3, 4), key);
  await sweep();
  expect(
    await dailyPage.evaluate(
      (key) => JSON.parse(localStorage.getItem(key)!).journalId,
      linkKey,
    ),
  ).toBe(journalId);
  expect(
    await dailyPage.evaluate(
      (id) => localStorage.getItem(`slop:social:v1:journal:${id}`),
      journalId,
    ),
  ).not.toBeNull();
  game = await playMoves(dailyPage, game, moves.slice(4), key);
  expect(game.over).toBe(true);
  await actor.context.setOffline(false);
  await dailyPage.evaluate(() => window.dispatchEvent(new Event("online")));
  await sweep();
  await syncUntil(dailyPage, async () =>
    expect(
      success(await read<CloudSave>(actor, "save?mode=daily")).snapshot?.game,
    ).toEqual(game),
  );
  await syncUntil(dailyPage, async () =>
    expect(success(await read<AccountRecords>(actor, "records")).games).toBe(1),
  );
  expect(await localGame(actor.page)).toEqual(classic);
  expect((await savedCloud(actor)).snapshot?.game).toEqual(classic);
});

test("passkey login resumes cloud without a chooser and genuine divergence offers only human game choices", async ({
  makeActor,
}) => {
  const first = await makeActor();
  const second = await makeActor();
  const initial = legacyGame();
  await openGame(first, initial);
  await openAccount(first);
  await registerThroughUI(first);
  const owner = first.session.user!;
  await syncUntil(first.page, async () =>
    expect((await savedCloud(first)).snapshot?.game).toEqual(initial),
  );
  await closeAccount(first);
  const guest = legacyGame(99182);
  await openGame(second, guest);
  await copyPasskeys(first, second);
  const dialog = await openAccount(second);
  await dialog
    .getByRole("button", { name: "Sign in with a passkey", exact: true })
    .click();
  await expect
    .poll(
      async () => success(await read<SocialSession>(second, "session")).user,
    )
    .toEqual(owner);
  second.session = success(await read<SocialSession>(second, "session"));
  await syncUntil(second.page, async () =>
    expect(await localGame(second.page)).toEqual(initial),
  );
  await expectCloudSaved(second);
  expect(await archives(second.page)).toContainEqual(
    expect.objectContaining({
      snapshot: expect.objectContaining({ game: guest }),
    }),
  );
  await closeAccount(second);
  const firstMove = nextMove(initial);
  const remoteProgress = await playGameMove(first.page, initial, firstMove);
  await syncUntil(first.page, async () =>
    expect((await savedCloud(first)).snapshot?.game).toEqual(remoteProgress),
  );
  const remote = await savedCloud(first);
  const conflicted = second.page.waitForResponse(
    (response) => isSaveWrite(response.request()) && response.status() === 409,
  );
  const localProgress = await playGameMove(
    second.page,
    initial,
    nextMove(initial, firstMove),
  );
  expect(localProgress).not.toEqual(remoteProgress);
  await flushSaves(second.page);
  expect(await (await conflicted).json()).toMatchObject({
    code: "SAVE_CONFLICT",
  });
  await expect(
    second.page.getByRole("status", {
      name: "Save needs attention",
      exact: true,
    }),
  ).toBeVisible();
  await openAccount(second);
  await expect(dialog).toContainText(
    "Both games changed. Choose which one to continue.",
  );
  await expect(
    dialog.getByRole("button", { name: "Keep this game", exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Use other game", exact: true }),
  ).toBeVisible();
  await expect(dialog).not.toContainText(
    /revision|CAS|mutation|sync procedure|confirm resume/i,
  );
  expect(await localGame(second.page)).toEqual(localProgress);
  expect(await savedCloud(first)).toEqual(remote);
  await dialog
    .getByRole("button", { name: "Use other game", exact: true })
    .click();
  await expect.poll(() => localGame(second.page)).toEqual(remoteProgress);
  await expectCloudSaved(second);
  expect(await archives(second.page)).toContainEqual(
    expect.objectContaining({
      snapshot: expect.objectContaining({ game: localProgress }),
    }),
  );
  expect(await savedCloud(first)).toEqual(remote);
  await closeAccount(second);
  // Repeat a genuine divergence and exercise the opposite human choice. Both
  // copies must survive, with the remote copy archived before its replacement.
  const remoteMove = nextMove(remoteProgress);
  const newerRemote = await playGameMove(
    first.page,
    remoteProgress,
    remoteMove,
  );
  await syncUntil(first.page, async () =>
    expect((await savedCloud(first)).snapshot?.game).toEqual(newerRemote),
  );
  const secondConflict = second.page.waitForResponse(
    (response) => isSaveWrite(response.request()) && response.status() === 409,
  );
  const kept = await playGameMove(
    second.page,
    remoteProgress,
    nextMove(remoteProgress, remoteMove),
  );
  await flushSaves(second.page);
  await secondConflict;
  await openAccount(second);
  await dialog
    .getByRole("button", { name: "Keep this game", exact: true })
    .click();
  await syncUntil(second.page, async () =>
    expect((await savedCloud(second)).snapshot?.game).toEqual(kept),
  );
  await expectCloudSaved(second);
  expect(await localGame(second.page)).toEqual(kept);
  expect(await archives(second.page)).toContainEqual(
    expect.objectContaining({
      snapshot: expect.objectContaining({ game: newerRemote }),
    }),
  );
  await assertNoStoredSecrets(second);
});

test("sign-out restores the guest game and a different account never inherits the old owner's save or checkpoint", async ({
  makeActor,
}) => {
  const owner = await makeActor();
  const device = await makeActor();
  await register(owner);
  const ownedGame = legacyGame();
  const owned = success(
    await mutate<CloudSave>(
      owner,
      "save?mode=classic",
      {
        revision: 0,
        mutationId: randomUUID(),
        snapshot: { version: 1, mode: "classic", game: ownedGame },
      },
      "PUT",
    ),
  );
  const guest = legacyGame(99182);
  await openGame(device, guest);
  await copyPasskeys(owner, device);
  const dialog = await openAccount(device);
  await dialog
    .getByRole("button", { name: "Sign in with a passkey", exact: true })
    .click();
  await syncUntil(device.page, async () =>
    expect(await localGame(device.page)).toEqual(ownedGame),
  );
  await expectCloudSaved(device);
  device.session = success(await read<SocialSession>(device, "session"));
  const oldUser = device.session.user!;
  await dialog
    .getByRole("button", { name: "Sign out on this device", exact: true })
    .click();
  await expect(
    dialog.getByRole("textbox", { name: "Public username", exact: true }),
  ).toBeVisible();
  await expect.poll(() => localGame(device.page)).toEqual(guest);
  await device.cdp.send("WebAuthn.clearCredentials", {
    authenticatorId: device.authenticatorId,
  });
  const uploads: SaveSnapshot[] = [];
  const enrollments: { seed: number }[] = [];
  device.page.on("request", (request) => {
    if (isSaveWrite(request))
      uploads.push(
        (request.postDataJSON() as { snapshot: SaveSnapshot }).snapshot,
      );
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/social/play/start"
    )
      enrollments.push(request.postDataJSON());
  });
  await registerThroughUI(device);
  expect(device.session.user!.id).not.toBe(oldUser.id);
  await syncUntil(device.page, async () =>
    expect((await savedCloud(device)).snapshot?.game).toEqual(guest),
  );
  expect(uploads.length).toBeGreaterThan(0);
  for (const snapshot of uploads) {
    expect(snapshot.game.seed).not.toBe(ownedGame.seed);
    expect(snapshot.checkpoint).toBeUndefined();
  }
  expect(enrollments.some((run) => run.seed === ownedGame.seed)).toBe(false);
  expect(await localGame(device.page)).toEqual(guest);
  expect(await savedCloud(owner)).toEqual(owned);
  const nextUser = device.session.user!;
  await dialog
    .getByRole("button", { name: "Sign out on this device", exact: true })
    .click();
  await expect(
    dialog.getByRole("textbox", { name: "Public username", exact: true }),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: "Sign in with a passkey", exact: true })
    .click();
  await expect
    .poll(
      async () => success(await read<SocialSession>(device, "session")).user,
    )
    .toEqual(nextUser);
  await syncUntil(device.page, async () =>
    expect((await savedCloud(device)).snapshot?.game).toEqual(guest),
  );
  expect(await savedCloud(owner)).toEqual(owned);
  expect(
    uploads.some((snapshot) => snapshot.game.seed === ownedGame.seed),
  ).toBe(false);
  await assertNoStoredSecrets(device);
});

test("same-user passkey re-verification retries an ambiguously committed autosave with its original mutation ID", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  const { user } = await register(actor);
  const passkeys = success(
    await read<{ passkeys: PasskeyEntry[] }>(actor, "passkeys"),
  );
  const initial = legacyGame();
  await openGame(actor, initial);
  await openAccount(actor);
  await syncUntil(actor.page, async () =>
    expect(await savedCloud(actor)).toMatchObject({
      revision: 1,
      snapshot: { game: initial },
    }),
  );
  await expectCloudSaved(actor);
  await closeAccount(actor);

  type Attempt = {
    request: Request;
    payload: string;
    body: { revision: number; mutationId: string; snapshot: SaveSnapshot };
    csrfToken: string | undefined;
    status?: number;
    result?: CloudSave;
  };
  const attempts: Attempt[] = [];
  const routeErrors: string[] = [];
  let releaseResponse!: () => void;
  const heldResponse = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  const saveRoute = async (route: Route) => {
    const request = route.request();
    if (!isSaveWrite(request)) {
      await route.continue();
      return;
    }
    const attempt: Attempt = {
      request,
      payload: request.postData()!,
      body: request.postDataJSON(),
      csrfToken: request.headers()["x-csrf-token"],
    };
    attempts.push(attempt);
    try {
      // Forward the unmodified cookie/CSRF/body to the real server BEFORE
      // holding the response. This is committed-but-unacknowledged, not a
      // mocked success, delayed pre-auth request, or authentication bypass.
      const response = await route.fetch({ timeout: 10_000 });
      attempt.status = response.status();
      attempt.result = (await response.json()) as CloudSave;
      if (attempts[0] === attempt) await heldResponse;
      await route.fulfill({ response });
    } catch (error) {
      // Rotation should abort the first browser fetch. A late fulfillment
      // may then fail, but no other routing/HTTP error is expected.
      if (attempts[0] !== attempt || !request.failure())
        routeErrors.push(String(error));
    }
  };
  await actor.page.route("**/api/social/save?mode=classic", saveRoute);
  try {
    const progress = await playGameMove(actor.page, initial);
    await syncUntil(actor.page, async () =>
      expect(attempts[0]?.result).toMatchObject({
        revision: 2,
        snapshot: { game: progress },
      }),
    );
    const first = attempts[0];
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      revision: 1,
      mutationId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      ),
      snapshot: { version: 1, mode: "classic", game: progress },
    });
    expect(first.csrfToken).toBe(actor.session.csrfToken);
    expect(await savedCloud(actor)).toEqual(first.result);

    await openAccount(actor);
    const { previous, auth } = await addPasskeyWithReauthentication(actor);
    expect(previous.user).toEqual(user);
    expect(auth.user).toEqual(user);
    await expect
      .poll(() => first.request.failure()?.errorText ?? "")
      .toMatch(/abort|cancel/i);
    releaseResponse();

    // An ambiguous commit must replay the ORIGINAL revision, UUID and body
    // with the rotated CSRF token before attempting any newer save.
    await syncUntil(actor.page, async () =>
      expect(attempts[1]?.result).toEqual(first.result),
    );
    expect(attempts[1].status).toBe(200);
    expect(attempts[1].payload).toBe(first.payload);
    expect(attempts[1].body.mutationId).toBe(first.body.mutationId);
    expect(attempts[1].csrfToken).toBe(auth.csrfToken);
    expect(attempts).toHaveLength(2);
    await expectCloudSaved(actor);
    expect(await localGame(actor.page)).toEqual(progress);
    await closeAccount(actor);

    const next = await playGameMove(actor.page, progress);
    await syncUntil(actor.page, async () =>
      expect(await savedCloud(actor)).toMatchObject({
        revision: 3,
        snapshot: { game: next },
      }),
    );
    await expect.poll(() => attempts[2]?.result?.revision).toBe(3);
    expect(attempts).toHaveLength(3);
    expect(attempts[2].status).toBe(200);
    expect(attempts[2].body).toEqual({
      revision: 2,
      mutationId: expect.any(String),
      snapshot: { version: 1, mode: "classic", game: next },
    });
    expect(attempts[2].body.mutationId).not.toBe(first.body.mutationId);
    expect(attempts[2].csrfToken).toBe(auth.csrfToken);
    expect(attempts.map((attempt) => attempt.status)).toEqual([200, 200, 200]);
    expect(routeErrors).toEqual([]);
    await openAccount(actor);
    await expectCloudSaved(actor);
    expect(success(await read<SocialSession>(actor, "session")).user).toEqual(
      user,
    );
    const updatedPasskeys = success(
      await read<{ passkeys: PasskeyEntry[] }>(actor, "passkeys"),
    );
    expect(updatedPasskeys.passkeys).toHaveLength(passkeys.passkeys.length + 1);
    expect(updatedPasskeys.passkeys).toEqual(
      expect.arrayContaining(passkeys.passkeys),
    );
    await assertNoStoredSecrets(actor);
  } finally {
    releaseResponse();
    await actor.page.unroute("**/api/social/save?mode=classic", saveRoute);
  }
});

test("same-user passkey re-verification in a second tab preserves the first tab's automatic save link", async ({
  makeActor,
}) => {
  const first = await makeActor();
  const { user } = await register(first);
  const initial = legacyGame();
  await openGame(first, initial);

  // This is a second real page/authenticator in the SAME cookie/storage jar,
  // not a second device. Copy the actual resident credential to model a
  // synced passkey; its assertion is still verified by the real server.
  const second: Actor = {
    context: first.context,
    ...(await createPasskeyProvider(first.context)),
    session: first.session,
  };
  await copyPasskeys(first, second);
  // Use a different game mode in this tab: opening the same active save would
  // legitimately transfer its writer lock, which is not a session-rotation bug.
  await second.page.goto("/challenge/711");
  await expect(second.page.getByRole("grid")).toBeVisible();
  await expect(second.page.locator(".mode-label")).toHaveText(
    "FRIEND CHALLENGE",
  );
  await openAccount(second);
  await expect(
    second.page.getByRole("button", {
      name: "Add another passkey",
      exact: true,
    }),
  ).toBeEnabled();

  // Both Apps share the genuine session cookies, but their mode-specific
  // cloud bindings are independent. No new consent/link action is performed.
  await first.page.bringToFront();
  await openAccount(first);
  await syncUntil(first.page, async () =>
    expect(await savedCloud(first)).toMatchObject({
      revision: 1,
      snapshot: { game: initial },
    }),
  );
  await expectCloudSaved(first);
  await first.page.evaluate(() => {
    const observed = window as typeof window & {
      socialSessionEvents?: {
        oldValue: string | null;
        newValue: string | null;
      }[];
    };
    observed.socialSessionEvents = [];
    window.addEventListener("storage", (event) => {
      if (event.key === "slop:social:v1:session-event")
        observed.socialSessionEvents!.push({
          oldValue: event.oldValue,
          newValue: event.newValue,
        });
    });
  });
  const { auth } = await addPasskeyWithReauthentication(second);
  expect(auth.user).toEqual(user);
  await expect
    .poll(() =>
      first.page.evaluate(
        () =>
          (
            window as typeof window & {
              socialSessionEvents?: unknown[];
            }
          ).socialSessionEvents?.length ?? 0,
      ),
    )
    .toBe(1);
  await expectCloudSaved(first);
  expect(await localGame(first.page)).toEqual(initial);
  expect(await savedCloud(first)).toMatchObject({
    revision: 1,
    snapshot: { game: initial },
  });

  // Do not reload or start another game: the first tab must retain its link
  // across the real session-cookie and CSRF-token rotation.
  await first.page.bringToFront();
  await closeAccount(first);
  const saveResponse = first.page.waitForResponse((response) =>
    isSaveWrite(response.request()),
  );
  const progress = await playGameMove(first.page, initial);
  await flushSaves(first.page);
  const saved = await saveResponse;
  expect(saved.status()).toBe(200);
  expect(saved.request().headers()["x-csrf-token"]).toBe(auth.csrfToken);
  expect(await saved.json()).toMatchObject({
    revision: 2,
    snapshot: { game: progress },
  });
  await syncUntil(first.page, async () =>
    expect(await savedCloud(first)).toMatchObject({
      revision: 2,
      snapshot: { game: progress },
    }),
  );
  expect(success(await read<SocialSession>(first, "session")).user).toEqual(
    user,
  );
  await openAccount(first);
  await expectCloudSaved(first);
  await assertNoStoredSecrets(first);
});

test("offline ordinary play remains playable and a finished game's outbox survives New game and reload", async ({
  makeActor,
}) => {
  const actor = await makeActor();
  await register(actor);
  let game = newGame(219781);
  await openGame(actor, game);
  await syncUntil(actor.page, async () =>
    expect((await savedCloud(actor)).snapshot?.checkpoint).toMatchObject({
      runId: expect.any(String),
      revision: 0,
      moves: 0,
    }),
  );
  const runId = (await savedCloud(actor)).snapshot!.checkpoint!.runId;
  await actor.context.setOffline(true);
  try {
    game = await playMoves(actor.page, game, quickGame(game));
    expect(game.over).toBe(true);
    await actor.page
      .getByRole("button", { name: "Let's go again", exact: true })
      .click();
    await expect.poll(async () => (await localGame(actor.page))?.moves).toBe(0);
    const next = (await localGame(actor.page))!;
    expect(next.seed).not.toBe(game.seed);
    await expect(actor.page.getByRole("grid")).toBeVisible();
    await actor.context.setOffline(false);
    await actor.page.reload();
    await expect(actor.page.getByRole("grid")).toBeVisible();
    await expect.poll(() => localGame(actor.page)).toEqual(next);
    await syncUntil(actor.page, async () =>
      expect(
        success(
          await read<PlayCheckpoint>(actor, `play/checkpoint?runId=${runId}`),
        ),
      ).toMatchObject({ completed: true, state: game }),
    );
    await syncUntil(actor.page, async () =>
      expect(success(await read<AccountRecords>(actor, "records"))).toEqual({
        best: game.score,
        games: 1,
        lines: game.lines,
        combo: game.bestCombo,
      }),
    );
    await syncUntil(actor.page, async () =>
      expect((await savedCloud(actor)).snapshot?.game).toEqual(next),
    );
    expect(await localGame(actor.page)).toEqual(next);
    await expect(
      actor.page.getByRole("button", { name: /submit.*score|start ranked/i }),
    ).toHaveCount(0);
  } finally {
    await actor.context.setOffline(false);
  }
});

test("signed-in production PWA reloads and saves offline without caching account data", async ({
  makeActor,
}) => {
  const actor = await makeActor({ serviceWorkers: "allow" });
  // CDP's WebAuthn session can reset Chromium's online flag on an SW reload.
  // Keep the page's network state aligned with context-wide network blocking.
  const setOffline = async (offline: boolean) => {
    await actor.context.setOffline(offline);
    await actor.cdp.send("Network.enable");
    await actor.cdp.send("Network.emulateNetworkConditions", {
      offline,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  };
  await register(actor);
  let game = newGame(219781);
  await openGame(actor, game);
  await actor.page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await actor.page.reload();
  await expect
    .poll(() => actor.page.evaluate(() => !!navigator.serviceWorker.controller))
    .toBe(true);
  await syncUntil(actor.page, async () =>
    expect((await savedCloud(actor)).snapshot?.game).toEqual(game),
  );
  await setOffline(true);
  try {
    game = await playGameMove(actor.page, game);
    await actor.page.reload({ waitUntil: "domcontentloaded" });
    await setOffline(true);
    await expect(actor.page.getByRole("grid")).toBeVisible();
    await expect.poll(() => localGame(actor.page)).toEqual(game);
    game = await playGameMove(actor.page, game);
    await actor.page.reload({ waitUntil: "domcontentloaded" });
    await setOffline(true);
    await expect
      .poll(() => actor.page.evaluate(() => navigator.onLine))
      .toBe(false);
    await expect.poll(() => localGame(actor.page)).toEqual(game);
    game = await playGameMove(actor.page, game);
    expect(
      await actor.page.evaluate(async () => {
        try {
          await fetch("/api/social/session");
          return false;
        } catch {
          return true;
        }
      }),
    ).toBe(true);
    await navigation(actor.page)
      .getByRole("link", { name: "Leaderboards", exact: true })
      .click();
    const board = actor.page.getByRole("region", {
      name: "Leaderboards",
      exact: true,
    });
    await expect(board).toBeVisible();
    await expect(board).not.toContainText(
      /Passkey verified|Checking account availability/i,
    );
    await expect(board.getByText(/offline/i)).toHaveCount(1);
    await expect(
      board.getByRole("list", { name: "Top 50 scores" }),
    ).toHaveCount(0);
    await navigation(actor.page)
      .getByRole("link", { name: "Classic", exact: true })
      .click();
    await expect.poll(() => localGame(actor.page)).toEqual(game);
  } finally {
    await setOffline(false);
  }
  await actor.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await syncUntil(actor.page, async () =>
    expect((await savedCloud(actor)).snapshot?.game).toEqual(game),
  );
  const checkpoint = (await savedCloud(actor)).snapshot!.checkpoint!;
  expect(
    success(
      await read<PlayCheckpoint>(
        actor,
        `play/checkpoint?runId=${checkpoint.runId}`,
      ),
    ).state,
  ).toEqual(game);
  await assertNoStoredSecrets(actor);
});

test("protected passkey actions prompt only when needed and resume without a verify button", async ({
  makeActor,
  request: verification,
}) => {
  const actor = await makeActor();
  await actor.page.goto("/");
  const dialog = await openAccount(actor);
  await registerThroughUI(actor);
  await dialog
    .getByRole("textbox", { name: "New passkey label (optional)", exact: true })
    .fill("Backup passkey");
  const originalKeys = success(
    await read<{ passkeys: PasskeyEntry[] }>(actor, "passkeys"),
  ).passkeys;
  await addPasskeyWithReauthentication(actor);
  await expect
    .poll(
      async () =>
        success(await read<{ passkeys: PasskeyEntry[] }>(actor, "passkeys"))
          .passkeys.length,
    )
    .toBe(2);
  await requireRecentPasskey(actor, "passkeys");
  // Keep the real verification response in flight after the server has rotated
  // its session. Other requests must not race this cookie-delivery window.
  let confirmVerification!: () => void;
  const verificationCommitted = new Promise<void>((resolve) => {
    confirmVerification = resolve;
  });
  let releaseVerification!: () => void;
  const deliverVerification = new Promise<void>((resolve) => {
    releaseVerification = resolve;
  });
  await actor.page.route("**/api/social/login/verify", async (route) => {
    const request = route.request();
    // The isolated request fixture must not apply Set-Cookie to the browser
    // until fulfill delivers it. route.fetch shares the browser's cookie jar.
    const response = await verification.post(request.url(), {
      headers: await request.allHeaders(),
      data: request.postData()!,
    });
    confirmVerification();
    await deliverVerification;
    await route.fulfill({ response });
  });
  const firstKeyRow = dialog.getByRole("listitem").filter({
    has: actor.page.getByText(originalKeys[0].label, { exact: true }),
  });
  await firstKeyRow
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  const removed = actor.page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      new URL(response.url()).pathname === "/api/social/passkeys" &&
      response.status() !== 403,
  );
  try {
    await firstKeyRow
      .getByRole("button", { name: "Confirm remove", exact: true })
      .click();
    await verificationCommitted;
    // The server has revoked the old session, but the browser hasn't received
    // its replacement cookie. A test-side poll here legitimately gets a 401.
    expect((await read(actor, "passkeys")).status).toBe(401);
  } finally {
    releaseVerification();
  }
  expect((await removed).status()).toBe(200);
  await expect
    .poll(
      async () =>
        success(await read<{ passkeys: PasskeyEntry[] }>(actor, "passkeys"))
          .passkeys.length,
    )
    .toBe(1);
  await expect(dialog).not.toContainText("Passkey verified");
  await actor.page.unroute("**/api/social/login/verify");
  await actor.page.unroute("**/api/social/passkeys");
  await requireRecentPasskey(actor, "logout-all");
  await dialog
    .getByRole("button", { name: "Sign out everywhere", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Confirm sign out everywhere", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Sign in with a passkey", exact: true }),
  ).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});
