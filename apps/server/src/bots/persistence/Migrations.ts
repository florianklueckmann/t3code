import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import Bots from "./Migrations/001_Bots.ts";
import Appearance from "./Migrations/002_BotAppearance.ts";
import Tasks from "./Migrations/003_BotTasks.ts";
import Learning from "./Migrations/004_BotLearning.ts";
import RoutineChanges from "./Migrations/006_BotRoutineChanges.ts";
import Continuation from "./Migrations/009_BotContinuation.ts";
import HomeInput from "./Migrations/008_BotTaskHomeInput.ts";
import HomeReturn from "./Migrations/007_BotTaskHomeReturn.ts";
import TaskModelSelection from "./Migrations/010_BotTaskModelSelection.ts";
import Maintenance from "./Migrations/011_BotMaintenance.ts";
import MaintenanceReceipts from "./Migrations/012_BotMaintenanceReceipts.ts";
import MaintenanceNightly from "./Migrations/013_BotMaintenanceNightly.ts";
import HomeCheck from "./Migrations/014_BotHomeCheck.ts";
import McpGrants from "./Migrations/015_BotMcpGrants.ts";
import McpOwnServers from "./Migrations/016_BotMcpOwnServers.ts";

import ScheduledTaskProvenance from "./Migrations/017_ScheduledTaskProvenance.ts";
import FailureDiagnosis from "./Migrations/018_BotFailureDiagnosis.ts";
import LearningNotices from "./Migrations/019_BotLearningNotices.ts";
import HomeCheckEarly from "./Migrations/020_BotHomeCheckEarly.ts";
import Attention from "./Migrations/021_BotAttention.ts";
import McpGrantLevels from "./Migrations/022_BotMcpGrantLevels.ts";
import CalendarWrites from "./Migrations/023_BotCalendarWrites.ts";
import McpCalendarChoice from "./Migrations/024_BotMcpCalendarChoice.ts";
import LearningSuggestions from "./Migrations/025_BotLearningSuggestions.ts";
import Watch from "./Migrations/026_BotWatch.ts";
import Worktrees from "./Migrations/027_BotWorktrees.ts";
import LearningReinforced from "./Migrations/028_BotLearningReinforced.ts";
import Home from "./Migrations/029_BotHome.ts";
import TaskLimit from "./Migrations/030_BotTaskLimit.ts";
import HomeUpdates from "./Migrations/031_BotHomeUpdates.ts";
import WorktreeSlots from "./Migrations/032_BotWorktreeSlots.ts";
import DeletedBotHomes from "./Migrations/033_DeletedBotHomes.ts";
import WatchSurfaced from "./Migrations/035_BotWatchSurfaced.ts";
import WatchDecision from "./Migrations/036_BotWatchDecision.ts";
import TaskStopUnanswered from "./Migrations/034_BotTaskStopUnanswered.ts";
import Conversations from "./Migrations/037_BotConversations.ts";

const routines = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE bot_routines (
    task_id TEXT PRIMARY KEY,
    bot_id TEXT,
    bot_session_at TEXT,
    schedule_revision INTEGER NOT NULL
  )`;
  // Write ahead of T3 mutations; replay before any scheduler or client can observe either DB.
  yield* sql`CREATE TABLE bot_routine_intent (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    task_id TEXT NOT NULL,
    query TEXT NOT NULL,
    parameters_json TEXT NOT NULL,
    bot_id TEXT,
    bot_session_at TEXT,
    schedule_revision INTEGER NOT NULL,
    removing INTEGER NOT NULL
  )`;
});

const entries = [
  [1, "Bots", Bots],
  [2, "BotAppearance", Appearance],
  [3, "BotTasks", Tasks],
  [4, "BotLearning", Learning],
  [5, "BotRoutines", routines],
  [6, "BotRoutineChanges", RoutineChanges],
  [7, "BotTaskHomeReturn", HomeReturn],
  [8, "BotTaskHomeInput", HomeInput],
  [9, "BotContinuation", Continuation],
  [10, "BotTaskModelSelection", TaskModelSelection],
  [11, "BotMaintenance", Maintenance],
  [12, "BotMaintenanceReceipts", MaintenanceReceipts],
  [13, "BotMaintenanceNightly", MaintenanceNightly],
  [14, "BotHomeCheck", HomeCheck],
  [15, "BotMcpGrants", McpGrants],
  [16, "BotMcpOwnServers", McpOwnServers],
  [17, "ScheduledTaskProvenance", ScheduledTaskProvenance],
  [18, "BotFailureDiagnosis", FailureDiagnosis],
  [19, "BotLearningNotices", LearningNotices],
  [20, "BotHomeCheckEarly", HomeCheckEarly],
  [21, "BotAttention", Attention],
  [22, "BotMcpGrantLevels", McpGrantLevels],
  [23, "BotCalendarWrites", CalendarWrites],
  [24, "BotMcpCalendarChoice", McpCalendarChoice],
  [25, "BotLearningSuggestions", LearningSuggestions],
  [26, "BotWatch", Watch],
  [27, "BotWorktrees", Worktrees],
  [28, "BotLearningReinforced", LearningReinforced],
  [29, "BotHome", Home],
  [30, "BotTaskLimit", TaskLimit],
  [31, "BotHomeUpdates", HomeUpdates],
  [32, "BotWorktreeSlots", WorktreeSlots],
  [33, "DeletedBotHomes", DeletedBotHomes],
  [34, "BotTaskStopUnanswered", TaskStopUnanswered],
  [35, "BotWatchSurfaced", WatchSurfaced],
  [36, "BotWatchDecision", WatchDecision],
  [37, "BotConversations", Conversations],
] as const;
const run = Migrator.make({});

/** The recorded ledger, or undefined before the first migration; refuses a history this build does not know. */
const knownHistory = Effect.fn("BotDatabase.knownHistory")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return undefined;
  const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  if (
    history.some(
      (row, index) => row.migration_id !== entries[index]?.[0] || row.name !== entries[index]?.[1],
    )
  ) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message:
        "Unknown bots.sqlite migration history. Use the build that wrote it or report its history before upgrading.",
    });
  }
  return history;
});

/** Reads only, so a CLI process can decide whether it needs the owner's lock. */
export const hasPendingBotMigrations = Effect.fn("BotDatabase.hasPendingBotMigrations")(
  function* () {
    const history = yield* knownHistory();
    return history === undefined || history.length < entries.length;
  },
);

export const runMigrations = Effect.fn("BotDatabase.runMigrations")(function* () {
  yield* knownHistory();
  return yield* run({
    loader: Migrator.fromRecord(
      Object.fromEntries(entries.map(([id, name, migration]) => [`${id}_${name}`, migration])),
    ),
  });
});
