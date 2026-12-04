import {
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2RunRestriction,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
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
import { hasLiveRun, OrchestratorProjectionError } from "./Orchestrator.ts";
import type { OrchestratorDispatchTools } from "./OrchestratorFork.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";

type MessageDispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> & {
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

export const make = Effect.fn("BotDispatch.make")(function* ({
  emit,
  mapDispatchError,
}: Pick<OrchestratorDispatchTools, "emit" | "mapDispatchError">) {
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
  const botDispatchAdmission = Effect.fn("BotDispatch.admission")(function* (
    command: OrchestrationV2ServerCommand,
  ) {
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

  return { dispatchThreadBotStamp, botDispatchAdmission };
});
