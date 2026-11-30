import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as BotAttention from "../bots/BotAttention.ts";
import * as BotTaskService from "../bots/BotTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";

/** The fork's Bot services as AgentAwarenessRelay sees them when no Bot is involved. */
export const layerNoBots = Layer.mergeAll(
  Layer.mock(BotTaskService.BotTaskService)({
    subscribeList: () => Stream.empty,
    reconcile: Effect.void,
    changes: Effect.succeed(Stream.empty),
    getAwarenessTasks: () => Effect.succeed([]),
  }),
  Layer.mock(BotAttention.BotAttention)({
    hasHeldAlerts: Effect.succeed(false),
    claimDigests: Effect.succeed([]),
    changes: Effect.succeed(Stream.empty),
  }),
  Layer.mock(Scheduler.Scheduler)({ register: () => Effect.void }),
);
