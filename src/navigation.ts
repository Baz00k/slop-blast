import type { RegisteredRouter, RouterState } from "@tanstack/react-router";
import {
  RULES_VERSION,
  RULES_VERSIONS,
  type RulesVersion,
} from "./game/engine";
import type { LeaderboardScope } from "./social/rank-feedback";

export type GameMode = "classic" | "daily" | "challenge";
/** The game a route opens. An omitted seed or rules accepts the current game. */
export type GameTarget = {
  mode: GameMode;
  seed?: number;
  rules?: RulesVersion;
};
export type LeaderboardMode = "classic" | "daily";
export type LeaderboardSearch = {
  mode?: LeaderboardMode;
  scope?: LeaderboardScope;
};
/** Share links name a Daily's day; without one, Daily opens today's game. */
export type DailySearch = { seed?: number };
/** Challenge links omit the current rules; older rules keep their own dealer. */
export type ChallengeSearch = { rules?: RulesVersion };

/** Normalize numeric share links without accepting arbitrary route state. */
export function parseSeed(value: unknown): number | undefined {
  const seed = String(value);
  if (/^\d{1,10}$/.test(seed) && Number(seed) > 0 && Number(seed) <= 0xffffffff)
    return Number(seed);
}

/** Links name only rules that differ from the current dealer. */
export const linkRules = (rules: RulesVersion) =>
  rules === RULES_VERSION ? undefined : rules;

export function validateDailySearch(
  search: Record<string, unknown>,
): DailySearch {
  return { seed: parseSeed(search.seed) };
}

export function validateChallengeSearch(
  search: Record<string, unknown>,
): ChallengeSearch {
  return {
    rules: RULES_VERSIONS.find(
      (version) => String(version) === String(search.rules),
    ),
  };
}

export function validateLeaderboardSearch(
  search: Record<string, unknown>,
): LeaderboardSearch {
  return {
    mode: search.mode === "daily" ? "daily" : "classic",
    scope: search.scope === "friends" ? "friends" : "global",
  };
}

type Matches = RouterState<RegisteredRouter["routeTree"]>["matches"];

/** The game the current route shows, or null while a page covers the board. */
export function gameTarget(matches: Matches): GameTarget | null {
  for (const match of matches) {
    switch (match.routeId) {
      case "/_app/":
        return { mode: "classic" };
      case "/_app/daily":
        return { mode: "daily", seed: match.search.seed };
      case "/_app/challenge/$seed":
        return {
          mode: "challenge",
          seed: match.params.seed,
          rules: match.search.rules ?? RULES_VERSION,
        };
    }
  }
  return null;
}
