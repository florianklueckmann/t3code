import {
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2Run,
  type OrchestrationV2RunRestriction,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
  type RunId,
  isBotMaintenanceCompaction,
  isProviderNativeSubagentThread,
  mayBeBotHomeThreadId,
} from "@t3tools/contracts";
import { delegatedTaskProgress } from "@t3tools/provider-core/server/subagentProjection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Ref from "effect/Ref";

import {
  isDirectHomeInput,
  latestDirectHomeInput,
  MAINTENANCE_COMPACTION_SKIPPED,
} from "../bots/homeReturn.ts";
import { isActiveRun } from "./CommandPolicy.ts";
import { EventSinkV2 } from "./EventSink.ts";
import { OrchestratorDispatchError, OrchestratorProjectionError } from "./Orchestrator.ts";
import type { OrchestratorDispatchTools } from "./OrchestratorFork.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";

/** `message.dispatch` as the Orchestrator handles it, with the restriction a Bot's restricted run carries. */
export type MessageDispatch = Extract<
  OrchestrationV2Command,
  { readonly type: "message.dispatch" }
> & {
  readonly restriction?: OrchestrationV2RunRestriction;
};

// Maintenance gives way to any message that arrives before its provider starts compacting;
// once the provider has it, the message waits for the compaction instead.
export const yieldingMaintenanceCompaction = (
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
) => {
  const run = projection.runs.find(
    (candidate) =>
      (candidate.status === "preparing" || candidate.status === "starting") &&
      isBotMaintenanceCompaction(
        projection.messages.find((message) => message.id === candidate.userMessageId),
      ),
  );
  return run === undefined ? undefined : { runId: run.id, reason: MAINTENANCE_COMPACTION_SKIPPED };
};

export const botResultMessage = (
  command: Extract<OrchestrationV2ServerCommand, { type: "bot-task.result.deliver" }>,
): MessageDispatch => ({
  type: "message.dispatch",
  commandId: command.commandId,
  threadId: command.threadId,
  messageId: command.messageId,
  createdBy: "agent",
  creationSource: "server",
  text: command.text,
  attachments: [],
  notification: {
    source: { kind: "system" },
    outcome: "completed",
    summary: "Bot work result",
    detail: command.text,
  },
  dispatchMode: { type: "queue_after_active" },
});

export const restrictedRunMessage = (
  command: Extract<OrchestrationV2ServerCommand, { type: "restricted_run.start" }>,
): MessageDispatch => ({
  type: "message.dispatch",
  commandId: command.commandId,
  threadId: command.threadId,
  messageId: command.messageId,
  createdBy: "agent",
  creationSource: "server",
  text: command.text,
  attachments: [],
  dispatchMode: { type: "start_immediately" },
  restriction: command.restriction,
});

type CommandRef = Pick<OrchestrationV2ServerCommand, "commandId" | "type">;

const refuse = (command: CommandRef, cause: string) =>
  Effect.fail(
    new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause,
    }),
  );

const isRestrictedRun = (runs: ReadonlyArray<OrchestrationV2Run>, runId: RunId | undefined) =>
  runId !== undefined && runs.find((run) => run.id === runId)?.restriction !== undefined;

/** A steer or edit never joins a Bot maintenance run. */
export const refuseRestrictedTarget = (
  command: CommandRef,
  target: Pick<OrchestrationV2Run, "restriction"> | undefined,
) =>
  target?.restriction === undefined
    ? Effect.void
    : refuse(command, "Wait for the Bot's maintenance turn to finish; your message stays queued.");

/** A manual continuation would replay a restricted prompt as an ordinary run. */
export const refuseRestrictedRunResume = (
  command: MessageDispatch,
  runs: ReadonlyArray<OrchestrationV2Run>,
) =>
  isRestrictedRun(runs, command.manualContinuationOfRunId)
    ? refuse(command, "A Bot maintenance run cannot be resumed. Send a new message instead.")
    : Effect.void;

/**
 * An automatic continuation of a restricted run is accepted without work, like a stale automatic
 * continuation, so it is not retried.
 */
export const continuesRestrictedRun = (
  command: MessageDispatch,
  runs: ReadonlyArray<OrchestrationV2Run>,
) =>
  isRestrictedRun(runs, command.restartContinuationOfRunId) ||
  isRestrictedRun(runs, command.usageLimitContinuationOfRunId);

/** Maintenance leaves a settled or snoozed Home as the user left it. */
export const isMaintenanceMessage = (command: MessageDispatch) =>
  command.restriction !== undefined ||
  isBotMaintenanceCompaction({ ...command, id: command.messageId, role: "user" });

/** Input never joins a restricted run; it waits and starts as an ordinary run. */
export const queueInsteadOfRestrictedRun = <
  Mode extends { readonly type: string; readonly targetRunId?: RunId },
>(
  mode: Mode,
  runs: ReadonlyArray<OrchestrationV2Run>,
): Mode | { readonly type: "queue_after_active" } =>
  (mode.type === "steer_active" || mode.type === "restart_active") &&
  isRestrictedRun(runs, mode.targetRunId)
    ? { type: "queue_after_active" }
    : mode;

export const refuseQueuedRestrictedRun = (command: MessageDispatch) =>
  command.restriction === undefined
    ? Effect.void
    : refuse(command, "A restricted run starts only on an idle thread.");

/** A restricted run only reuses the Home's existing provider conversation. */
export const refuseRestrictedRunWithoutConversation = (
  command: MessageDispatch,
  reusesConversation: boolean,
) =>
  command.restriction === undefined || reusesConversation
    ? Effect.void
    : refuse(command, "A restricted run needs the Home's existing provider conversation.");

export const make = Effect.fn("BotDispatch.make")(function* ({
  emit,
  mapDispatchError,
  hasLiveRun,
}: Pick<OrchestratorDispatchTools, "emit" | "mapDispatchError" | "hasLiveRun">) {
  const eventSink = yield* EventSinkV2;
  const projectionStore = yield* ProjectionStoreV2;

  /** Records a Bot thread's Bot once; `updatedAt` stays, so lists keep their order. */
  const dispatchThreadBotStamp = Effect.fn("orchestrationV2.dispatch.threadBotStamp")(function* (
    command: Extract<OrchestrationV2InternalCommand, { readonly type: "thread.bot.stamp" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const { thread } = yield* projectionStore
      .getThreadRecords(command.threadId, [])
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
    if (thread.deletedAt !== null || thread.botId !== undefined) return;
    yield* emit(
      events,
      command,
    )({
      type: "thread.metadata-updated",
      threadId: command.threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: yield* DateTime.now,
      payload: { ...thread, botId: command.botId },
    });
  });

  const botResultAdmission = Effect.fn("Orchestrator.botResultAdmission")(function* (
    command: Extract<OrchestrationV2ServerCommand, { type: "bot-task.result.deliver" }>,
  ) {
    const home = yield* projectionStore
      .getThreadRecords(
        command.threadId,
        ["runs", "messages", "turnItems", "subagents", "providerThreads", "runtimeRequests"],
        { messageRoles: ["user"], turnItemTypes: ["user_message"] },
      )
      .pipe(mapDispatchError(command));
    const latest = home.runs.toSorted((left, right) => right.ordinal - left.ordinal)[0];
    const anchor = home.runs.find((run) => run.id === command.homeRunId);
    const message = home.messages.find((row) => row.id === anchor?.userMessageId);
    if (
      home.thread.id !== `bot-home:${command.botId}:${command.projectId}` ||
      home.thread.projectId !== command.projectId ||
      home.thread.deletedAt !== null ||
      home.thread.archivedAt !== null ||
      home.thread.settledOverride === "settled" ||
      isProviderNativeSubagentThread(home.thread) ||
      !isDirectHomeInput(message) ||
      latestDirectHomeInput(home)?.id !== command.homeMessageId ||
      command.sourceThreadId !== `bot-work:${command.taskId}`
    )
      return "dispose" as const;
    // Held user input still takes precedence; it must never be released by a result wake.
    if (home.runs.some((run) => run.status === "queued")) return "defer" as const;
    if (
      hasLiveRun(home) ||
      home.runtimeRequests.some((request) => request.status === "pending") ||
      delegatedTaskProgress(home).state === "waiting_for_children" ||
      home.providerThreads.some((thread) => (thread.pendingBackgroundTasks?.length ?? 0) > 0) ||
      home.thread.snoozedUntil != null
    )
      return "defer" as const;
    if (anchor?.status !== "completed" || latest?.status !== "completed") return "dispose" as const;
    const source = yield* projectionStore
      .getThreadRecords(
        command.sourceThreadId,
        ["runs", "messages", "subagents", "providerThreads"],
        { messageRoles: ["user"] },
      )
      .pipe(mapDispatchError(command));
    if (
      source.thread.projectId !== command.projectId ||
      source.thread.deletedAt !== null ||
      !source.runs.some(
        (run) =>
          run.id === command.resultRunId &&
          run.threadId === command.sourceThreadId &&
          run.status === "completed",
      )
    )
      return "dispose" as const;
    if (delegatedTaskProgress(source).state !== "result_available") return "defer" as const;
    return "deliver" as const;
  });

  // The caller captured the sequence before reading what the run acts on; any later event voids it.
  const idleAtSequenceAdmitted = Effect.fn("Orchestrator.idleAtSequenceAdmitted")(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      { type: "restricted_run.start" | "message.dispatch" }
    >,
    ifIdleAtSequence: number,
  ) {
    const sequence = yield* eventSink
      .latestSequence({ threadId: command.threadId })
      .pipe(mapDispatchError(command));
    if (sequence !== ifIdleAtSequence || !mayBeBotHomeThreadId(command.threadId)) return false;
    const home = yield* projectionStore
      .getThreadRecords(
        command.threadId,
        ["runs", "messages", "subagents", "providerThreads", "runtimeRequests"],
        { messageRoles: ["user"] },
      )
      .pipe(mapDispatchError(command));
    return (
      home.thread.deletedAt === null &&
      home.thread.archivedAt === null &&
      !isProviderNativeSubagentThread(home.thread) &&
      !home.runs.some((run) => run.status === "queued" || isActiveRun(run)) &&
      !home.runtimeRequests.some((request) => request.status === "pending") &&
      delegatedTaskProgress(home).state !== "waiting_for_children" &&
      !home.providerThreads.some((thread) => (thread.pendingBackgroundTasks?.length ?? 0) > 0)
    );
  });

  /** "defer" leaves the command for a later retry; "dispose" accepts it without work. */
  const botDispatchAdmission = Effect.fnUntraced(function* (command: OrchestrationV2ServerCommand) {
    const botAdmission =
      command.type === "bot-task.result.deliver" ? yield* botResultAdmission(command) : undefined;
    const idleGuarded =
      command.type === "restricted_run.start" || command.type === "message.dispatch"
        ? command
        : undefined;
    if (
      botAdmission === "defer" ||
      (idleGuarded?.ifIdleAtSequence !== undefined &&
        !(yield* idleAtSequenceAdmitted(idleGuarded, idleGuarded.ifIdleAtSequence)))
    )
      return "defer" as const;
    return botAdmission === "dispose" ? ("dispose" as const) : ("dispatch" as const);
  });

  /** A Bot task archives its work thread only while the run it delivered is still the latest. */
  // Untraced: it runs inside the archive's dispatch span, like the check it was inline.
  const refuseArchiveAfterNewerRun = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.archive" }>,
  ) {
    if (command.ifLatestRunId === undefined) return;
    const { runs } = yield* projectionStore
      .getThreadRecords(command.threadId, ["runs"])
      .pipe(mapDispatchError(command));
    const latest = runs.reduce<OrchestrationV2Run | undefined>(
      (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
      undefined,
    );
    if (latest?.id !== command.ifLatestRunId) {
      return yield* refuse(
        command,
        `Thread ${command.threadId} has a newer run than ${command.ifLatestRunId}.`,
      );
    }
  });

  return { dispatchThreadBotStamp, botDispatchAdmission, refuseArchiveAfterNewerRun };
});
