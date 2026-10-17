import { expect, it } from "vitest";
import { validateAppSearch } from "./navigation";

it("keeps dedicated screen navigation and existing seeded share links", () => {
  expect(validateAppSearch({ view: "friends", seed: 711, daily: 1 })).toEqual({
    view: "friends",
    seed: 711,
    daily: 1,
  });
  expect(
    validateAppSearch({
      view: "leaderboards",
      seed: 4294967295,
      puzzle: 1,
    }),
  ).toEqual({ view: "leaderboards", seed: 4294967295, puzzle: 1 });
  expect(validateAppSearch({ seed: 711, rules: "3" })).toEqual({
    seed: 711,
    rules: 3,
  });
});

it("rejects unknown screen state, invalid seeds and unrelated query input", () => {
  for (const seed of [0, -1, "NaN", "1.5", 4294967296, {}, [711]])
    expect(
      validateAppSearch({
        view: "bad",
        seed,
        daily: "false",
        rules: "5",
        token: "private",
      }),
    ).toEqual({});
});

it("only accepts literal screen names, not coerced arrays or objects", () => {
  for (const view of [["friends"], { toString: () => "records" }, null])
    expect(validateAppSearch({ view })).toEqual({});
});
