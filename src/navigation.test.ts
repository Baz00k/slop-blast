import { expect, it } from "vitest";
import { parseSeed, validateChallengeSearch } from "./navigation";

it("accepts only positive uint32 seeds", () => {
  expect(parseSeed("4294967295")).toBe(4294967295);
  for (const seed of [0, "1.5", 4294967296, "NaN"])
    expect(parseSeed(seed)).toBeUndefined();
});

it("keeps known older rules in challenge links", () => {
  expect(validateChallengeSearch({ rules: 3 })).toEqual({ rules: 3 });
  expect(validateChallengeSearch({ rules: 5 })).toEqual({ rules: undefined });
});
