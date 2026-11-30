import {
  botHomeProjectId,
  type BotId,
  isBotHomeProjectId,
  managedRuntimeModeDenial,
  type ProjectId,
  type ScheduledTask,
  type ScheduledTaskBotTarget,
  ScheduledTaskError,
  type ScheduledTaskId,
  type ScheduledTaskUpsertInput,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotRoutineStore from "../bots/persistence/BotRoutineStore.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import {
  BOT_ROUTINE_RUNTIME_MODE,
  type BotRoutineOccurrence,
  BotRoutineTarget,
  WATCH_NEEDS_RECURRING,
} from "./BotRoutineTarget.ts";

export { BOT_ROUTINE_RUNTIME_MODE, type BotRoutineOccurrence };

export const BOT_HOME_SCHEDULE_ERROR =
  "This project holds a Bot's own Home, which runs only that Bot's routines. Pass that Bot's botId, or the projectId of another project.";

/** A Bot's own Home runs that Bot's routines and nothing else. */
export const isRefusedBotHomeSchedule = (projectId: ProjectId, botId: BotId | undefined) =>
  isBotHomeProjectId(projectId) && (botId === undefined || botHomeProjectId(botId) !== projectId);

export type ScheduledTaskAccess = (task: {
  readonly id: ScheduledTaskId;
  readonly botId: BotId | undefined;
  readonly createdByThreadId: ThreadId | null;
}) => Effect.Effect<void, ScheduledTaskError>;

/** The Bot a stored routine row adds to its task. */
export const routineBotField = (
  routine: BotRoutineStore.Routine | undefined,
  schedule: ScheduledTask["schedule"],
) =>
  routine?.bot_id == null
    ? {}
    : {
        bot: {
          botId: routine.bot_id,
          sessionAt: routine.bot_session_at,
          allowChanges: routine.bot_allow_changes === 1,
          // Older servers saved one-time watches; those run as plain routines.
          ...(routine.bot_watch === 1 && schedule.type !== "once" ? { watch: true } : {}),
        },
      };

function taskError(message: string, input?: { taskId?: ScheduledTaskId; cause?: unknown }) {
  return new ScheduledTaskError({
    message,
    ...(input?.taskId === undefined ? {} : { taskId: input.taskId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause }),
  });
}

const iso = (value: DateTime.DateTime) => DateTime.formatIso(DateTime.toUtc(value));

const localNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);

/** Bot routines inside the scheduled task service, which hands over its own row listing. */
export const make = Effect.fn("BotRoutineTasks.make")(function* <ListError>({
  listRows,
  notifyChanged,
}: {
  readonly listRows: () => Effect.Effect<ReadonlyArray<ScheduledTask>, ListError>;
  readonly notifyChanged: Effect.Effect<void>;
}) {
  const sql = yield* SqlClient.SqlClient;
  const routines = yield* BotRoutineStore.BotRoutineStore;
  const botTarget = yield* BotRoutineTarget;
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
  const requireBotRunnable = (
    bot: ScheduledTaskBotTarget,
    projectId: ProjectId,
    taskId: ScheduledTaskId,
  ) =>
    botTarget
      .requireRunnable({ botId: bot.botId, projectId, allowChanges: bot.allowChanges })
      .pipe(Effect.mapError((message) => taskError(message, { taskId })));

  /** The Bot a save stores and the model its runs use, or why the save is refused. */
  const resolveUpsertBot = Effect.fnUntraced(function* (
    input: ScheduledTaskUpsertInput,
    requestedBot: ScheduledTaskBotTarget | undefined,
    existingTask: ScheduledTask | null,
    id: ScheduledTaskId,
  ) {
    const bot: ScheduledTaskBotTarget | undefined =
      requestedBot === undefined
        ? undefined
        : {
            botId: requestedBot.botId,
            allowChanges: requestedBot.allowChanges ?? existingTask?.bot?.allowChanges ?? false,
            // A kept watch flag ends when the routine becomes one-time; asking for one is refused below.
            watch:
              input.schedule.type !== "once" &&
              (requestedBot.watch ?? existingTask?.bot?.watch ?? false),
            sessionAt:
              requestedBot.sessionAt == null
                ? null
                : iso(DateTime.makeUnsafe(requestedBot.sessionAt)),
          };
    if (bot !== undefined) {
      if (input.threadMode !== undefined && input.threadMode !== "new_thread") {
        return yield* taskError("Bot routines need a new thread for each run.", { taskId: id });
      }
      if (input.schedule.type === "webhook") {
        return yield* taskError("Bot routines run on a time schedule, not a webhook.", {
          taskId: id,
        });
      }
      if (input.bot?.watch === true && input.schedule.type === "once") {
        return yield* taskError(WATCH_NEEDS_RECURRING, { taskId: id });
      }
      if (
        bot.sessionAt != null &&
        (input.schedule.type !== "once" ||
          Date.parse(input.schedule.runAt) > Date.parse(bot.sessionAt))
      ) {
        return yield* taskError("An event time needs a one-time run at or before it.", {
          taskId: id,
        });
      }
      if (input.enabled) {
        const routineDenial = managedRuntimeModeDenial(
          managedPolicy.summary,
          BOT_ROUTINE_RUNTIME_MODE,
        );
        if (routineDenial !== undefined) return yield* taskError(routineDenial, { taskId: id });
      }
    }
    // Runs use the Bot's model at that time; storing it keeps the saved routine truthful.
    const botModel =
      bot !== undefined && input.enabled
        ? (yield* requireBotRunnable(bot, input.projectId, id)).modelSelection
        : undefined;
    return { bot, botModel };
  });

  /**
   * Hands one occurrence to the Bot task admission. Its key comes from the routine, its
   * revision and the due instant, so a retry or a crash replay admits the same task.
   */
  const dispatchRoutine = Effect.fn("ScheduledTaskService.dispatchRoutine")(function* (
    task: ScheduledTask,
    bot: ScheduledTaskBotTarget,
    occurrence: {
      readonly trigger: "scheduled" | "manual" | "webhook";
      readonly startedAt: DateTime.DateTime;
      readonly dueAt: DateTime.DateTime;
      readonly requestedBy: BotRoutineOccurrence["requestedBy"];
    },
  ) {
    const revision = yield* routines
      .get(task.id)
      .pipe(
        Effect.mapError((cause) =>
          taskError("Could not load schedule task.", { taskId: task.id, cause }),
        ),
      );
    const occurrenceKey =
      occurrence.trigger === "scheduled"
        ? `${task.id}:${revision?.schedule_revision ?? 0}:${DateTime.toEpochMillis(occurrence.dueAt)}`
        : `${task.id}:manual:${DateTime.toEpochMillis(occurrence.startedAt)}`;
    const admission = yield* botTarget
      .admit({
        scheduledTaskId: task.id,
        occurrenceKey,
        dueAt: iso(occurrence.dueAt),
        sessionAt: bot.sessionAt ?? null,
        allowChanges: bot.allowChanges ?? false,
        // A watch stays quiet unattended, which only a sealed No changes run may.
        watch: bot.watch === true && bot.allowChanges !== true,
        botId: bot.botId,
        projectId: task.projectId,
        title: task.title,
        prompt: task.prompt,
        ...(occurrence.requestedBy === undefined ? {} : { requestedBy: occurrence.requestedBy }),
      })
      .pipe(Effect.mapError((message) => taskError(message, { taskId: task.id })));
    if (admission._tag === "inactive") {
      yield* pauseRoutines({ taskId: task.id });
      return yield* taskError(`${admission.reason} The routine is paused until you resume it.`, {
        taskId: task.id,
      });
    }
    return admission._tag === "admitted" ? admission.workThreadId : null;
  });

  /** Pauses matching routines; their pending occurrences go with `next_run_at`. */
  const pauseRoutines = Effect.fn("ScheduledTaskService.pauseRoutines")(function* (
    target:
      | { readonly taskId: ScheduledTaskId }
      | { readonly botId: BotId; readonly projectId?: ProjectId | undefined },
  ) {
    const now = iso(yield* localNow);
    const taskId = "taskId" in target ? target.taskId : null;
    const botId = "botId" in target ? target.botId : null;
    const projectId = "botId" in target ? (target.projectId ?? null) : null;
    const matching = (yield* listRows().pipe(
      Effect.mapError((cause) => taskError("Could not list Bot routines.", { cause })),
    )).filter(
      (task) =>
        task.bot !== undefined &&
        task.enabled &&
        (taskId === null || task.id === taskId) &&
        (botId === null || task.bot.botId === botId) &&
        (projectId === null || task.projectId === projectId),
    );
    const paused = yield* Effect.forEach(matching, (task) =>
      routines
        .mutate(
          sql<{ readonly task_id: string }>`
        UPDATE scheduled_tasks SET enabled = 0, next_run_at = NULL, updated_at = ${now}
        WHERE task_id = ${task.id} RETURNING task_id
      `,
          { taskId: task.id, target: task.bot, bump: true },
        )
        .pipe(
          Effect.mapError((cause) => taskError("Could not pause the Bot's routines.", { cause })),
        ),
    );
    if (paused.length > 0) yield* notifyChanged;
  });

  return { dispatchRoutine, pauseRoutines, requireBotRunnable, resolveUpsertBot };
});
