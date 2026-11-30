import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import type { DatabaseMigrationProgress as Progress } from "@t3tools/contracts";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";

import { forkMigrationManifest } from "./ForkMigrations.ts";
import { hasPendingMigrations, migrationManifest, runMigrations } from "./Migrations.ts";

const v2Migrations = migrationManifest.filter(([id]) => id >= 55);
const newerMigrationId = Math.max(...migrationManifest.map(([id]) => id)) + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect.each(["fresh", 78] as const)(
    "adds delegated recovery indexes from %s without changing projection data",
    (previousMigrationId) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({
          toMigrationInclusive: previousMigrationId === "fresh" ? undefined : previousMigrationId,
        });
        const beforeHistory = yield* sql`
        SELECT * FROM effect_sql_migrations WHERE migration_id <= 78 ORDER BY migration_id
      `;
        const payloads = [
          "invalid JSON",
          "{}",
          JSON.stringify({
            lineage: { relationshipToParent: "subagent", parentThreadId: "parent" },
            forkedFrom: { type: "node" },
            delegatedCompletion: { delivery: {} },
          }),
          JSON.stringify({
            lineage: { relationshipToParent: "fork", parentThreadId: "parent" },
            forkedFrom: { type: "node" },
            delegatedCompletion: { delivery: "pending" },
          }),
          JSON.stringify({
            lineage: { relationshipToParent: "subagent" },
            forkedFrom: { type: "node" },
            delegatedCompletion: { delivery: null },
          }),
          JSON.stringify({
            lineage: { relationshipToParent: "subagent", parentThreadId: "parent" },
            forkedFrom: { type: "thread" },
          }),
        ];
        for (const [id, payload] of payloads.entries()) {
          yield* sql`
          INSERT INTO orchestration_v2_projection_threads
            (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
             created_at, updated_at, payload_json)
          VALUES (${`thread-${id}`}, 'project', 'title', 'codex', 'full-access', 'default',
                  '2026-11-05', '2026-11-05', ${payload})
        `;
          yield* sql`
          INSERT INTO orchestration_v2_projection_runs
            (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
          VALUES (${`run-${id}`}, ${`thread-${id}`}, 1, 'codex', 'completed', '2026-11-05', ${payload})
        `;
        }
        const threads =
          yield* sql`SELECT * FROM orchestration_v2_projection_threads ORDER BY thread_id`;
        const runs = yield* sql`SELECT * FROM orchestration_v2_projection_runs ORDER BY run_id`;

        yield* runMigrations();
        assert.deepStrictEqual(
          yield* sql`
          SELECT thread_id, json_extract(payload_json, '$.lineage.parentThreadId') AS parent_id
          FROM orchestration_v2_projection_threads
          INDEXED BY orchestration_v2_projection_threads_subagent_result_idx
          WHERE CASE WHEN json_valid(payload_json) THEN
            json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'
            AND json_extract(payload_json, '$.lineage.parentThreadId') IS NOT NULL
            AND json_extract(payload_json, '$.forkedFrom.type') = 'node'
            ELSE 0 END
        `,
          [{ thread_id: "thread-2", parent_id: "parent" }],
        );
        assert.deepStrictEqual(
          yield* sql`
          SELECT thread_id FROM orchestration_v2_projection_runs
          INDEXED BY orchestration_v2_projection_runs_delegated_delivery_idx
          WHERE CASE WHEN json_valid(payload_json)
            THEN json_type(payload_json, '$.delegatedCompletion.delivery') = 'object'
            ELSE 0 END
        `,
          [{ thread_id: "thread-2" }],
        );
        assert.deepStrictEqual(yield* history, migrationManifest);
        assert.deepStrictEqual(
          yield* sql`SELECT * FROM effect_sql_migrations WHERE migration_id <= 78 ORDER BY migration_id`,
          beforeHistory,
        );
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.deepStrictEqual(yield* runMigrations(), []);
        // Later migrations may add columns; every value the rows had stays as it was.
        const columnsOf = (
          rows: ReadonlyArray<Record<string, unknown>>,
          like: ReadonlyArray<Record<string, unknown>>,
        ) =>
          rows.map((row) =>
            Object.fromEntries(Object.keys(like[0] ?? {}).map((key) => [key, row[key]])),
          );
        assert.deepStrictEqual(
          columnsOf(
            yield* sql`SELECT * FROM orchestration_v2_projection_threads ORDER BY thread_id`,
            threads,
          ),
          columnsOf(threads, threads),
        );
        assert.deepStrictEqual(
          columnsOf(
            yield* sql`SELECT * FROM orchestration_v2_projection_runs ORDER BY run_id`,
            runs,
          ),
          columnsOf(runs, runs),
        );
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the real upstream migration at 78 and Bot schema out of T3", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        migrationManifest.find(([id]) => id === 78),
        [78, "DropOrchestrationEventCorrelationIndex"],
      );
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      assert.deepStrictEqual(yield* sql`SELECT name FROM sqlite_master WHERE name LIKE 'bot%'`, []);
      const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(scheduled_tasks)`;
      for (const name of ["bot_id", "bot_session_at", "schedule_revision", "bot_allow_changes"]) {
        assert.notInclude(
          columns.map((column) => column.name),
          name,
        );
      }
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
  it.effect.each([55, 79])("refuses to start when another migration took V2 id %s", (id) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: id - 1 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${id}, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: id - 1 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      const name = migrationManifest.find(([migrationId]) => migrationId === id)?.[1];
      assert.include(String(exit), `${id}_${name} (recorded: FutureMainMigration)`);
      assert.deepStrictEqual(yield* history, before);
      if (id === 55) assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when a later id would skip V2 migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'FutureMainMigration')
      `;
      const before = yield* history;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      for (const [id, name] of v2Migrations) {
        assert.include(String(exit), `${id}_${name} (recorded: nothing)`);
      }
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 54, then rechecks it without a write lock", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      const current = yield* Ref.make<Progress | null>(null);
      const steps: Array<Progress | null> = [];
      const loggedSteps: Array<Progress | null> = [];
      let output = "";
      const pretty = Logger.consolePretty({ mode: "tty", colors: false });
      const logger = Logger.make((options) => {
        pretty.log(options);
        if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
          steps.push(Ref.getUnsafe(current));
          loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
        }
      });
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
          Effect.provideService(Console.Console, {
            ...globalThis.console,
            log: (...args) => {
              output += `${NodeUtil.format(...args)}\n`;
            },
          }),
        ),
        v2Migrations,
      );
      assert.deepStrictEqual(
        steps,
        v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
      );
      assert.deepStrictEqual(loggedSteps, steps);
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
        [],
      );
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);

      // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([54, 77])(
    "drops the unused correlation index from migration %s and keeps correlation values",
    (previousMigrationId) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: previousMigrationId });
        const previousHistory = yield* history;
        yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json
        )
        VALUES (
          'event-1', 'thread', 'thread-1', 0, 'thread.created', '2026-01-01T00:00:00.000Z',
          'command-1', NULL, 'correlation-1', 'client', '{}', '{}'
        )
      `;

        assert.deepStrictEqual(
          yield* runMigrations(),
          migrationManifest.filter(([id]) => id > previousMigrationId),
        );
        assert.deepStrictEqual((yield* history).slice(0, previousHistory.length), previousHistory);
        assert.deepStrictEqual(yield* runMigrations(), []);

        const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'orchestration_events' AND sql IS NOT NULL
      `;
        const indexNames = indexes.map((row) => row.name);
        assert.notInclude(indexNames, "idx_orch_events_correlation_id");
        for (const kept of [
          "idx_orch_events_stream_version",
          "idx_orch_events_stream_sequence",
          "idx_orch_events_command_id",
          "idx_orchestration_events_agent_stream_sequence",
        ]) {
          assert.include(indexNames, kept);
        }
        const events = yield* sql<{ readonly correlation_id: string | null }>`
        SELECT correlation_id FROM orchestration_events WHERE event_id = 'event-1'
      `;
        assert.deepStrictEqual(events, [{ correlation_id: "correlation-1" }]);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([30, 54])("still starts with a site-local migration at id %s", (id) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        UPDATE effect_sql_migrations SET name = 'SiteLocalMigration' WHERE migration_id = ${id}
      `;

      assert.deepStrictEqual(yield* runMigrations(), v2Migrations);
      assert.isAbove(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("only checks V2 migrations within the requested limit", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 55 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (56, 'SiteLocalMigration'), (${newerMigrationId}, 'NewerV2Migration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 55 }), []);
      const exit = yield* Effect.exit(runMigrations({ toMigrationInclusive: 56 }));
      assert.isTrue(Exit.isFailure(exit));
      assert.include(
        String(exit),
        "56_RemoveRedundantProjectionIndexes (recorded: SiteLocalMigration)",
      );
      assert.notInclude(String(exit), "57_ScheduledTaskWebhooks");
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 81 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 84),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("reapplies peer link migrations whose ledger rows are missing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 72 });
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id BETWEEN 70 AND 72`;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 70),
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("still starts after a newer build recorded a later V2 migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

describe("fork migrations", () => {
  const forkHistory = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql`SELECT 1 FROM sqlite_master WHERE name = 'fork_sql_migrations'`;
    if (tables.length === 0) return undefined;
    const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
      SELECT migration_id, name FROM fork_sql_migrations ORDER BY migration_id
    `;
    return rows.map((row) => [row.migration_id, row.name] as const);
  });
  const areas = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql`SELECT project_id, area FROM projection_projects ORDER BY project_id`;
  });
  const insertProject = (projectId: string) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at
        ) VALUES (
          ${projectId}, 'Project', '/tmp/project', '[]',
          '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'
        )
      `;
    });

  it.effect("keeps upstream ids upstream and records fork migrations in their own ledger", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      yield* insertProject("project-1");

      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* forkHistory, forkMigrationManifest);
      assert.deepStrictEqual(yield* areas, [{ project_id: "project-1", area: null }]);
      assert.isFalse(yield* hasPendingMigrations());
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* forkHistory, forkMigrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("moves a pre-ledger fork row out of the upstream ledger and keeps areas", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // What fork builds before the fork ledger left behind.
      yield* runMigrations({ toMigrationInclusive: 96 });
      yield* sql`ALTER TABLE projection_projects ADD COLUMN area TEXT`;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (97, 'ProjectionProjectsArea')`;
      yield* insertProject("project-1");
      yield* insertProject("project-2");
      yield* sql`UPDATE projection_projects SET area = 'Work' WHERE project_id = 'project-1'`;
      assert.isTrue(yield* hasPendingMigrations());

      // Partial runs leave the fork ledger and the legacy row alone.
      yield* runMigrations({ toMigrationInclusive: 96 });
      assert.strictEqual(yield* forkHistory, undefined);
      assert.deepStrictEqual((yield* history).at(-1), [97, "ProjectionProjectsArea"]);

      yield* runMigrations();
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.deepStrictEqual(yield* forkHistory, forkMigrationManifest);
      assert.deepStrictEqual(yield* areas, [
        { project_id: "project-1", area: "Work" },
        { project_id: "project-2", area: null },
      ]);
      assert.isFalse(yield* hasPendingMigrations());
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("never removes another migration recorded at the legacy fork id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 96 });
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 97`;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (97, 'FutureUpstreamMigration')`;

      yield* Effect.exit(runMigrations());

      const recorded = yield* sql`SELECT name FROM effect_sql_migrations WHERE migration_id = 97`;
      assert.deepStrictEqual(recorded, [{ name: "FutureUpstreamMigration" }]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses fork history this build does not know", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`INSERT INTO fork_sql_migrations (migration_id, name) VALUES (2, 'NewerForkMigration')`;
      // Validation runs before the legacy row is released, so a refused start changes nothing.
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 97`;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (97, 'ProjectionProjectsArea')`;
      const before = yield* history;
      const newer = yield* Effect.exit(runMigrations());
      assert.isTrue(Exit.isFailure(newer));
      assert.include(String(newer), "2_NewerForkMigration");
      assert.deepStrictEqual(yield* history, before);

      yield* sql`DELETE FROM fork_sql_migrations`;
      yield* sql`INSERT INTO fork_sql_migrations (migration_id, name) VALUES (1, 'OtherForkMigration')`;
      const diverged = yield* Effect.exit(runMigrations());
      assert.isTrue(Exit.isFailure(diverged));
      assert.include(String(diverged), "1_OtherForkMigration");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
