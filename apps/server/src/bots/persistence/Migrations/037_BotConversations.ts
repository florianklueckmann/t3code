import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A conversation is another thread of a Bot context's Home; the context row stays the one Home.
  yield* sql`CREATE TABLE bot_conversations (
    thread_id TEXT PRIMARY KEY NOT NULL,
    bot_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX bot_conversations_context ON bot_conversations (bot_id, project_id)`;
});
