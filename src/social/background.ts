import type { GameId } from "../games/contract";
import { loadStore } from "../games/client";
import type { BaseRun } from "../games/game";
import { games } from "../games/registry";
import {
  GameAutomation,
  syncDelay,
  syncLock,
  watchOtherTabs,
  type AutomationTransport,
} from "./automation";
import type { GameStore } from "./proof";

/** Sends what one unmounted game still owes, exactly as if it were open. */
export async function syncInactive<R extends BaseRun>(
  store: GameStore<R>,
  owner: string,
  options: {
    call: AutomationTransport;
    lock?: typeof syncLock;
    wait: (ms: number) => Promise<void>;
    signal: AbortSignal;
  },
) {
  const { game } = store;
  const { signal } = options;
  const session = store.loadSession();
  const run = session && store.loadGame(game.slot(session.mode, session.seed));
  if (!run || signal.aborted || syncDelay(game.id, owner) !== 0) return;
  const coordinator = new GameAutomation(store, session.mode, run, {
    call: options.call,
    lock: options.lock,
    replace: () => {},
    changed: () => {},
    online: () => !signal.aborted,
  });
  const unwatch = watchOtherTabs(coordinator);
  const stop = () => coordinator.dispose();
  signal.addEventListener("abort", stop, { once: true });
  try {
    coordinator.setOwner(owner);
    while (!signal.aborted && coordinator.needsWork()) {
      await coordinator.flush();
      if (coordinator.needsWork()) await options.wait(coordinator.nextDelay());
    }
  } finally {
    unwatch();
    signal.removeEventListener("abort", stop);
    coordinator.dispose();
  }
}

/** Every game but the active one. Aborting stops at once. */
export async function syncOthers(
  active: GameId,
  owner: string,
  call: AutomationTransport,
  signal: AbortSignal,
) {
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  async function sync(id: GameId) {
    for (;;) {
      const delay = syncDelay(id, owner);
      if (delay === null || signal.aborted) return;
      if (!delay) break;
      await wait(delay);
    }
    const store = await loadStore(id);
    await syncInactive(store, owner, { call, lock: syncLock, wait, signal });
  }
  // A failure leaves its work queued on this device for the next visit.
  await Promise.allSettled(
    games.filter(({ id }) => id !== active).map(({ id }) => sync(id)),
  );
}
