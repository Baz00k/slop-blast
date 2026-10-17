import { RANKED_RULES } from "./db.server";

/** Apply only on a run's first verified completion, in its scoring transaction.
 * Both legacy submissions and incremental checkpoints use this same update.
 * Existing verified runs are backfilled by schema3; local scores never enter it. */
export const UPDATE_RECORDS = `
  INSERT INTO user_records(user_id,best,games,lines,combo)
  SELECT user_id,score,1,lines,coalesce(best_combo,0) FROM runs
  WHERE id=? AND ${RANKED_RULES} AND submitted_at IS NOT NULL
  ON CONFLICT(user_id) DO UPDATE SET
    best=max(user_records.best,excluded.best),games=user_records.games+1,
    lines=user_records.lines+excluded.lines,combo=max(user_records.combo,excluded.combo)`;
