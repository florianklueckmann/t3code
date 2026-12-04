import {
  type CommandId,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationRecovery,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2FreshConversationPreparation,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { conversationRecoveryOffer } from "@t3tools/shared/conversationRecovery";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import { CommandPolicyV2, isActiveRun } from "./CommandPolicy.ts";
import { ContextHandoffServiceV2 } from "./ContextHandoffService.ts";
import {
  conversationRecoveryHandoffItems,
  freshConversationNotice,
  rewindKeptProviderTurn,
} from "./ConversationRecovery.ts";
import type { OrchestrationEffectRequestV2, PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import { OrchestratorDispatchError, OrchestratorProviderAdapterError } from "./Orchestrator.ts";
import type { OrchestratorDispatchTools } from "./OrchestratorFork.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "./ProviderAdapterRegistry.ts";

// A rewind, archive or delete means no turn will use the fresh start's summary.
export const freshSummaryCancellation = {
  effectTypes: ["conversation-recovery.summarize"],
  reason: "The thread no longer waits for this fresh conversation.",
} satisfies {
  readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
  readonly reason: string;
};

export const make = Effect.fn("ConversationRecoveryDispatch.make")(function* ({
  emit,
  mapDispatchError,
  nextTurnItemOrdinal,
  loadProjectionForCommand,
  readHandoffItems,
}: OrchestratorDispatchTools) {
  const commandPolicy = yield* CommandPolicyV2;
  const contextHandoffService = yield* ContextHandoffServiceV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projectionStore = yield* ProjectionStoreV2;
  const providerAdapters = yield* ProviderAdapterRegistryV2;

  /**
   * Records a recovery the next turn applies on the provider thread, so the native work happens
   * where the session is already loaded. A rewind hands the dropped runs' messages over now; a
   * fresh start prepares its summary in an effect the next turn's start waits behind.
   */
  const dispatchConversationRecover = Effect.fn("Orchestrator.dispatchConversationRecover")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "thread.conversation.recover" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const reject = (cause: string) =>
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause,
        });
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "providerThreads", "providerTurns", "contextHandoffs", "turnItems"],
        { turnItemTypes: ["error", "system_notice"] },
      );
      if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) {
        return yield* reject(`Thread ${command.threadId} is not active.`);
      }
      // Another click or client asked for the same fresh start, which may already hold a message
      // waiting for its summary.
      const pending = projection.providerThreads.find(
        (candidate) => candidate.id === projection.thread.activeProviderThreadId,
      )?.conversationRecovery;
      if (
        command.mode === "fresh" &&
        pending?.type === "fresh" &&
        pending.requestId !== undefined &&
        pending.prepared?.type !== "failed"
      ) {
        return;
      }
      if (projection.runs.some(isActiveRun)) {
        return yield* reject("Stop the running turn before recovering the conversation.");
      }
      const offer = conversationRecoveryOffer(projection.runs, projection.turnItems);
      const providerThreadId =
        command.mode === "rewind"
          ? offer?.refusedRun.providerThreadId
          : projection.thread.activeProviderThreadId;
      const providerThread = projection.providerThreads.find(
        (candidate) => candidate.id === providerThreadId,
      );
      if (command.mode === "rewind" && offer?.mode !== "rewind") {
        return yield* reject(
          "Only a conversation the provider just refused can be rewound, once per refusal. Start a fresh conversation instead.",
        );
      }
      if (providerThread?.nativeThreadRef == null) {
        return yield* reject("This thread has no provider conversation to recover yet.");
      }
      const latestRun = projection.runs.reduce<OrchestrationV2Run | undefined>(
        (latest, run) =>
          run.status !== "queued" && (latest === undefined || run.ordinal > latest.ordinal)
            ? run
            : latest,
        undefined,
      );
      if (latestRun === undefined) {
        return yield* reject("This thread has no provider conversation to recover yet.");
      }
      const now = yield* DateTime.now;
      let recovery: OrchestrationV2ConversationRecovery = {
        type: "fresh",
        requestId: command.commandId,
      };
      let { message, level } = freshConversationNotice(undefined);
      if (command.mode === "rewind" && offer !== null) {
        const capabilities = yield* providerAdapters.get(providerThread.providerInstanceId).pipe(
          Effect.flatMap((adapter) => adapter.getCapabilities()),
          Effect.mapError(
            (cause) =>
              new OrchestratorProviderAdapterError({
                commandId: command.commandId,
                providerInstanceId: providerThread.providerInstanceId,
                cause,
              }),
          ),
        );
        yield* mapDispatchError(command)(
          commandPolicy.ensureRollback({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: providerThread.providerInstanceId,
            capabilities,
          }),
        );
        const keptTurn = rewindKeptProviderTurn(
          projection,
          providerThread.id,
          offer.lastAcceptedRun,
        );
        const firstDroppedOrdinal = offer.lastAcceptedRun?.ordinal ?? 1;
        const droppedRuns = projection.runs.filter(
          (run) =>
            run.ordinal >= firstDroppedOrdinal &&
            run.status !== "queued" &&
            run.status !== "rolled_back",
        );
        const items = conversationRecoveryHandoffItems(
          yield* readHandoffItems(
            command.threadId,
            droppedRuns.map((run) => run.id),
          ),
        );
        // Their history went with the dropped turns: neither deliver nor count it as delivered.
        const droppedRunIds = new Set(droppedRuns.map((run) => run.id));
        for (const stale of projection.contextHandoffs) {
          if (
            stale.toProviderThreadId !== providerThread.id ||
            stale.status === "superseded" ||
            !droppedRunIds.has(stale.targetRunId)
          )
            continue;
          yield* emit(
            events,
            command,
          )({
            type: "context-handoff.updated",
            threadId: command.threadId,
            runId: stale.targetRunId,
            providerInstanceId: providerThread.providerInstanceId,
            occurredAt: now,
            payload: { ...stale, status: "superseded", updatedAt: now },
          });
        }
        if (items.length > 0) {
          const handoff = yield* contextHandoffService
            .prepareProviderHandoff({
              threadId: command.threadId,
              targetRunId: offer.refusedRun.id,
              transferId: null,
              fromProviderThreadIds: [
                ...new Set(droppedRuns.flatMap((run) => run.providerThreadId ?? [])),
              ],
              toProviderThreadId: providerThread.id,
              fromProviderInstanceId: providerThread.providerInstanceId,
              toProviderInstanceId: providerThread.providerInstanceId,
              coveredRunOrdinals: { from: firstDroppedOrdinal, to: offer.refusedRun.ordinal },
              strategy: "delta_since_target_last_seen",
              items,
              runs: projection.runs,
              createdAt: now,
            })
            .pipe(mapDispatchError(command));
          yield* emit(
            events,
            command,
          )({
            type: "context-handoff.updated",
            threadId: command.threadId,
            runId: offer.refusedRun.id,
            providerInstanceId: providerThread.providerInstanceId,
            occurredAt: now,
            payload: handoff,
          });
        }
        recovery = { type: "rewind", keepProviderTurnId: keptTurn?.id ?? null };
        const turns = droppedRuns.length === 1 ? "turn" : "turns";
        const messages = items.length === 1 ? "message" : "messages";
        message = `Rewound the conversation to before the last turn the provider accepted. Your next message continues from there with ${items.length} ${messages} from the ${droppedRuns.length} dropped ${turns} as context, without tool calls or their output.`;
        level = "info";
      } else {
        const summarize: PendingOrchestrationEffectV2 = {
          id: `effect:${command.commandId}:conversation-recovery.summarize`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "conversation-recovery.summarize",
            throughRunOrdinal: latestRun.ordinal,
          },
        };
        yield* Ref.update(effects, (existing) => [...existing, summarize]);
      }
      yield* emit(
        events,
        command,
      )({
        type: "provider-thread.updated",
        threadId: command.threadId,
        driver: providerThread.driver,
        providerInstanceId: providerThread.providerInstanceId,
        occurredAt: now,
        payload: { ...providerThread, conversationRecovery: recovery, updatedAt: now },
      });
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: latestRun.id,
        ...(latestRun.rootNodeId === null ? {} : { nodeId: latestRun.rootNodeId }),
        providerInstanceId: providerThread.providerInstanceId,
        occurredAt: now,
        payload: {
          id: idAllocator.derive.runSignalTurnItem({
            runId: latestRun.id,
            signal: `conversation-recovery:${command.commandId}`,
          }),
          threadId: command.threadId,
          runId: latestRun.id,
          nodeId: latestRun.rootNodeId,
          providerThreadId: providerThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: yield* nextTurnItemOrdinal(projection),
          status: "completed",
          title: recovery.type === "rewind" ? "Conversation rewound" : "Fresh conversation",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "system_notice",
          message,
          level,
          conversationRecovery: recovery.type,
        },
      });
    },
  );

  /** Writes what a fresh start prepared, unless the thread no longer waits for that fresh start. */
  const dispatchConversationSummaryRecord = Effect.fn(
    "Orchestrator.dispatchConversationSummaryRecord",
  )(function* (
    command: Extract<
      OrchestrationV2InternalCommand,
      { readonly type: "thread.conversation.summary.record" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    yield* settleFreshStart(command, events, (requestId) =>
      requestId === command.requestId ? command.prepared : undefined,
    );
  });

  /**
   * Settles fresh starts that wait for their summary: records what one prepared, or with "retire"
   * leaves the summary to the next turn's start, as before preparation existed.
   */
  const settleFreshStart = Effect.fn("Orchestrator.settleFreshStart")(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "thread.conversation.summary.record" | "thread.archive" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    settle: (
      requestId: CommandId,
    ) => OrchestrationV2FreshConversationPreparation | "retire" | undefined,
  ) {
    const projection = yield* projectionStore
      .getThreadRecords(command.threadId, ["providerThreads", "turnItems"], {
        turnItemTypes: ["system_notice"],
      })
      .pipe(mapDispatchError(command));
    if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) return;
    const now = yield* DateTime.now;
    for (const providerThread of projection.providerThreads) {
      const recovery = providerThread.conversationRecovery;
      const requestId =
        recovery?.type === "fresh" && recovery.prepared === undefined
          ? recovery.requestId
          : undefined;
      const outcome = requestId === undefined ? undefined : settle(requestId);
      if (requestId === undefined || outcome === undefined) continue;
      yield* settleOneFreshStart(
        command,
        events,
        projection,
        providerThread,
        requestId,
        outcome,
        now,
      );
    }
  });

  const settleOneFreshStart = Effect.fn("Orchestrator.settleOneFreshStart")(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "thread.conversation.summary.record" | "thread.archive" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    projection: Pick<OrchestrationV2ThreadProjection, "thread" | "turnItems">,
    providerThread: OrchestrationV2ProviderThread,
    requestId: CommandId,
    outcome: OrchestrationV2FreshConversationPreparation | "retire",
    now: DateTime.Utc,
  ) {
    // Writing a provider thread makes it the active one. Another provider took over since the
    // click, so this one's next turn summarizes at its start instead.
    const isActive = providerThread.id === projection.thread.activeProviderThreadId;
    const settled = isActive ? outcome : "retire";
    if (isActive) {
      yield* emit(
        events,
        command,
      )({
        type: "provider-thread.updated",
        threadId: command.threadId,
        driver: providerThread.driver,
        providerInstanceId: providerThread.providerInstanceId,
        occurredAt: now,
        payload: {
          ...providerThread,
          conversationRecovery:
            settled === "retire"
              ? { type: "fresh" }
              : { type: "fresh", requestId, prepared: settled },
          updatedAt: now,
        },
      });
    }
    const notice = projection.turnItems.find(
      (item) =>
        item.type === "system_notice" &&
        item.runId !== null &&
        item.id ===
          idAllocator.derive.runSignalTurnItem({
            runId: item.runId,
            signal: `conversation-recovery:${requestId}`,
          }),
    );
    if (notice?.type !== "system_notice" || notice.runId === null) return;
    const next =
      settled === "retire"
        ? {
            level: "info" as const,
            message: "Your next message starts a fresh conversation with a summary of this thread.",
          }
        : freshConversationNotice(settled);
    // A fresh start another provider left behind is retired again on every archive.
    if (notice.message === next.message) return;
    const { detail: _previousDetail, ...rest } = notice;
    yield* emit(
      events,
      command,
    )({
      type: "turn-item.updated",
      threadId: command.threadId,
      runId: notice.runId,
      ...(notice.nodeId === null ? {} : { nodeId: notice.nodeId }),
      providerInstanceId: providerThread.providerInstanceId,
      occurredAt: now,
      payload: { ...rest, ...next, updatedAt: now },
    });
  });

  return { dispatchConversationRecover, dispatchConversationSummaryRecord, settleFreshStart };
});
