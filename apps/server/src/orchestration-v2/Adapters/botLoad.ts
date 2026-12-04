import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as McpConnectionDelivery from "../../mcpConnections/McpConnectionDelivery.ts";

export const isBotLoadRefusal = Schema.is(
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

/** Without it, every grant load is refused. */
export const optionalMcpConnectionDelivery = Effect.serviceOption(
  McpConnectionDelivery.McpConnectionDelivery,
).pipe(Effect.map(Option.getOrUndefined));
