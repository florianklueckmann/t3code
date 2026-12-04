import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Schema from "effect/Schema";

const isBotLoadRefusal = Schema.is(
  Schema.Union([
    ProviderAdapter.ProviderAdapterSealRefusedError,
    ProviderAdapter.ProviderAdapterMcpConnectionsRefusedError,
  ]),
);

/**
 * A seal or grant refusal must not fall back to a fresh, wider native thread, so it leaves the
 * adapter as itself, not wrapped in the operation's error.
 */
export const unwrapBotLoadRefusal = <E extends { readonly cause?: unknown }>(error: E) =>
  isBotLoadRefusal(error.cause) ? error.cause : error;
