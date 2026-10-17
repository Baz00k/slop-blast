import { RULES_VERSIONS, type RulesVersion } from "./game/engine";

export type AppView = "friends" | "leaderboards" | "records";
export type AppSearch = {
  view?: AppView;
  seed?: number;
  /** Omitted for the current rules; older rules keep their own dealer. */
  rules?: RulesVersion;
  daily?: number;
  puzzle?: number;
};

/** Normalize numeric share links without accepting arbitrary route state. */
export function validateAppSearch(search: Record<string, unknown>): AppSearch {
  const result: AppSearch = {};
  if (
    search.view === "friends" ||
    search.view === "leaderboards" ||
    search.view === "records"
  )
    result.view = search.view;
  if (typeof search.seed === "string" || typeof search.seed === "number") {
    const seed = String(search.seed);
    if (
      /^\d{1,10}$/.test(seed) &&
      Number(seed) > 0 &&
      Number(seed) <= 0xffffffff
    )
      result.seed = Number(seed);
  }
  const rules = RULES_VERSIONS.find(
    (version) => String(version) === String(search.rules),
  );
  if (rules) result.rules = rules;
  for (const key of ["daily", "puzzle"] as const)
    if (search[key] === "1" || search[key] === 1) result[key] = 1;
  return result;
}
