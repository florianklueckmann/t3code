import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

export const make = Effect.fn("StoppedRunSettlement.make")(function* (
  nonCompletingTerminalStatuses: ReadonlySet<OrchestrationV2Run["status"]>,
) {
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;

  // A steer superseded this attempt and Stop ended the run before the restart started, so
  // no later turn settles the provider thread this attempt's turn kept active. Under the
  // lock Stop plans with, so a Stop that read this turn as running has committed.
  const settleStoppedProviderThread = (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly attemptId: OrchestrationV2RunAttempt["id"];
    readonly providerThreadId: OrchestrationV2ProviderThread["id"];
    readonly runOrdinal: number;
  }) =>
    Effect.fn("ProviderTurnStartService.settleStoppedProviderThread")(
      function* (status: OrchestrationV2ProviderThread["status"]) {
        const run = yield* projectionStore.getRun(input.threadId, input.runId);
        if (run === undefined || !nonCompletingTerminalStatuses.has(run.status)) return;
        const { thread, providerThreads, providerTurns } = yield* projectionStore.getThreadRecords(
          input.threadId,
          ["providerThreads", "providerTurns"],
          {
            providerThreadIds: [input.providerThreadId],
            providerTurnThreadIds: [input.providerThreadId],
          },
        );
        const providerThread = providerThreads.find(
          (candidate) => candidate.id === input.providerThreadId,
        );
        if (
          run.providerThreadId !== input.providerThreadId ||
          thread.activeProviderThreadId !== input.providerThreadId ||
          providerThread?.status !== "active" ||
          providerThread.lastRunOrdinal !== input.runOrdinal ||
          providerTurns.some(
            (turn) =>
              turn.providerThreadId === providerThread.id &&
              turn.runAttemptId !== input.attemptId &&
              turn.status === "running",
          )
        ) {
          return;
        }
        const now = yield* DateTime.now;
        yield* eventSink.writeIfProviderThreadUnchanged({
          expected: providerThread,
          onlyWhileSelectedBy: input.threadId,
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId: input.threadId }),
              type: "provider-thread.updated",
              threadId: input.threadId,
              runId: input.runId,
              driver: providerThread.driver,
              providerInstanceId: providerThread.providerInstanceId,
              occurredAt: now,
              payload: { ...providerThread, status, updatedAt: now },
            },
          ],
        });
      },
      (effect) => threadCommands.withLock(input.threadId, effect),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to settle a stopped run's provider thread", {
          threadId: input.threadId,
          runId: input.runId,
          cause,
        }),
      ),
    );

  return { settleStoppedProviderThread };
});
