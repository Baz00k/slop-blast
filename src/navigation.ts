export type AppView = "friends" | "leaderboards" | "records";
export type AppSearch = {
  view?: AppView;
  seed?: number;
  daily?: number;
  puzzle?: number;
};

/** Normalize numeric share links without accepting arbitrary route state. */
export function validateAppSearch(search: Record<string, unknown>): AppSearch {
  const result: AppSearch = {};
  if (["friends", "leaderboards", "records"].includes(String(search.view)))
    result.view = search.view as AppView;
  if (typeof search.seed === "string" || typeof search.seed === "number") {
    const seed = String(search.seed);
    if (
      /^\d{1,10}$/.test(seed) &&
      Number(seed) > 0 &&
      Number(seed) <= 0xffffffff
    )
      result.seed = Number(seed);
  }
  for (const key of ["daily", "puzzle"] as const)
    if (search[key] === "1" || search[key] === 1) result[key] = 1;
  return result;
}
