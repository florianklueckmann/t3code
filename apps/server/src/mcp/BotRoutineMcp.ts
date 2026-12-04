import {
  type BotId,
  type OrchestratorMcpScheduleTaskInput,
  type OrchestratorMcpUpdateScheduledTaskInput,
  OrchestratorMcpFailure,
  type ProjectId,
  type RuntimeMode,
  type ScheduledTask,
  type ScheduledTaskId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as BotService from "../bots/BotService.ts";
import {
  BOT_ROUTINE_RUNTIME_MODE,
  BotRoutineTarget,
  WATCH_NEEDS_RECURRING,
} from "../scheduledTasks/BotRoutineTarget.ts";
import { isSameSchedule } from "../scheduledTasks/Schedule.ts";
import * as BotRoutineTasks from "../scheduledTasks/BotRoutineTasks.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { runtimeModeRank } from "./delegatedTaskModes.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import {
  assertManagesScheduledTask,
  isBotRoutine,
  scheduledTaskAccess,
  scheduledTaskFailure,
} from "./threadAccess.ts";

export { scheduledTaskFailure };

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

function normalizeBrief(prompt: string): string {
  return prompt.trim().replace(/\s+/g, " ");
}

/** Reads times as the scheduler stores them: an offset-free time is UTC, not local time. */
function sameInstant(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  const [x, y] = [DateTime.make(a), DateTime.make(b)];
  return (
    Option.isSome(x) &&
    Option.isSome(y) &&
    DateTime.toEpochMillis(x.value) === DateTime.toEpochMillis(y.value)
  );
}

const WATCH_NEEDS_NO_CHANGES =
  "A watch reads and reports only, so it cannot have allowChanges. Leave allowChanges off, or drop watch.";

export const summaryFields = (task: ScheduledTask) => ({
  ...(task.bot === undefined
    ? {}
    : {
        botId: task.bot.botId,
        allowChanges: task.bot.allowChanges ?? false,
        ...(task.bot.watch === true ? { watch: true } : {}),
      }),
  ...(task.bot?.sessionAt == null ? {} : { sessionAt: task.bot.sessionAt }),
});

export const refuseHomeSchedule = (projectId: ProjectId, botId: BotId | undefined) =>
  BotRoutineTasks.isRefusedBotHomeSchedule(projectId, botId)
    ? Effect.fail(invalid(BotRoutineTasks.BOT_HOME_SCHEDULE_ERROR))
    : Effect.void;

export const refuseSchedule = Effect.fn("BotRoutineMcp.refuseSchedule")(function* (
  input: OrchestratorMcpScheduleTaskInput,
  runtimeMode: RuntimeMode,
) {
  if (input.sessionAt !== undefined && input.botId === undefined) {
    return yield* invalid("sessionAt needs botId.");
  }
  if (input.allowChanges !== undefined && input.botId === undefined) {
    return yield* invalid("allowChanges needs botId.");
  }
  if (input.watch !== undefined && input.botId === undefined) {
    return yield* invalid("watch needs botId.");
  }
  if (input.watch === true && input.allowChanges === true) {
    return yield* invalid(WATCH_NEEDS_NO_CHANGES);
  }
  if (input.watch === true && input.schedule.type === "once") {
    return yield* invalid(WATCH_NEEDS_RECURRING);
  }
  if (
    input.botId !== undefined &&
    (input.freshSession === true || input.bindToCurrentThread === true)
  ) {
    return yield* invalid("Bot routines need a new thread for each run.");
  }
  // A routine runs in full access, so only a caller with full access may set one up.
  if (
    input.botId !== undefined &&
    runtimeModeRank(BOT_ROUTINE_RUNTIME_MODE) > runtimeModeRank(runtimeMode)
  ) {
    return yield* invalid("Bot routines run in full access, which is above this thread's mode.");
  }
});

export const refuseUpdate = Effect.fn("BotRoutineMcp.refuseUpdate")(function* (
  input: OrchestratorMcpUpdateScheduledTaskInput,
  existing: ScheduledTask,
) {
  if (
    existing.bot !== undefined &&
    (input.freshSession === true || input.bindToCurrentThread === true)
  ) {
    return yield* invalid("Bot routines need a new thread for each run.");
  }
  if (input.allowChanges !== undefined && existing.bot === undefined) {
    return yield* invalid("allowChanges needs a Bot routine.");
  }
  if (input.watch !== undefined && existing.bot === undefined) {
    return yield* invalid("watch needs a Bot routine.");
  }
  if (
    input.watch === true &&
    (input.allowChanges ?? existing.bot?.allowChanges ?? false) === true
  ) {
    return yield* invalid(WATCH_NEEDS_NO_CHANGES);
  }
  if (input.watch === true && (input.schedule ?? existing.schedule).type === "once") {
    return yield* invalid(WATCH_NEEDS_RECURRING);
  }
});

export const scheduleBotField = (input: OrchestratorMcpScheduleTaskInput) =>
  input.botId === undefined
    ? {}
    : {
        bot: {
          botId: input.botId,
          sessionAt: input.sessionAt ?? null,
          allowChanges: input.allowChanges ?? false,
          watch: input.watch ?? false,
        },
      };

export const updateBotField = (
  input: OrchestratorMcpUpdateScheduledTaskInput,
  existing: ScheduledTask,
) =>
  existing.bot === undefined
    ? {}
    : {
        // An omitted watch is left to the save, which ends it when the routine becomes one-time.
        bot: {
          botId: existing.bot.botId,
          sessionAt: existing.bot.sessionAt ?? null,
          allowChanges: input.allowChanges ?? existing.bot.allowChanges ?? false,
          ...(input.watch === undefined ? {} : { watch: input.watch }),
        },
      };

export const make = Effect.fn("BotRoutineMcp.make")(function* () {
  const botRoutines = yield* BotRoutineTarget;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const scheduledTaskOwners = { bots: yield* BotService.BotService, scheduledTasks };

  /**
   * A live routine of this Bot and project with the same brief, schedule, start time and
   * changes setting, so an agent that schedules a routine twice gets the first one back.
   */
  const findScheduledBotRoutine = Effect.fn("OrchestratorMcpService.findScheduledBotRoutine")(
    function* (routine: {
      readonly projectId: ProjectId;
      readonly botId: BotId;
      readonly prompt: string;
      readonly schedule: OrchestratorMcpScheduleTaskInput["schedule"];
      readonly sessionAt: string | null;
      readonly allowChanges: boolean;
      readonly watch: boolean;
    }) {
      const { schedule } = routine;
      if (schedule.type === "webhook") return undefined;
      const { tasks } = yield* scheduledTasks.list().pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: `Could not load scheduled tasks: ${error.message}`,
            }),
        ),
      );
      const brief = normalizeBrief(routine.prompt);
      return tasks.find(
        (task) =>
          // Deleted routines are gone from the list; a paused or used-up one has no next run.
          task.nextRunAt !== null &&
          task.projectId === routine.projectId &&
          task.bot?.botId === routine.botId &&
          (task.bot.allowChanges ?? false) === routine.allowChanges &&
          (task.bot.watch ?? false) === routine.watch &&
          sameInstant(task.bot.sessionAt ?? null, routine.sessionAt) &&
          (schedule.type === "once"
            ? task.schedule.type === "once" && sameInstant(task.schedule.runAt, schedule.runAt)
            : isSameSchedule(task.schedule, schedule)) &&
          normalizeBrief(task.prompt) === brief,
      );
    },
  );

  return {
    assertManages: (
      scope: McpInvocationScope,
      task: Parameters<typeof assertManagesScheduledTask>[2],
    ) => assertManagesScheduledTask(scheduledTaskOwners, scope, task),
    access: (scope: McpInvocationScope) => scheduledTaskAccess(scheduledTaskOwners, scope),
    isBotRoutine: (id: ScheduledTaskId) => isBotRoutine(scheduledTasks, id),
    /** A routine runs on its Bot's model; undefined for a plain task. */
    modelSelection: (botId: BotId | undefined, projectId: ProjectId) =>
      botId === undefined
        ? Effect.undefined
        : botRoutines.requireRunnable({ botId, projectId }).pipe(
            Effect.map((runnable) => runnable.modelSelection),
            Effect.mapError(invalid),
          ),
    /** The routine an enabled Bot routine request repeats, if it is already scheduled. */
    alreadyScheduled: (projectId: ProjectId, input: OrchestratorMcpScheduleTaskInput) =>
      input.botId === undefined || input.enabled === false
        ? Effect.undefined
        : findScheduledBotRoutine({
            projectId,
            botId: input.botId,
            prompt: input.prompt,
            schedule: input.schedule,
            sessionAt: input.sessionAt ?? null,
            allowChanges: input.allowChanges ?? false,
            watch: input.watch ?? false,
          }),
  };
});
