import { expect, it } from "vitest";
import type { GameCore } from "./contract";
import { games } from "./registry";
import { arrowsCore, arrowsMeta } from "./testing/arrows";
import { testGame } from "./testing/contract";
import { padCore, padMeta } from "./testing/pad";

type AnyCore = GameCore<unknown, unknown>;
const cores = import.meta.glob<AnyCore>("./*/core.ts", {
  eager: true,
  import: "core",
});
const samples = import.meta.glob<(state: unknown) => unknown[]>(
  "./*/sample-moves.ts",
  { eager: true, import: "sampleMoves" },
);

it("registers one complete game per folder", () => {
  expect(games[0]!.id).toBe("blast");
  expect(Object.keys(cores).sort()).toEqual(
    games.map(({ id }) => `./${id}/core.ts`).sort(),
  );
});
for (const meta of games)
  testGame(
    meta,
    cores[`./${meta.id}/core.ts`]!,
    samples[`./${meta.id}/sample-moves.ts`],
  );
testGame(arrowsMeta, arrowsCore, () => ["left", "right"]);
testGame(padMeta, padCore);
