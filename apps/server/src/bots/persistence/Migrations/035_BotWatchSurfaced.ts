import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN watch_surfaced INTEGER NOT NULL DEFAULT 0`;
  yield* sql`UPDATE bot_tasks SET watch_surfaced = 1
    WHERE watch = 1 AND completed_at IS NULL AND (
      status = 'waiting' OR stop_unanswered_run_id IS NOT NULL OR task_id IN (
        SELECT task_id FROM bot_home_updates WHERE update_key LIKE 'waiting:%'
      )
    )`;
});
