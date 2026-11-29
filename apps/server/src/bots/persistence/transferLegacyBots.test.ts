import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Migrator from "effect/sql/Migrator";

import { migrationManifest, runMigrations } from "../../persistence/Migrations.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as BotDatabase from "./BotDatabase.ts";
import * as BotMigrations from "./Migrations.ts";
import { transferLegacyBots } from "./transferLegacyBots.ts";

import { seedLegacy } from "./legacyBotTestFixture.ts";

const tables = ["bots", "bot_project_contexts", "bot_tasks", "bot_learning_revisions"];
const laterMigrationId = migrationManifest.at(-1)![0] + 1;

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-transfer-" });
  const mainPath = path.join(dir, "statev2.sqlite");
  const main = NodeSqliteClient.layer({ filename: mainPath });
  const bots = Layer.effect(
    BotDatabase.BotDatabase,
    Effect.gen(function* () {
      yield* BotMigrations.runMigrations();
      return yield* SqlClient.SqlClient;
    }),
  ).pipe(Layer.provide(NodeSqliteClient.layer({ filename: path.join(dir, "bots.sqlite") })));
  return { mainPath, main, both: Layer.merge(main, bots) };
});

it.effect("upgrades a populated Bot database from 033 and can reopen it", () =>
  Effect.gen(function* () {
    const { both } = yield* fixture;
    yield* Effect.gen(function* () {
      const bots = yield* BotDatabase.BotDatabase;
      yield* bots`ALTER TABLE bot_calendar_writes DROP COLUMN owned_series`;
      yield* bots`ALTER TABLE bot_tasks DROP COLUMN watch_decision`;
      yield* bots`ALTER TABLE bot_tasks DROP COLUMN watch_surfaced`;
      yield* bots`ALTER TABLE bot_tasks DROP COLUMN stop_unanswered_run_id`;
      yield* bots`DELETE FROM effect_sql_migrations WHERE migration_id >= 34`;
      yield* bots`INSERT INTO bots (bot_id, name, instructions, model_selection_json, learning_policy, created_at, updated_at)
        VALUES ('bot', 'Bot', '', '{}', 'off', 'created', 'updated')`;
      yield* bots`INSERT INTO bot_tasks (task_id, bot_id, project_id, home_thread_id, origin, title, prompt, runtime_mode, status, created_at, updated_at)
        VALUES ('task', 'bot', 'project', 'home', 'routine', 'Title', 'Prompt', 'full-access', 'running', 'created', 'updated')`;
      yield* bots`UPDATE bot_tasks SET watch = 1 WHERE task_id = 'task'`;
      yield* bots`INSERT INTO bot_home_updates (task_id, update_key, sent_at)
        VALUES ('task', 'waiting:request', 'sent')`;
      yield* bots`INSERT INTO deleted_bot_homes (home_thread_id) VALUES ('deleted')`;
    }).pipe(Effect.provide(both));
    for (const attempt of [1, 2]) {
      yield* Effect.gen(function* () {
        const bots = yield* BotDatabase.BotDatabase;
        assert.deepEqual(
          yield* bots`SELECT task_id, status, stop_unanswered_run_id, watch_surfaced FROM bot_tasks`,
          [
            {
              task_id: "task",
              status: "running",
              stop_unanswered_run_id: attempt === 1 ? null : "run",
              watch_surfaced: 1,
            },
          ],
        );
        assert.deepEqual(yield* bots`SELECT * FROM deleted_bot_homes`, [
          { home_thread_id: "deleted" },
        ]);
        assert.equal(
          (yield* bots`SELECT * FROM effect_sql_migrations WHERE migration_id = 34`).length,
          1,
        );
        if (attempt === 1) yield* bots`UPDATE bot_tasks SET stop_unanswered_run_id = 'run'`;
      }).pipe(Effect.provide(both));
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([78, 79, 80, 81, 82, 83])(
  "preserves every legacy row at fork head %s and runs real upstream migrations",
  (head) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const before = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedLegacy(head);
        const snapshot: Record<string, ReadonlyArray<object>> = {};
        for (const table of tables.slice(0, head >= 81 ? 4 : head >= 80 ? 3 : 2))
          snapshot[table] = yield* sql`SELECT * FROM ${sql(table)}`;
        return snapshot;
      }).pipe(Effect.provide(f.main));
      const transferred = yield* Effect.gen(function* () {
        const main = yield* SqlClient.SqlClient;
        const bots = yield* BotDatabase.BotDatabase;
        assert.lengthOf(
          yield* bots`SELECT 1 FROM effect_sql_migrations WHERE migration_id = 36`,
          1,
        );
        yield* transferLegacyBots();
        for (const [table, rows] of Object.entries(before)) {
          assert.deepStrictEqual(
            yield* bots`SELECT * FROM ${bots(table)}`,
            rows.map((row) => ({
              ...row,
              ...(table === "bots" && head === 78 ? { appearance_json: null } : {}),
              ...(table === "bots"
                ? {
                    mcp_grant_revision: 0,
                    mcp_own_codex_servers: 0,
                    home_access: "read",
                    task_limit: 5,
                  }
                : {}),
              ...(table === "bot_project_contexts" ? { kind: "project" } : {}),
              ...(table === "bot_tasks" && head < 83 ? { allow_changes: 0 } : {}),
              ...(table === "bot_tasks"
                ? {
                    return_home_run_id: null,
                    return_home_message_id: null,
                    return_finished_at: null,
                    model_selection_json: null,
                    diagnoses_task_id: null,
                    diagnoses_run_id: null,
                    by_hand: 0,
                    watch: 0,
                    quiet: 0,
                    branch: null,
                    base_branch: null,
                    worktree_state: null,
                    unfinished_work: 0,
                    setup_signature: null,
                    acceptance_json: null,
                    stop_unanswered_run_id: null,
                    watch_surfaced: 0,
                    watch_decision: null,
                  }
                : {}),
              ...(table === "bot_learning_revisions"
                ? {
                    activated_at:
                      "status" in row && row.status === "active" && "decided_at" in row
                        ? row.decided_at
                        : null,
                    restored_from: null,
                    reinforced_at: null,
                  }
                : {}),
            })),
          );
        }
        if (head >= 80) {
          assert.deepStrictEqual(yield* bots`SELECT * FROM bot_routines ORDER BY task_id`, [
            {
              task_id: "converted",
              bot_id: null,
              bot_session_at: null,
              schedule_revision: 12,
              bot_allow_changes: 0,
              created_by_thread_id: null,
              bot_watch: 0,
            },
            {
              task_id: "routine",
              bot_id: "bot",
              bot_session_at: "session",
              schedule_revision: 9,
              bot_allow_changes: head >= 83 ? 1 : 0,
              created_by_thread_id: null,
              bot_watch: 0,
            },
          ]);
          const [routine] = yield* main`SELECT * FROM scheduled_tasks WHERE task_id = 'routine'`;
          assert.equal(routine?.last_run_status, "running");
          assert.equal(routine?.run_count, 3);
        }
        // Even the merged fork's displaced 082 must not stand in for executing upstream 078.
        yield* main`CREATE INDEX IF NOT EXISTS idx_orch_events_correlation_id ON orchestration_events(correlation_id)`;
        assert.deepStrictEqual(
          yield* runMigrations(),
          migrationManifest.filter(([id]) => id >= 78),
        );
        assert.deepStrictEqual(
          yield* main`SELECT name FROM sqlite_master WHERE name = 'idx_orch_events_correlation_id'`,
          [],
        );
        // A later upstream migration uses its normal ledger without any Bot reservation.
        const run = Migrator.make({});
        yield* run({
          loader: Migrator.fromRecord({
            [`${laterMigrationId}_TestLaterUpstream`]: main`CREATE TABLE later_upstream(value TEXT)`,
          }),
        });
        assert.deepStrictEqual(
          yield* main`SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= 78 ORDER BY migration_id`,
          [
            ...migrationManifest
              .filter(([id]) => id >= 78)
              .map(([migration_id, name]) => ({ migration_id, name })),
            { migration_id: laterMigrationId, name: "TestLaterUpstream" },
          ],
        );
        const copied: Record<string, ReadonlyArray<object>> = {};
        for (const table of [...tables, "bot_routines"])
          copied[table] = yield* bots`SELECT * FROM ${bots(table)}`;
        return { copied, schedules: yield* main`SELECT * FROM scheduled_tasks ORDER BY task_id` };
      }).pipe(Effect.provide(f.both));
      for (let startup = 0; startup < 2; startup++) {
        yield* Effect.gen(function* () {
          const bots = yield* BotDatabase.BotDatabase;
          const main = yield* SqlClient.SqlClient;
          for (const [table, rows] of Object.entries(transferred.copied)) {
            assert.deepStrictEqual(yield* bots`SELECT * FROM ${bots(table)}`, rows);
          }
          assert.deepStrictEqual(
            yield* main`SELECT * FROM scheduled_tasks ORDER BY task_id`,
            transferred.schedules,
          );
          assert.deepStrictEqual(yield* main`SELECT * FROM later_upstream`, []);
          assert.deepStrictEqual(
            yield* main`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`,
            [
              ...migrationManifest.map(([migration_id, name]) => ({ migration_id, name })),
              { migration_id: laterMigrationId, name: "TestLaterUpstream" },
            ],
          );
          assert.deepStrictEqual(yield* main`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
          assert.deepStrictEqual(yield* bots`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
          assert.deepStrictEqual(yield* main`PRAGMA foreign_key_check`, []);
          assert.deepStrictEqual(yield* bots`PRAGMA foreign_key_check`, []);
          assert.deepStrictEqual(
            yield* main`SELECT name FROM sqlite_master WHERE name LIKE 'bot%'`,
            [],
          );
        }).pipe(Effect.provide(SqlitePersistence.layerFromPath(f.mainPath)));
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("retries a committed copy after source cleanup was interrupted", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const main = yield* SqlClient.SqlClient;
      const bots = yield* BotDatabase.BotDatabase;
      yield* seedLegacy(82);
      yield* main`CREATE TRIGGER stop_cleanup BEFORE DELETE ON effect_sql_migrations BEGIN SELECT RAISE(ABORT, 'injected cleanup interruption'); END`;
      const failed = yield* transferLegacyBots().pipe(Effect.result);
      assert.equal(failed._tag, "Failure");
      assert.lengthOf(yield* main`SELECT * FROM bot_tasks`, 4);
      assert.lengthOf(yield* bots`SELECT * FROM bot_tasks`, 4);
      assert.lengthOf(yield* main`SELECT * FROM effect_sql_migrations WHERE migration_id >= 78`, 5);
      yield* main`DROP TRIGGER stop_cleanup`;
    }).pipe(Effect.provide(f.both));
    yield* Effect.gen(function* () {
      const bots = yield* BotDatabase.BotDatabase;
      const main = yield* SqlClient.SqlClient;
      assert.lengthOf(yield* bots`SELECT * FROM bot_learning_revisions`, 5);
      assert.deepStrictEqual(
        yield* main`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`,
        migrationManifest.map(([migration_id, name]) => ({ migration_id, name })),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerFromPath(f.mainPath)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([
  "history",
  "schema",
  "target",
  "unknown-suffix",
  "task-mode",
  "routine-mode",
  "routine-schema",
  "task-schema",
  "routine-target",
  "journal",
])("retains both databases when %s is ambiguous", (fault) =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* Effect.gen(function* () {
      const main = yield* SqlClient.SqlClient;
      const bots = yield* BotDatabase.BotDatabase;
      yield* seedLegacy(83);
      if (fault === "history")
        yield* main`UPDATE effect_sql_migrations SET name = 'Unknown' WHERE migration_id = 80`;
      if (fault === "schema") yield* main`ALTER TABLE bot_tasks ADD COLUMN unknown_data TEXT`;
      if (fault === "target")
        yield* bots`INSERT INTO bots SELECT 'bot', 'Conflicting', '', '{}', 'automatic', 'created', 'updated', NULL, NULL, 0, 0, 'read', 5`;
      if (fault === "unknown-suffix")
        yield* main`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (84, 'Unknown')`;
      if (fault === "task-mode") yield* main`UPDATE bot_tasks SET allow_changes = 2`;
      if (fault === "routine-mode")
        yield* main`UPDATE scheduled_tasks SET bot_allow_changes = 'true'`;
      if (fault === "routine-schema") {
        yield* main`ALTER TABLE scheduled_tasks DROP COLUMN bot_allow_changes`;
        yield* main`ALTER TABLE scheduled_tasks ADD COLUMN bot_allow_changes TEXT NOT NULL DEFAULT '0'`;
      }
      if (fault === "task-schema") yield* main`ALTER TABLE bot_tasks DROP COLUMN allow_changes`;
      if (fault === "routine-target")
        yield* bots`INSERT INTO bot_routines (task_id, bot_id, bot_session_at, schedule_revision, bot_allow_changes) VALUES ('routine', 'bot', 'session', 9, 0)`;
      if (fault === "journal")
        yield* bots`INSERT INTO bot_routine_intent (singleton, task_id, query, parameters_json, schedule_revision, removing) VALUES (1, 'routine', 'SELECT 1', '[]', 9, 0)`;
      const failed = yield* transferLegacyBots().pipe(Effect.result);
      assert.equal(failed._tag, "Failure");
      assert.include(String(failed), "Cannot transfer legacy Bots");
      assert.lengthOf(yield* main`SELECT * FROM bot_learning_revisions`, 5);
      assert.lengthOf(
        yield* main`SELECT * FROM effect_sql_migrations WHERE migration_id >= 78`,
        fault === "unknown-suffix" ? 7 : 6,
      );
    }).pipe(Effect.provide(f.both));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([false, true])(
  "starts fresh or upstream-only databases (upstream-only: %s) repeatedly",
  (upstreamOnly) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      if (upstreamOnly) yield* runMigrations().pipe(Effect.provide(f.main));
      for (let startup = 0; startup < 2; startup++) {
        yield* Effect.gen(function* () {
          const main = yield* SqlClient.SqlClient;
          const bots = yield* BotDatabase.BotDatabase;
          assert.deepStrictEqual(
            yield* main`SELECT name FROM sqlite_master WHERE name LIKE 'bot%'`,
            [],
          );
          assert.deepStrictEqual(yield* bots`SELECT * FROM bots`, []);
          assert.deepStrictEqual(
            yield* main`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`,
            migrationManifest.map(([migration_id, name]) => ({ migration_id, name })),
          );
        }).pipe(Effect.provide(SqlitePersistence.layerFromPath(f.mainPath)));
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);
