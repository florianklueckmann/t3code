import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Why a finished watch run posted or stayed quiet, kept for reading real runs back.
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN watch_decision TEXT`;
});
