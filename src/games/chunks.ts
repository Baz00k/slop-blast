import { readdir } from "node:fs/promises";
import type { Plugin } from "vite";

type Chunk = {
  fileName: string;
  imports: string[];
  moduleIds: string[];
  facadeModuleId: string | null;
};

/** The game a module belongs to. Metadata and the rules it names are shared:
 * the registry lists every game before any of them has loaded. */
export function gameOfModule(id: string): string | undefined {
  const [, game, file] =
    /\/src\/games\/([^/]+)\/([^?]+)/.exec(id.replaceAll("\\", "/")) ?? [];
  return file === "meta.ts" || file === "rules.ts" ? undefined : game;
}

/** Games stay lazy and apart: starting the app or playing one game must never
 * download another. Returns what breaks that. */
export function chunkViolations(chunks: Chunk[]): string[] {
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const games = (chunk: Chunk) =>
    new Set(chunk.moduleIds.map(gameOfModule).filter((id) => id !== undefined));
  const violations: string[] = [];
  for (const entry of chunks) {
    const own = games(entry);
    if (own.size > 1)
      violations.push(`${entry.fileName} mixes ${[...own].join(" and ")}`);
    // Starting the app, or opening a page, must not contain a game.
    const facade = entry.facadeModuleId;
    if (own.size && facade && !own.has(gameOfModule(facade) ?? ""))
      violations.push(
        `${entry.fileName} puts ${[...own].join(" and ")} in shared code`,
      );
    const seen = new Set([entry.fileName]);
    const queue = [...entry.imports];
    for (const name of queue) {
      const chunk = byName.get(name);
      if (!chunk || seen.has(name)) continue;
      seen.add(name);
      queue.push(...chunk.imports);
      for (const id of games(chunk))
        // A chunk without game code is the shell, or shared by everything.
        if (!own.has(id))
          violations.push(`${entry.fileName} loads ${id} through ${name}`);
    }
  }
  return violations;
}

type ModuleGraph = {
  getModuleInfo: (id: string) => {
    importedIds: readonly string[];
    dynamicallyImportedIds: readonly string[];
  } | null;
};

/** Everything the given modules load up front. */
function closure(graph: ModuleGraph, roots: Iterable<string>): Set<string> {
  const seen = new Set(roots);
  for (const id of seen)
    for (const next of graph.getModuleInfo(id)?.importedIds ?? [])
      seen.add(next);
  return seen;
}

/** Names a module's chunk: `startup` for the page before any game, `shell` for
 * what every game shares, and two per game. Left alone, the bundler splits off
 * each part that some page also uses, and dozens of small files compress
 * badly. Everything else, such as a library only one game uses, is unnamed. */
export function chunkNames(root: string) {
  const file = (path: string) => `${root}/src/${path}`;
  function sort(graph: ModuleGraph) {
    // The app layout is a file of its own that must not wait for the shell, so
    // what both of them import starts up with the page.
    const startup = closure(graph, [file("client.tsx"), file("moved.ts")]);
    const loaders = graph.getModuleInfo(file("games/client.ts"));
    // A settings section is a chunk of its own, loaded by the Settings page.
    const games = (loaders?.dynamicallyImportedIds ?? []).filter(
      (id) => !id.endsWith("/ui/settings.tsx"),
    );
    const cores = closure(
      graph,
      games.filter((id) => id.endsWith("/core.ts")),
    );
    const all = closure(graph, games);
    const shared = [...all].filter(
      (id) => id.startsWith(file("")) && !gameOfModule(id),
    );
    const shell = closure(graph, [file("game.client.tsx"), ...shared]);
    return { startup, shell, cores, all };
  }
  let sorted: ReturnType<typeof sort> | undefined;
  return (id: string, graph: ModuleGraph) => {
    const { startup, shell, cores, all } = (sorted ??= sort(graph));
    if (startup.has(id)) return "startup";
    if (shell.has(id)) return "shell";
    const game = all.has(id) && gameOfModule(id);
    if (!game) return null;
    // A game that is off screen syncs with its rules alone.
    return cores.has(id) ? `${game}-core` : `${game}-ui`;
  };
}

/** Fails the build when game code leaks out of its own chunks, and tells the
 * offline shell which files each game needs. */
export function gameChunks() {
  const files = new Set<string>();
  const found = new Set<string>();
  const plugin: Plugin = {
    name: "slop-game-chunks",
    apply: "build",
    applyToEnvironment: (environment) => environment.name === "client",
    configEnvironment(name) {
      if (name !== "client") return;
      const codeSplitting = {
        // Otherwise a game's chunk would swallow the libraries it uses.
        includeDependenciesRecursively: false,
        groups: [{ name: chunkNames(process.cwd()) }],
      };
      return {
        build: { rolldownOptions: { output: { codeSplitting } } },
      };
    },
    generateBundle(_, bundle) {
      const chunks = Object.values(bundle).filter(
        (output) => output.type === "chunk",
      );
      const violations = chunkViolations(chunks);
      if (violations.length)
        this.error(
          `Game code must stay in its own lazy chunks:\n${violations.join("\n")}`,
        );
      for (const { facadeModuleId, fileName } of chunks) {
        const game = facadeModuleId && gameOfModule(facadeModuleId);
        if (!game) continue;
        found.add(game);
        files.add(fileName);
      }
    },
  };
  return {
    plugin,
    /** Every built file must be in the worker's precache list. Only the code
     * that talks to the worker itself may be left out. */
    async missingFrom(worker: string, assets: string): Promise<string[]> {
      if (!found.size) throw new Error("No game chunks were built");
      const emitted = await readdir(assets);
      return [...files, ...emitted.map((file) => `assets/${file}`)].filter(
        (file) => !worker.includes(file) && !file.includes("/workbox-window."),
      );
    },
  };
}
