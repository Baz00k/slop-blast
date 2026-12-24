import { gameStore, type GameStore } from "../social/proof";
import type { ComponentType } from "react";
import type { GameCore, GameId } from "./contract";
import { defineGame } from "./game";
import { gameMeta } from "./registry";
import type { GameUi } from "./ui";

const cores = import.meta.glob<GameCore<unknown, unknown>>("./*/core.ts", {
  import: "core",
});
const settings = import.meta.glob<ComponentType>("./*/ui/settings.tsx", {
  import: "Settings",
});
const uis = import.meta.glob<GameUi>("./*/ui/index.tsx", { import: "ui" });

const stores = new Map<GameId, Promise<GameStore>>();
/** Rules and saved data only: enough to sync a game that is not on screen. */
export function loadStore(id: GameId): Promise<GameStore> {
  let store = stores.get(id);
  if (!store) {
    store = cores[`./${id}/core.ts`]!().then(
      (core) => gameStore(defineGame(gameMeta(id)!, core)) as GameStore,
    );
    stores.set(id, store);
  }
  return store;
}

export type LoadedGame = { store: GameStore; ui: GameUi };
const loaded = new Map<GameId, Promise<LoadedGame>>();
/** The playable game. Its rules and interface download side by side. */
export function loadGame(id: GameId): Promise<LoadedGame> {
  let game = loaded.get(id);
  if (!game) {
    game = Promise.all([loadStore(id), uis[`./${id}/ui/index.tsx`]!()]).then(
      ([store, ui]) => ({ store, ui }),
    );
    loaded.set(id, game);
  }
  return game;
}

const none = Promise.resolve(null);
const sections = new Map<GameId, Promise<ComponentType | null>>();
/** The game's part of the Settings page, if it has one. Kept out of the game's
 * own chunk so opening the game never waits for it. */
export function loadSettings(id: GameId): Promise<ComponentType | null> {
  let section = sections.get(id);
  if (!section) {
    section = settings[`./${id}/ui/settings.tsx`]?.() ?? none;
    sections.set(id, section);
  }
  return section;
}
