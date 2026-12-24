import type { GameId, GameMeta } from "./contract";
import { DEFAULT_GAME } from "./game";

/** Every `src/games/<id>/meta.ts`: adding a game's folder registers it. */
const found = import.meta.glob<GameMeta>("./*/meta.ts", {
  eager: true,
  import: "meta",
});

/** Registered games, the original first. */
export const games: readonly GameMeta[] = Object.values(found).sort(
  (a, b) => Number(b.id === DEFAULT_GAME) - Number(a.id === DEFAULT_GAME),
);
export const defaultGame = games[0]!;

export const gameMeta = (id: unknown): GameMeta | undefined =>
  games.find((game) => game.id === id);

/** Names the game in API queries. Blast stays implicit, as it was when it was
 * the only game, so its requests look the same to every server version. */
export const gameQuery = (id: GameId, separator = "&") =>
  id === DEFAULT_GAME ? "" : `${separator}game=${id}`;
