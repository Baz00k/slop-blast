import { globSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";

/** Source files by path, such as `src/games/blast/core.ts`. */
type Sources = Record<string, string>;

/** The only files that may look inside game folders. */
const REGISTRIES = ["registry", "client", "server"].map(
  (name) => `src/games/${name}.ts`,
);
const isTest = (path: string) =>
  /\.test\.tsx?$|\btest-(?:support|helpers)\.ts$|^src\/games\/testing\//.test(
    path,
  );
const gameOf = (path: string) => {
  const [, id] = /^src\/games\/([^/]+)\//.exec(path) ?? [];
  return id === "testing" ? undefined : id;
};

/** What a file imports, re-exports or loads lazily, types included. */
function imports(path: string, sources: Sources): string[] {
  const source = sources[path]!;
  const { module, errors } = parseSync(path, source);
  if (errors.length) throw new Error(`${path}: ${errors[0]!.message}`);
  const specifiers = [
    ...module.staticImports.map((item) => item.moduleRequest.value),
    ...module.staticExports.flatMap((item) =>
      item.entries.flatMap((entry) => entry.moduleRequest?.value ?? []),
    ),
    ...module.dynamicImports.map(({ moduleRequest: { start, end } }) =>
      source.slice(start, end).replace(/^["'`]|["'`]$/g, ""),
    ),
  ];
  return specifiers.map((specifier) => {
    const target = specifier.startsWith("@/")
      ? `src/${specifier.slice(2)}`
      : specifier.startsWith(".")
        ? posix.join(posix.dirname(path), specifier)
        : null;
    if (!target) return specifier;
    return (
      ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
        .map((suffix) => target + suffix)
        .find((file) => file in sources) ?? target
    );
  });
}

/** Everything a file reaches, each with the path that leads there. */
function reach(start: string, sources: Sources): Map<string, string> {
  const found = new Map([[start, start]]);
  for (const [path, route] of found)
    if (path in sources)
      for (const next of imports(path, sources))
        if (!found.has(next)) found.set(next, `${route} → ${next}`);
  return found;
}

function violations(sources: Sources): string[] {
  const found: string[] = [];
  for (const path of Object.keys(sources).filter((path) => !isTest(path))) {
    const game = gameOf(path);
    if (
      !REGISTRIES.includes(path) &&
      sources[path]!.includes("import.meta.glob")
    )
      found.push(`${path} globs files; only the registries may`);
    for (const [target, route] of reach(path, sources)) {
      const other = gameOf(target);
      if (other && other !== game)
        found.push(`${route}: games are reached only through the registries`);
      if (isTest(target)) found.push(`${route}: test code in the app`);
      // Cores also run on the server, and metadata loads with every page.
      if (
        game &&
        /\/(?:core|meta)\.ts$/.test(path) &&
        !target.startsWith("src/games/")
      )
        found.push(`${route}: cores and metadata stand alone`);
      if (game && path.endsWith("/core.ts") && /\.(?:tsx|css)$/.test(target))
        found.push(`${route}: cores hold no interface`);
    }
  }
  return found;
}

const sources: Sources = Object.fromEntries(
  globSync("src/**/*.{ts,tsx}")
    .filter((path) => !path.endsWith("routeTree.gen.ts"))
    .map((path) => [path.replaceAll("\\", "/"), readFileSync(path, "utf8")]),
);

describe("game boundaries", () => {
  it("hold across the app", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(violations(sources)).toEqual([]);
  });

  const app: Sources = {
    "src/shell/App.tsx": 'import { games } from "../games/registry";',
    "src/games/registry.ts": 'import.meta.glob("./*/meta.ts");',
    "src/games/a/core.ts": 'import { deal } from "./deal"; export { deal };',
    "src/games/a/deal.ts": "export const deal = 1;",
    "src/games/a/ui/index.tsx": 'import Modal from "@/components/Modal";',
    "src/games/b/core.ts": "export const core = 1;",
    "src/components/Modal.tsx": "export default 1;",
  };
  it("accept games that keep to themselves", () => {
    expect(violations(app)).toEqual([]);
  });
  it.each([
    [
      "the platform importing a game",
      { "src/shell/App.tsx": 'import "../games/a/core";' },
      "src/shell/App.tsx → src/games/a/core.ts",
    ],
    [
      "a re-export of a game",
      { "src/shell/App.tsx": 'export * from "@/games/a/core";' },
      "src/shell/App.tsx → src/games/a/core.ts",
    ],
    [
      "a type from a game",
      { "src/shell/App.tsx": 'import type { A } from "../games/a/deal";' },
      "src/shell/App.tsx → src/games/a/deal.ts",
    ],
    [
      "a lazy import of a game",
      { "src/shell/App.tsx": 'void import("../games/a/ui");' },
      "src/shell/App.tsx → src/games/a/ui/index.tsx",
    ],
    [
      "a game reaching another through the platform",
      {
        "src/games/b/core.ts": 'import "../helper";',
        "src/games/helper.ts": 'export * from "./a/deal";',
      },
      "src/games/b/core.ts → src/games/helper.ts → src/games/a/deal.ts",
    ],
    [
      "a core that needs React, however indirectly",
      { "src/games/a/deal.ts": 'import { useState } from "react";' },
      "src/games/a/core.ts → src/games/a/deal.ts → react",
    ],
    [
      "a second registry",
      { "src/shell/App.tsx": 'import.meta.glob("../games/*/core.ts");' },
      "src/shell/App.tsx globs files",
    ],
    [
      "fixtures in the app",
      {
        "src/shell/App.tsx": 'import "../games/testing/pad";',
        "src/games/testing/pad.ts": "",
      },
      "src/shell/App.tsx → src/games/testing/pad.ts",
    ],
  ])("reject %s", (_, change: Sources, route) => {
    expect(violations({ ...app, ...change }).join("\n")).toContain(route);
  });
});
