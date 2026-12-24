import type { RegisteredRouter, RouterState } from "@tanstack/react-router";
import type { GameId } from "./games/contract";
import { DEFAULT_GAME, defaultMode, isSeeded } from "./games/game";
import { lastGame } from "./games/last-game";
import { defaultGame, gameMeta } from "./games/registry";
import type { LeaderboardScope } from "./social/rank-feedback";

/** The game a route opens. An omitted seed or rules accepts the current game. */
export type GameTarget = {
  game: GameId;
  mode: string;
  seed?: number;
  rules?: number;
};
export type LeaderboardSearch = {
  /** Omitted for the game last played. */
  game?: GameId;
  mode?: string;
  scope?: LeaderboardScope;
};
/** Share links name a Daily's day; without one, Daily opens today's game. */
export type DailySearch = { seed?: number };
/** Challenge links omit the current rules; older rules keep their own dealer. */
export type ChallengeSearch = { rules?: number };

/** Normalize numeric share links without accepting arbitrary route state. */
export function parseSeed(value: unknown): number | undefined {
  const seed = String(value);
  if (/^\d{1,10}$/.test(seed) && Number(seed) > 0 && Number(seed) <= 0xffffffff)
    return Number(seed);
}

/** Links name only rules that differ from the current dealer. */
export const linkRules = (rules: number) =>
  rules === defaultGame.rules.current ? undefined : rules;

export function validateDailySearch(
  search: Record<string, unknown>,
): DailySearch {
  return { seed: parseSeed(search.seed) };
}

export function validateChallengeSearch(
  search: Record<string, unknown>,
): ChallengeSearch {
  return {
    rules: defaultGame.rules.supported.find(
      (version) => String(version) === String(search.rules),
    ),
  };
}

/** `/play/<game>` can name any mode but those with a seed in their address. */
export function validatePlaySearch(search: Record<string, unknown>): {
  mode?: string;
} {
  return typeof search.mode === "string" ? { mode: search.mode } : {};
}

export function validateGameSearch(search: Record<string, unknown>): {
  game?: GameId;
} {
  return { game: gameMeta(search.game)?.id };
}

export function validateLeaderboardSearch(
  search: Record<string, unknown>,
): LeaderboardSearch {
  return {
    ...validateGameSearch(search),
    mode: typeof search.mode === "string" ? search.mode : undefined,
    scope: search.scope === "friends" ? "friends" : "global",
  };
}

/** The board a leaderboard link shows. Links from before other games existed
 * name one of Blast's modes and no game. */
export function leaderboardView({ game, mode, scope }: LeaderboardSearch) {
  const legacy = !game && !!mode && defaultGame.rankedModes.includes(mode);
  const meta = gameMeta(game ?? (legacy ? DEFAULT_GAME : lastGame()))!;
  return {
    meta,
    mode: mode && meta.rankedModes.includes(mode) ? mode : meta.rankedModes[0],
    scope,
  };
}

/** The game whose code a cold start needs, before the router has loaded. */
export function gameOfPath(path: string): GameId {
  const [, page, id] = path.split("/");
  if (page === "play") return gameMeta(id)?.id ?? DEFAULT_GAME;
  return page === "daily" || page === "challenge" ? DEFAULT_GAME : lastGame();
}

type Matches = RouterState<RegisteredRouter["routeTree"]>["matches"];

/** The game the current route shows, or null while a page covers the board. */
export function gameTarget(matches: Matches): GameTarget | null {
  for (const match of matches) {
    switch (match.routeId) {
      case "/_app/":
        return { game: DEFAULT_GAME, mode: "classic" };
      case "/_app/daily":
        return { game: DEFAULT_GAME, mode: "daily", seed: match.search.seed };
      case "/_app/challenge/$seed":
        return {
          game: DEFAULT_GAME,
          mode: "challenge",
          seed: match.params.seed,
          rules: match.search.rules ?? defaultGame.rules.current,
        };
      case "/_app/play/$game": {
        const meta = gameMeta(match.params.game);
        const { mode } = match.search;
        return (
          (meta && {
            game: meta.id,
            mode:
              mode && Object.hasOwn(meta.modes, mode) && !isSeeded(meta, mode)
                ? mode
                : defaultMode(meta),
          }) ??
          null
        );
      }
    }
  }
  return null;
}

/** The address of a run. Blast keeps the ones it had before other games. */
export function gameAddress(
  id: GameId,
  mode: string,
  seed: number,
  rules: number,
) {
  if (id !== DEFAULT_GAME)
    return {
      to: "/play/$game",
      params: { game: id },
      search: mode === defaultMode(gameMeta(id)!) ? {} : { mode },
    } as const;
  if (mode === "daily") return { to: "/daily" } as const;
  if (mode === "challenge")
    return {
      to: "/challenge/$seed",
      params: { seed },
      search: { rules: linkRules(rules) },
    } as const;
  return { to: "/" } as const;
}
