import { assert, it } from "@effect/vitest";
import { CommandId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import * as StopOutcome from "./StopOutcome.ts";

const now = DateTime.makeUnsafe(1_000);
const botStop = CommandId.make("bot-task-cancel:task:run");
const request = {
  id: TurnItemId.make("request"),
  threadId: ThreadId.make("thread"),
  runId: RunId.make("run"),
  type: "run_interrupt_request",
  targetedItemIds: [TurnItemId.make("targeted")],
} as unknown as StopOutcome.InterruptRequest;

it.each([
  { name: "settlement ended work itself", ended: true, interrupted: [], recorded: true },
  {
    name: "the provider interrupted a targeted item",
    ended: false,
    interrupted: [{ id: TurnItemId.make("targeted"), status: "interrupted" as const }],
    recorded: true,
  },
  {
    name: "an item that was not running at the Stop was interrupted",
    ended: false,
    interrupted: [{ id: TurnItemId.make("earlier"), status: "interrupted" as const }],
    recorded: false,
  },
  { name: "the targeted work finished on its own", ended: false, interrupted: [], recorded: false },
])("records a background outcome only when $name", ({ ended, interrupted, recorded }) => {
  const update = StopOutcome.backgroundOutcome(request, ended, interrupted, now);
  assert.equal(
    update?.payload.type === "run_interrupt_request" &&
      update.payload.backgroundStoppedAt !== undefined,
    recorded,
  );
});

it("a later ordinary Stop keeps the Bot's claim, the recorded outcome and the targets", () => {
  const earlier = {
    ...request,
    attributedStop: { commandId: botStop, reached: "background" },
    backgroundStoppedAt: now,
  } as StopOutcome.InterruptRequest;
  const fields = StopOutcome.interruptRequestFields(
    CommandId.make("user-stop"),
    { id: RunId.make("run"), status: "completed" } as never,
    earlier,
    { turnItems: [], runs: [] },
  );
  assert.deepEqual(fields, {
    attributedStop: { commandId: botStop, reached: "background" },
    backgroundStoppedAt: now,
    targetedItemIds: [TurnItemId.make("targeted")],
  });
});
