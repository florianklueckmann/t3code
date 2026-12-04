import type { OrchestrationV2AppThread, OrchestrationV2Run } from "@t3tools/contracts";
import type * as Effect from "effect/Effect";

import * as RuntimePolicy from "./RuntimePolicy.ts";

type PolicyRefusal = Exclude<
  Effect.Error<ReturnType<RuntimePolicy.RuntimePolicyV2["Service"]["resolve"]>>,
  { readonly _tag: "RuntimePolicyResolveError" }
>;

/** How a turn start reports a policy that refuses its run; no retry can pass it. */
export const startFailure = (error: PolicyRefusal, run: Pick<OrchestrationV2Run, "restriction">) =>
  error._tag === "RuntimePolicyAboveCeilingError"
    ? {
        signal: "runtime-mode-above-ceiling",
        title: "Thread mode is above the policy limit",
        error,
        message: error.message,
      }
    : error._tag === "RuntimePolicyMcpUnsupportedError"
      ? {
          signal: "runtime-mcp-connections-unsupported",
          title: "MCP connections can't be enforced",
          error,
          message: error.message,
        }
      : {
          signal: "runtime-no-changes-unsupported",
          title:
            run.restriction === undefined
              ? "No changes can't be enforced"
              : "Bot maintenance can't be restricted",
          error,
          message: error.message,
        };

/** Any policy layer that does not seal a restricted run refuses it, whatever its stack. */
export const unsealedRestriction = (
  thread: Pick<OrchestrationV2AppThread, "id">,
  run: Pick<OrchestrationV2Run, "providerInstanceId" | "restriction">,
  policy: { readonly nativeTools?: string | undefined },
) => {
  if (run.restriction === undefined || policy.nativeTools === "t3BotOnly") return undefined;
  const error = new RuntimePolicy.RuntimePolicyUnsupportedError({
    threadId: thread.id,
    providerInstanceId: run.providerInstanceId,
    reason: "home",
    restriction: run.restriction,
  });
  return {
    signal: "runtime-no-changes-unsupported",
    title: "Bot maintenance can't be restricted",
    error,
    message: error.message,
  };
};
