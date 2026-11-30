import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { CODEX_SAFETY_BLOCK_CODES } from "@t3tools/shared/conversationRecovery";
import type * as CodexErrors from "effect-codex-app-server/errors";
import * as Effect from "effect/Effect";

export function withCodexSafetyBlock(
  failure: OrchestrationV2ProviderFailure,
): OrchestrationV2ProviderFailure {
  return failure.code !== null && CODEX_SAFETY_BLOCK_CODES.has(failure.code)
    ? { ...failure, safetyBlock: true }
    : failure;
}

/** The native turns a rollback keeps: the target and every earlier turn the thread knows. */
export const nativeTurnIdsThrough = (
  input: ProviderAdapter.ProviderAdapterV2RollbackThreadInput,
  targetNativeId: string,
): ReadonlySet<string> => {
  const ids = new Set([targetNativeId]);
  if (input.target.type !== "provider_turn") return ids;
  const targetOrdinal = input.target.providerTurn.ordinal;
  for (const turn of input.providerThreadTurns) {
    const nativeId = turn.nativeTurnRef?.nativeId;
    if (turn.ordinal <= targetOrdinal && nativeId != null) ids.add(nativeId);
  }
  return ids;
};

/**
 * A restart continuation sends no input, and Codex rejects that as EmptyInput when the thread's
 * active goal has no turn to continue. The turn is then sent again with the run's prompt, unless
 * the run was accepted or may no longer start a turn by then.
 */
export const retryEmptyRestartContinuation = Effect.fn("CodexAdapterV2.retryRestartContinuation")(
  function* <A, E, R, EGoal, RGoal>(
    cause: CodexErrors.CodexAppServerRequestError,
    input: {
      readonly turnInput: ProviderAdapter.ProviderAdapterV2TurnInput;
      readonly sentInput: ReadonlyArray<unknown>;
      readonly accepted: () => boolean;
      readonly goal: Effect.Effect<
        { readonly goal?: { readonly status: string } | null } | null,
        EGoal,
        RGoal
      >;
      readonly restart: (
        beforeStart: Effect.Effect<void, CodexErrors.CodexAppServerRequestError>,
      ) => Effect.Effect<A, E, R>;
    },
  ) {
    const { turnInput } = input;
    // EmptyInput rejects before acceptance; other failures can leave delivery ambiguous.
    if (
      input.sentInput.length !== 0 ||
      turnInput.restartContinuationOfRunId === undefined ||
      cause.method !== "turn/start" ||
      cause.operation !== "receive-response" ||
      cause.code !== -32603 ||
      cause.errorMessage !== "failed to submit turn input: EmptyInput"
    )
      return yield* cause;
    if (input.accepted()) return yield* cause;
    const current = yield* input.goal;
    if (current?.goal?.status !== "active") return yield* cause;
    return yield* input.restart(
      Effect.gen(function* () {
        if (
          turnInput.shouldStartProviderTurn !== undefined &&
          !(yield* turnInput.shouldStartProviderTurn())
        )
          return yield* cause;
        if (input.accepted()) return yield* cause;
      }),
    );
  },
);
