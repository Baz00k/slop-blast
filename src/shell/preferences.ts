import { useSyncExternalStore } from "react";
import type { GameId } from "../games/contract";
import { gameKey, read, save } from "../storage";

/** One stored value of a game's own preferences, shared by its board and its
 * section of the Settings page. */
export function gamePreferences<T>(
  id: GameId,
  key: string,
  fallback: T,
  valid: (value: unknown) => value is T,
) {
  let value = read(gameKey(id, key), fallback, valid);
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  return {
    get: () => value,
    set(next: T) {
      value = next;
      save(gameKey(id, key), next);
      listeners.forEach((listener) => listener());
    },
    // Named as a hook, or the React Compiler would cache the call.
    useValue: () =>
      useSyncExternalStore(
        subscribe,
        () => value,
        () => fallback,
      ),
  };
}
