import { read, save } from "../storage";
import type { GameId } from "./contract";
import { DEFAULT_GAME } from "./game";
import { gameMeta } from "./registry";

let current: GameId | undefined;

/** The game `/` opens. Storage is read once per visit, so a game started in
 * another tab never changes what this one's links do. */
export function lastGame(): GameId {
  return (current ??= read<GameId>(
    "lastGame",
    DEFAULT_GAME,
    (id): id is GameId => !!gameMeta(id),
  ));
}
/** Called when a board opens. Also repairs a removed or damaged entry. */
export function rememberGame(id: GameId) {
  current = id;
  save("lastGame", id);
}
