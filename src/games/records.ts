import type { GameMeta } from "./contract";
import type { BaseRun, Game } from "./game";

/** `best`, `games` and one entry per stat that has a records total. */
export type Records = Record<string, number>;

const recorded = (meta: GameMeta) =>
  Object.entries(meta.stats).filter(([, { records }]) => records !== "none");

export const emptyRecords = (meta: GameMeta): Records => ({
  best: 0,
  games: 0,
  ...Object.fromEntries(recorded(meta).map(([stat]) => [stat, 0])),
});

export function validRecords(meta: GameMeta, value: unknown): value is Records {
  if (typeof value !== "object" || value === null) return false;
  return Object.keys(emptyRecords(meta)).every((key) => {
    const total: unknown = Reflect.get(value, key);
    return Number.isSafeInteger(total) && (total as number) >= 0;
  });
}

/** Adds one result: sums grow by it, the best and other maxima only rise. */
export function addRecords(
  meta: GameMeta,
  previous: Records | undefined,
  result: { score: number; games: number; stats: Record<string, number> },
): Records {
  const records = { ...(previous ?? emptyRecords(meta)) };
  records.best = Math.max(records.best!, result.score);
  records.games! += result.games;
  for (const [stat, spec] of recorded(meta)) {
    const value = result.stats[stat]!;
    const total = records[stat] ?? 0;
    records[stat] =
      spec.records === "sum" ? total + value : Math.max(total, value);
  }
  return records;
}

/** Device records after a move. Most games count once, when a run ends; Blast
 * has always counted every placement as it happens. */
export function recordMove<R extends BaseRun>(
  game: Game<R>,
  records: Records,
  before: R,
  after: R,
): Records {
  const perMove = game.meta.recordsUpdate === "per-move";
  if (!perMove && !after.over) return records;
  const stats = { ...game.statsOf(after) };
  if (perMove) {
    const counted = game.statsOf(before);
    for (const [stat, { records }] of recorded(game.meta))
      if (records === "sum") stats[stat]! -= counted[stat]!;
  }
  return addRecords(game.meta, records, {
    score: after.score,
    games: Number(after.over),
    stats,
  });
}
