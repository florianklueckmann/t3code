import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2InternalCommand,
  TurnItemId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Ref from "effect/Ref";

import type { OrchestratorDispatchTools } from "./OrchestratorFork.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";

export const make = Effect.fn("MessageDeliveryDispatch.make")(function* ({
  emit,
  mapDispatchError,
  nextTurnItemOrdinal,
}: Pick<OrchestratorDispatchTools, "emit" | "mapDispatchError" | "nextTurnItemOrdinal">) {
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projectionStore = yield* ProjectionStoreV2;

  const dispatchMessageDeliveryFail = Effect.fn("Orchestrator.dispatchMessageDeliveryFail")(
    function* (
      command: Extract<OrchestrationV2InternalCommand, { readonly type: "message.delivery.fail" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const thread = yield* projectionStore
        .getThread(command.threadId)
        .pipe(mapDispatchError(command));
      if (thread.deletedAt !== null) return;
      const messageItem = yield* projectionStore
        .getTurnItem({
          threadId: command.threadId,
          itemId: idAllocator.derive.userTurnItem({ messageId: command.messageId }),
        })
        .pipe(mapDispatchError(command));
      if (messageItem?.nodeId == null) return;
      const nodeId = messageItem.nodeId;
      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        ...(messageItem.runId === null ? {} : { runId: messageItem.runId }),
        nodeId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make(`turn-item:message-delivery-failure:${command.messageId}`),
          threadId: command.threadId,
          runId: messageItem.runId,
          nodeId,
          providerThreadId: messageItem.providerThreadId ?? null,
          providerTurnId: messageItem.providerTurnId ?? null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: yield* nextTurnItemOrdinal({ thread }),
          status: "failed",
          title: "Message not sent",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "error",
          failure: command.failure,
        },
      });
    },
  );

  const dispatchSteerAccept = Effect.fn("Orchestrator.dispatchSteerAccept")(function* (
    command: Extract<OrchestrationV2InternalCommand, { readonly type: "message.steer.accept" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const item = yield* projectionStore
      .getTurnItem({
        threadId: command.threadId,
        itemId: idAllocator.derive.userTurnItem({ messageId: command.messageId }),
      })
      .pipe(mapDispatchError(command));
    if (
      item?.type !== "user_message" ||
      item.runId === null ||
      item.providerTurnId === null ||
      item.steerAcceptedAt !== undefined
    )
      return;
    const { runs } = yield* projectionStore
      .getThreadRecords(command.threadId, ["runs"], { runIds: [item.runId] })
      .pipe(mapDispatchError(command));
    const run = runs[0];
    if (run === undefined) return;
    const now = yield* DateTime.now;
    yield* emit(
      events,
      command,
    )({
      type: "turn-item.updated",
      threadId: command.threadId,
      runId: run.id,
      ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...item, steerAcceptedAt: now, updatedAt: now },
    });
  });

  return { dispatchMessageDeliveryFail, dispatchSteerAccept };
});
