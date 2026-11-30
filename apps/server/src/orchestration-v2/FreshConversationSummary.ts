import {
  type CommandId,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2TurnItem,
  type ProjectId,
  TextGenerationError,
  type ThreadId,
} from "@t3tools/contracts";
import {
  DEFAULT_HANDOFF_TOKEN_CAP,
  freshConversationTokenCap,
  handoffCoverage,
  type HandoffConversationSummary,
  handoffTokenCapConfig,
} from "@t3tools/provider-core/server/handoffBudget";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { conversationSummaryChunks } from "@t3tools/provider-core/server/textGenerationPrompts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import { contextBoundaryOrdinal } from "./contextBoundary.ts";
import {
  conversationRecoveryHandoffItems,
  freshConversationPlan,
  previousConversationSummary,
} from "./ConversationRecovery.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";

// The user waits on this before the turn starts; the CLI's own limit is longer.
const FRESH_CONVERSATION_SUMMARY_TIMEOUT = "2 minutes";

/** A fresh start the user asked for: its summary of the older messages and the notices it shows. */
export const make = Effect.fn("FreshConversationSummary.make")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectService.ProjectService;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const turnItemPositions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;

  /** Summarizes the older messages a fresh conversation would not hand over verbatim. */
  const summarizeFreshConversation = Effect.fn(
    "ProviderTurnStartService.summarizeFreshConversation",
  )(function* (input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly cwd: string;
    readonly runs: ReadonlyArray<OrchestrationV2Run>;
    readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
    readonly tokenCap: number;
    readonly previousSummary: HandoffConversationSummary | undefined;
  }) {
    const plan = freshConversationPlan({
      messages: ContextHandoffService.providerHandoffMessages(input.items, input.runs),
      coverage: handoffCoverage({
        threadId: input.threadId,
        coveredRunOrdinals: input.coveredRunOrdinals,
        items: input.items,
      }),
      tokenCap: input.tokenCap,
      previousSummary: input.previousSummary,
    });
    if (plan.type === "verbatim") return plan;
    if (plan.type === "reuse") return { type: "summary", summary: plan.summary } as const;
    const generated = yield* Effect.result(
      Effect.gen(function* () {
        const { settings } = resolveProjectSettings(
          yield* serverSettings.getSettings,
          input.projectId,
        );
        let summary = plan.previousSummary;
        for (const chunk of conversationSummaryChunks(plan.messages)) {
          const generated = yield* textGeneration
            .generateConversationSummary({
              cwd: input.cwd,
              modelSelection: settings.textGenerationModelSelection,
              previousSummary: summary,
              messages: chunk.map(({ role, runOrdinal, text }) => ({ role, runOrdinal, text })),
            })
            .pipe(Effect.timeout(FRESH_CONVERSATION_SUMMARY_TIMEOUT));
          // An empty update would drop what the earlier calls summarized.
          if (generated.summary.trim() === "") {
            return yield* new TextGenerationError({
              operation: "generateConversationSummary",
              detail: "the model returned an empty summary",
            });
          }
          summary = generated.summary;
        }
        return summary ?? "";
      }),
    );
    if (generated._tag === "Success") {
      const summary: HandoffConversationSummary = {
        text: generated.success,
        throughRunOrdinal: plan.throughRunOrdinal,
      };
      return { type: "summary", summary } as const;
    }
    const reason =
      generated.failure._tag === "TimeoutError"
        ? "it took longer than two minutes"
        : generated.failure._tag === "TextGenerationError"
          ? generated.failure.detail
          : generated.failure.message;
    yield* Effect.logWarning("Fresh conversation summary failed", {
      threadId: input.threadId,
      reason,
    });
    return { type: "failed", reason } as const;
  });

  /**
   * The items, summary and token cap a turn moved to a fresh session hands over. Only a recovery
   * the user asked for summarizes; automatic recovery keeps today's selection.
   */
  const recoveryHandoffInput = Effect.fnUntraced(function* (input: {
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "runs" | "contextHandoffs"
    >;
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly cwd: string | null | undefined;
    readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
    readonly contextBoundary: number;
    readonly tokenCap: number;
  }) {
    const { projection, providerThread, coveredRunOrdinals, contextBoundary, tokenCap } = input;
    if (providerThread.conversationRecovery === undefined) {
      return { items: input.items, summary: undefined, tokenCap };
    }
    const items = conversationRecoveryHandoffItems(input.items);
    // A fresh start prepares its summary right away; this turn reuses it, or its failure.
    const recovery = providerThread.conversationRecovery;
    const prepared = recovery.type === "fresh" ? recovery.prepared : undefined;
    const summary =
      prepared?.type === "failed"
        ? prepared
        : yield* summarizeFreshConversation({
            threadId: projection.thread.id,
            projectId: projection.thread.projectId,
            cwd: input.cwd ?? serverConfig.stateDir,
            runs: projection.runs,
            items,
            coveredRunOrdinals,
            tokenCap,
            previousSummary:
              prepared?.type === "summary" && prepared.summary.throughRunOrdinal >= contextBoundary
                ? prepared.summary
                : previousConversationSummary(
                    projection.contextHandoffs,
                    projection.runs,
                    contextBoundary,
                  ),
          });
    return {
      items,
      summary,
      tokenCap:
        summary.type === "failed"
          ? tokenCap
          : freshConversationTokenCap(
              tokenCap,
              summary.type === "summary" ? summary.summary : undefined,
            ),
    };
  });

  /** The requested recovery's notices for a turn moved to a fresh session. */
  const recoveryNoticeEvents = Effect.fnUntraced(function* (input: {
    readonly projection: Pick<OrchestrationV2ThreadProjection, "thread">;
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly run: OrchestrationV2Run;
    readonly rootNode: OrchestrationV2ExecutionNode;
    readonly handoff: OrchestrationV2ContextHandoff;
    readonly summary: Effect.Success<ReturnType<typeof recoveryHandoffInput>>["summary"];
    readonly createdAt: DateTime.Utc;
  }) {
    const { projection, providerThread, run, rootNode, handoff, summary, createdAt } = input;
    const events: Array<OrchestrationV2DomainEvent> = [];
    const verbatimCount = handoff.history?.messages.length ?? 0;
    const verbatim = verbatimCount === 1 ? "newest message" : `${verbatimCount} newest messages`;
    const notices = [
      ...(providerThread.conversationRecovery?.type === "rewind"
        ? [
            {
              signal: "conversation-recovery:rewind-fallback",
              title: "Fresh conversation",
              message:
                "The rewound conversation could not continue, so this turn starts a fresh conversation with a summary of this thread.",
              level: "info" as const,
              conversationRecovery: "fresh" as const,
            },
          ]
        : []),
      ...(summary?.type === "summary"
        ? [
            {
              signal: "conversation-recovery:summary",
              title: "Conversation summary",
              message: `This fresh conversation starts from a summary of the conversation through run ${summary.summary.throughRunOrdinal} and the ${verbatim}.`,
              level: "info" as const,
              detail: summary.summary.text,
            },
          ]
        : summary?.type === "failed"
          ? [
              {
                signal: "conversation-recovery:summary",
                title: "Conversation summary failed",
                message: `Could not summarize the earlier conversation (${summary.reason}), so this fresh conversation starts from only the ${verbatim}.`,
                level: "warning" as const,
              },
            ]
          : []),
    ];
    for (const { signal, ...notice } of notices) {
      const turnItemId = idAllocator.derive.runSignalTurnItem({ runId: run.id, signal });
      const ordinal = yield* turnItemPositions.allocate({
        threadId: projection.thread.id,
        turnItemId,
        runId: run.id,
        runOrdinal: run.ordinal,
        placement: "run_start",
      });
      events.push({
        id: yield* idAllocator.allocate.event({ threadId: projection.thread.id }),
        type: "turn-item.updated",
        threadId: projection.thread.id,
        runId: run.id,
        nodeId: rootNode.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: createdAt,
        payload: {
          ...notice,
          id: turnItemId,
          threadId: projection.thread.id,
          runId: run.id,
          nodeId: rootNode.id,
          providerThreadId: providerThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal,
          status: "completed",
          startedAt: createdAt,
          completedAt: createdAt,
          updatedAt: createdAt,
          type: "system_notice",
        },
      });
    }
    return events;
  });

  /**
   * What the next turn of fresh start `requestId` hands over, prepared ahead of it. Undefined when
   * that fresh start is no longer pending or already prepared.
   */
  const prepareFreshConversation = Effect.fn("ProviderTurnStartService.prepareFreshConversation")(
    function* ({
      threadId,
      requestId,
      throughRunOrdinal,
    }: {
      readonly threadId: ThreadId;
      readonly requestId: CommandId;
      readonly throughRunOrdinal: number;
    }) {
      const records = yield* projectionStore.getThreadRecords(threadId, [
        "runs",
        "providerThreads",
        "contextHandoffs",
      ]);
      if (records.thread.archivedAt !== null || records.thread.deletedAt !== null) return;
      const recovery = records.providerThreads.find(
        (candidate) =>
          candidate.conversationRecovery?.type === "fresh" &&
          candidate.conversationRecovery.requestId === requestId,
      )?.conversationRecovery;
      if (recovery?.type !== "fresh" || recovery.prepared !== undefined) return;
      // The same history the next turn reads: every run before it, from the context boundary.
      const history = yield* projectionStore.getTurnStartHistory(threadId);
      const boundary = contextBoundaryOrdinal({ runs: records.runs, turnItems: history });
      const settledRuns = records.runs.filter(
        (run) =>
          run.status !== "queued" && run.ordinal >= boundary && run.ordinal <= throughRunOrdinal,
      );
      const settledRunIds = new Set(settledRuns.map((run) => run.id));
      const items = conversationRecoveryHandoffItems(
        history.filter((item) =>
          item.runId === null ? boundary === 0 : settledRunIds.has(item.runId),
        ),
      );
      const workspace =
        records.thread.worktreePath ??
        (yield* projects.getById(records.thread.projectId, { includeDeleted: true }).pipe(
          Effect.map((project) => Option.getOrUndefined(project)?.workspaceRoot),
          Effect.orElseSucceed(() => undefined),
        ));
      // CLIs cannot spawn in a missing cwd, and storage cleanup removes idle worktrees.
      const cwd =
        workspace !== undefined &&
        (yield* fileSystem.exists(workspace).pipe(Effect.orElseSucceed(() => false)))
          ? workspace
          : serverConfig.stateDir;
      return yield* summarizeFreshConversation({
        threadId,
        projectId: records.thread.projectId,
        cwd,
        runs: records.runs,
        items,
        coveredRunOrdinals: {
          from: Math.max(1, boundary),
          to: Math.max(1, boundary, ...settledRuns.map((run) => run.ordinal)),
        },
        tokenCap: yield* handoffTokenCapConfig.pipe(
          Effect.orElseSucceed(() => DEFAULT_HANDOFF_TOKEN_CAP),
        ),
        previousSummary: previousConversationSummary(
          records.contextHandoffs,
          records.runs,
          boundary,
        ),
      });
    },
  );

  return { prepareFreshConversation, recoveryHandoffInput, recoveryNoticeEvents };
});
