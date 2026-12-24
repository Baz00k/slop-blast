import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { BaseRun } from "../games/game";
import type { SaveSnapshot } from "../social-types";
import type { AccountController } from "./useAccount";
import { GameAutomation, syncLock, watchOtherTabs } from "./automation";
import type { GameStore } from "./proof";

export function useGameSocial<R extends BaseRun>(
  store: GameStore<R>,
  account: AccountController,
  mode: string,
  game: R,
  replaceGame: (snapshot: SaveSnapshot<R>) => void,
) {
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
    replace: (snapshot: SaveSnapshot<R>) => replaceRef.current(snapshot),
    changed: () => {
      if (alive.current) render((value) => value + 1);
    },
    online: () => accountRef.current.online && accountRef.current.ready,
    lock: syncLock,
  };
  const ref = useRef<GameAutomation<R> | null>(null);
  if (ref.current === null)
    ref.current = new GameAutomation<R>(store, mode, game, options);
  const coordinator = ref.current;
  useLayoutEffect(() => {
    coordinator.updateOptions(options);
  });
  const owner = account.session?.user?.id ?? null;

  useEffect(() => {
    alive.current = true;
    coordinator.activate();
    const unwatch = watchOtherTabs(coordinator);
    const flush = () => {
      if (accountRef.current.ready && accountRef.current.online)
        void coordinator.flush(true);
    };
    const visible = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("online", flush);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", visible);
    return () => {
      alive.current = false;
      coordinator.dispose();
      unwatch();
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
    (before: R, after: R, move: unknown) =>
      coordinator.recordMove(before, after, move),
    [coordinator],
  );
  const transition = useCallback(
    (nextMode: string, next: R, resume: boolean) =>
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
