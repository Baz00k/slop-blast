import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { GameState } from "../game/engine";
import type { ReplayMove, SaveSnapshot } from "../social-types";
import { STORAGE_PREFIX } from "../storage";
import type { AccountController } from "./useAccount";
import { GameAutomation } from "./automation";
import { localSlot, readSocial, SOCIAL_PREFIX } from "./proof";

export function useGameSocial(
  account: AccountController,
  mode: SaveSnapshot["mode"],
  game: GameState,
  replaceGame: (snapshot: SaveSnapshot) => void,
) {
  // GameAutomation exposes mutable state and synchronous journal operations.
  // Keep this imperative adapter out of memoization; its consumers still compile.
  "use no memo";
  const [version, render] = useState(0);
  const accountRef = useRef(account);
  const replaceRef = useRef(replaceGame);
  useLayoutEffect(() => {
    accountRef.current = account;
    replaceRef.current = replaceGame;
  }, [account, replaceGame]);
  const alive = useRef(false);
  const options = {
    call: account.call,
    replace: (snapshot: SaveSnapshot) => replaceRef.current(snapshot),
    changed: () => {
      if (alive.current) render((value) => value + 1);
    },
    online: () => accountRef.current.online && accountRef.current.ready,
    lock: <T>(work: () => Promise<T>): Promise<T> =>
      navigator.locks ? navigator.locks.request("slop-sync", work) : work(),
  };
  const ref = useRef<GameAutomation | null>(null);
  if (ref.current === null)
    ref.current = new GameAutomation(mode, game, {
      call: account.call,
      replace: replaceGame,
      changed: () => {},
      online: () => account.online && account.ready,
    });
  const coordinator = ref.current;
  useLayoutEffect(() => {
    coordinator.updateOptions(options);
  });
  const owner = account.session?.user?.id ?? null;

  useEffect(() => {
    alive.current = true;
    coordinator.activate();
    const storage = (event: StorageEvent) => {
      const localKey = `automation:local:${localSlot(coordinator.mode, coordinator.game.seed)}`;
      const binding =
        coordinator.owner &&
        `automation:binding:${coordinator.owner}:${coordinator.mode}`;
      if (
        event.key === `${SOCIAL_PREFIX}${localKey}` ||
        event.key ===
          `${STORAGE_PREFIX}game:${localSlot(coordinator.mode, coordinator.game.seed)}` ||
        event.key === null
      )
        coordinator.markStale();
      if (binding && event.key === `${SOCIAL_PREFIX}${binding}`) {
        const value = readSocial<{ writer: string }>(binding);
        if (value?.writer !== coordinator.writer) coordinator.markStale();
      }
    };
    const flush = () => {
      if (accountRef.current.ready && accountRef.current.online)
        void coordinator.flush(true);
    };
    const visible = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("storage", storage);
    window.addEventListener("online", flush);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", visible);
    return () => {
      alive.current = false;
      coordinator.dispose();
      window.removeEventListener("storage", storage);
      window.removeEventListener("online", flush);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [coordinator]);
  useEffect(() => {
    // A loading session is not a sign-out. Wait for its authoritative identity
    // before detaching a persisted account game or adopting a guest board.
    if (account.ready) coordinator.setOwner(owner);
  }, [coordinator, owner, account.ready]);
  const state = coordinator.state;
  useEffect(() => {
    if (!owner || !account.ready || !account.online || !coordinator.needsWork())
      return;
    const timer = setTimeout(
      () => void coordinator.flush(),
      coordinator.nextDelay(),
    );
    return () => clearTimeout(timer);
  }, [
    coordinator,
    owner,
    account.ready,
    account.online,
    game,
    mode,
    state.syncState,
    state.records,
    state.conflict,
    state.error,
    state.notice,
    version,
  ]);
  const recordMove = useCallback(
    (before: GameState, after: GameState, move: ReplayMove) =>
      coordinator.recordMove(before, after, move),
    [coordinator],
  );
  const transition = useCallback(
    (nextMode: SaveSnapshot["mode"], next: GameState, resume: boolean) =>
      coordinator.transition(nextMode, next, resume),
    [coordinator],
  );
  return {
    recordMove,
    transition,
    canPersistLocal: () => coordinator.canPersistLocal(),
    // Identity gating hides the previous owner before the owner effect runs.
    rankedFinish:
      state.rankedFinish?.owner === owner ? state.rankedFinish : null,
    records: state.records,
    syncState: state.syncState,
    conflict: state.conflict,
    keepLocal: () => void coordinator.keepLocal(),
    adoptRemote: () => void coordinator.adoptRemote(),
    retrySync: () => void coordinator.retrySync(),
    notice: state.notice,
    error: state.error,
    syncError: state.error,
    archive: state.archive,
  };
}
export type GameSocialController = ReturnType<typeof useGameSocial>;
