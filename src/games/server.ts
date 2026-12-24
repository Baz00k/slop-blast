import type { GameCore, GameId } from "./contract";
import { defineGame, type Game } from "./game";
import { games } from "./registry";

const cores = import.meta.glob<GameCore<unknown, unknown>>("./*/core.ts", {
  eager: true,
  import: "core",
});

export type ServerGames = ReadonlyMap<GameId, Game>;

/** Rules only: no game UI reaches the server bundle through here. */
export const serverGames: ServerGames = new Map(
  games.map((meta) => [
    meta.id,
    defineGame(meta, cores[`./${meta.id}/core.ts`]!) as Game,
  ]),
);
