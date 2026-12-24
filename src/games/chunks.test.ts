import { describe, expect, it } from "vitest";
import { chunkViolations, gameOfModule } from "./chunks";

/** A chunk whose first module is its facade. */
const chunk = (fileName: string, modules: string[], imports: string[] = []) => {
  const moduleIds = modules.map((id) => `/app/src/${id}`);
  return {
    fileName,
    imports,
    moduleIds,
    facadeModuleId: moduleIds[0] ?? null,
  };
};

const clean = [
  chunk("shell.js", ["shell/App.tsx", "games/registry.ts", "games/a/meta.ts"]),
  chunk("a-core.js", ["games/a/core.ts"], ["shell.js"]),
  chunk("a-ui.js", ["games/a/ui/index.tsx"], ["a-core.js", "shell.js"]),
  chunk("b-ui.js", ["games/b/ui/index.tsx", "games/b/core.ts"], ["shell.js"]),
];

describe("game chunks", () => {
  it("attributes modules to games, except shared metadata", () => {
    expect(gameOfModule("/app/src/games/a/ui/index.tsx?used")).toBe("a");
    expect(gameOfModule("C:\\app\\src\\games\\a\\core.ts")).toBe("a");
    expect(gameOfModule("/app/src/games/a/meta.ts")).toBeUndefined();
    expect(gameOfModule("/app/src/games/registry.ts")).toBeUndefined();
  });

  it("accepts games that only share the shell", () => {
    expect(chunkViolations(clean)).toEqual([]);
  });

  it("rejects one game loading another, however indirectly", () => {
    expect(
      chunkViolations([
        ...clean,
        chunk("shared.js", [], ["a-core.js"]),
        chunk("c-ui.js", ["games/c/ui/index.tsx"], ["shared.js"]),
      ]),
    ).toEqual([
      "shared.js loads a through a-core.js",
      "c-ui.js loads a through a-core.js",
    ]);
  });

  it("rejects game code merged into a chunk with another game", () => {
    expect(
      chunkViolations([
        chunk("ui.js", ["games/a/ui/index.tsx", "games/b/core.ts"]),
      ]),
    ).toEqual(["ui.js mixes a and b"]);
  });

  it("rejects game code in the shell", () => {
    expect(
      chunkViolations([
        chunk("shell.js", ["shell/App.tsx", "games/a/core.ts"]),
      ]),
    ).toEqual(["shell.js puts a in shared code"]);
  });
});
