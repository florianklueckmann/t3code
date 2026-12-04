import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as Ref from "effect/Ref";

import * as BotDispatch from "./BotDispatch.ts";
import * as ConversationRecoveryDispatch from "./ConversationRecoveryDispatch.ts";
import * as MessageDeliveryDispatch from "./MessageDeliveryDispatch.ts";
import type { OrchestratorDispatchError, OrchestratorProjectionError } from "./Orchestrator.ts";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
} from "./ProjectionStore.ts";

export {
  botResultMessage,
  restrictedRunMessage,
  yieldingMaintenanceCompaction,
} from "./BotDispatch.ts";
export { freshSummaryCancellation } from "./ConversationRecoveryDispatch.ts";

/** The Orchestrator's own dispatch helpers, which fork command handlers share. */
export interface OrchestratorDispatchTools {
  readonly emit: (
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    command: OrchestrationV2ServerCommand,
  ) => <Event extends OrchestrationV2DomainEvent>(
    event: Omit<Event, "id">,
  ) => Effect.Effect<Event, OrchestratorDispatchError>;
  readonly mapDispatchError: (
    command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">,
  ) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, OrchestratorDispatchError, R>;
  readonly nextTurnItemOrdinal: (
    projection: Pick<OrchestrationV2ThreadProjection, "thread"> &
      Partial<Pick<OrchestrationV2ThreadProjection, "turnItems">>,
  ) => Effect.Effect<number, OrchestratorProjectionError>;
  readonly loadProjectionForCommand: <K extends ProjectionRecordField>(
    command: OrchestrationV2ServerCommand,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<ProjectionRecords<K>, OrchestratorProjectionError>;
  readonly hasLiveRun: (projection: Pick<OrchestrationV2ThreadProjection, "runs">) => boolean;
  readonly readHandoffItems: (
    threadId: ThreadId,
    runIds?: ReadonlyArray<RunId | null>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2TurnItem>, OrchestratorProjectionError>;
}

/** The fork's command handlers, built once inside the Orchestrator from its own helpers. */
export const make = Effect.fn("OrchestratorFork.make")(function* (
  tools: OrchestratorDispatchTools,
) {
  return {
    ...(yield* BotDispatch.make(tools)),
    ...(yield* ConversationRecoveryDispatch.make(tools)),
    ...(yield* MessageDeliveryDispatch.make(tools)),
  };
});
