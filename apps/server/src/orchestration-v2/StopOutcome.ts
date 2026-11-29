/**
 * What a Stop reached and ended, recorded on the run's interrupt request so a Bot task can tell a
 * result that finished first from work its cancel stopped. Fork-owned and pure, so the upstream
 * Orchestrator keeps only the reads, the event order and the calls.
 */
import {
  BOT_TASK_CANCEL_COMMAND_PREFIX,
  CommandId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2StopReach,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import {
  derivePendingBackgroundWork,
  pendingBackgroundTurnItems,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type * as DateTime from "effect/DateTime";

import type { OrchestrationEffectV2 } from "./EffectOutbox.ts";

export type InterruptRequest = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "run_interrupt_request" }
>;
type StopFields = Partial<
  Pick<
    InterruptRequest,
    "attributedStop" | "backgroundStoppedAt" | "targetedItemIds" | "unresponsiveAt"
  >
>;
type RequestUpdate = Omit<
  Extract<OrchestrationV2DomainEvent, { readonly type: "turn-item.updated" }>,
  "id"
>;

/**
 * A turn interrupt that failed on its last attempt may leave the agent working, so it records the
 * Stop as unanswered and the thread offers Force stop. A subagent stop reports its own failure.
 */
export const unansweredAfterLastAttempt = (
  effect: Pick<OrchestrationEffectV2, "id" | "threadId">,
  request: Extract<OrchestrationEffectV2["request"], { readonly type: "provider-turn.interrupt" }>,
  willRetry: boolean,
):
  | Extract<OrchestrationV2ServerCommand, { readonly type: "thread.interrupt.unresponsive" }>
  | undefined =>
  willRetry || request.subagent !== undefined
    ? undefined
    : {
        type: "thread.interrupt.unresponsive",
        commandId: CommandId.make(`${effect.id}:unresponsive`),
        threadId: effect.threadId,
        providerThreadId: request.providerThreadId,
        providerTurnId: request.providerTurnId,
      };

export function hasInterruptibleBackgroundWork(
  run: OrchestrationV2Run | undefined,
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "turnItems" | "providerThreads"
  >,
): boolean {
  return (
    run !== undefined &&
    run.id === projection.runs.findLast((candidate) => candidate.status !== "queued")?.id &&
    derivePendingBackgroundWork({
      latestRun: run,
      providerThreads: projection.providerThreads,
      turnItems: projection.turnItems,
      activeProviderThreadId: projection.thread.activeProviderThreadId,
      runs: projection.runs,
    }).length > 0
  );
}

/** A live run, else the background work it left; `nothing` for a Stop that only fences a run. */
export const stopReach = (run: OrchestrationV2Run, reachedWork = true): OrchestrationV2StopReach =>
  !reachedWork
    ? "nothing"
    : run.status === "preparing" || run.status === "starting" || run.status === "running"
      ? "run"
      : "background";

/** A Bot task's Stop keeps its claim on the run it reached, whatever later Stops of that run do. */
const attribution = (commandId: CommandId, reached: OrchestrationV2StopReach): StopFields =>
  commandId.startsWith(BOT_TASK_CANCEL_COMMAND_PREFIX)
    ? { attributedStop: { commandId, reached } }
    : {};

/** A request that reached work it could not interrupt goes unanswered; a fence only claims. */
export const fenceFields = (
  commandId: CommandId,
  reached: OrchestrationV2StopReach,
  now: DateTime.Utc,
): StopFields => ({
  ...attribution(commandId, reached),
  ...(reached === "nothing" ? {} : { unresponsiveAt: now }),
});

/**
 * What a Stop that interrupts a run writes on its request besides the request itself: the Bot
 * task's claim, what an earlier request of the run recorded, and the background items it targets.
 * A Stop the run already left unanswered stays unanswered, so the thread keeps offering Force stop.
 */
export function interruptRequestFields(
  commandId: CommandId,
  run: OrchestrationV2Run,
  earlier: InterruptRequest | undefined,
  projection: Pick<OrchestrationV2ThreadProjection, "turnItems" | "runs">,
): StopFields {
  const targeted = new Set([
    ...(earlier?.targetedItemIds ?? []),
    ...pendingBackgroundTurnItems(projection)
      .filter((item) => item.runId === run.id)
      .map((item) => item.id),
  ]);
  return {
    ...(earlier?.attributedStop === undefined ? {} : { attributedStop: earlier.attributedStop }),
    ...attribution(commandId, stopReach(run)),
    ...(earlier?.backgroundStoppedAt === undefined
      ? {}
      : { backgroundStoppedAt: earlier.backgroundStoppedAt }),
    ...(earlier?.unresponsiveAt === undefined ? {} : { unresponsiveAt: earlier.unresponsiveAt }),
    ...(targeted.size === 0 ? {} : { targetedItemIds: [...targeted] }),
  };
}

const requestUpdate = (
  request: InterruptRequest,
  changes: StopFields,
  now: DateTime.Utc,
): RequestUpdate => ({
  type: "turn-item.updated",
  threadId: request.threadId,
  ...(request.runId === null ? {} : { runId: request.runId }),
  occurredAt: now,
  payload: { ...request, ...changes, updatedAt: now },
});

/** A Bot task's Stop claims a run an earlier Stop already fenced, so its card sees that request. */
export function claimFencedRun(
  existing: InterruptRequest | undefined,
  commandId: CommandId,
  reached: OrchestrationV2StopReach,
  now: DateTime.Utc,
): RequestUpdate | undefined {
  const claim = attribution(commandId, reached);
  if (existing === undefined || existing.attributedStop !== undefined) return undefined;
  return claim.attributedStop === undefined ? undefined : requestUpdate(existing, claim, now);
}

/**
 * Whether a settlement records that the Stop ended the run's background work: this settlement
 * ended some, or the provider interrupted an item that was still running when the Stop was
 * recorded. Work that finished on its own, or ended before the Stop, keeps the result.
 */
export function backgroundOutcome(
  request: InterruptRequest | undefined,
  endedBySettlement: boolean,
  interrupted: ReadonlyArray<Pick<OrchestrationV2TurnItem, "id" | "status">>,
  now: DateTime.Utc,
): RequestUpdate | undefined {
  if (request === undefined || request.backgroundStoppedAt !== undefined) return undefined;
  const targeted = new Set(request.targetedItemIds ?? []);
  const ended =
    endedBySettlement ||
    interrupted.some((item) => item.status === "interrupted" && targeted.has(item.id));
  return ended ? requestUpdate(request, { backgroundStoppedAt: now }, now) : undefined;
}
