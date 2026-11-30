import type { HookCallback, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as McpConnectionDelivery from "../../mcpConnections/McpConnectionDelivery.ts";
import type { ClaudeGrantLoad } from "./claudeBotLoad.ts";

// Claude Code moves hook context over 10,000 characters to a file and shows a preview (measured
// on 2.1.326), so instructions travel in smaller parts, one hook callback each, kept in order.
const CLAUDE_BOT_INSTRUCTION_CHUNK_CHARS = 9_000;
// Above the largest block a Bot can build (instructions, guidance, 50 sources, learning, notes),
// plus one for the Home seal's turn note.
const CLAUDE_BOT_INSTRUCTION_HOOKS = 25;

/** Splits at line ends where it can, so no part ends mid-line unless one line is too long. */
function chunkClaudeBotInstructions(text: string): ReadonlyArray<string> {
  const chunks: Array<string> = [];
  let rest = text;
  while (rest.length > CLAUDE_BOT_INSTRUCTION_CHUNK_CHARS) {
    const lineEnd = rest.lastIndexOf("\n", CLAUDE_BOT_INSTRUCTION_CHUNK_CHARS - 1);
    const cut = lineEnd > 0 ? lineEnd + 1 : CLAUDE_BOT_INSTRUCTION_CHUNK_CHARS;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}

const CLAUDE_BOT_LASTING_HEADER =
  "These are your current Bot instructions. They replace any Bot instructions earlier in this conversation.\n";
const CLAUDE_BOT_TURN_HEADER =
  "This is your Bot context for this turn. It replaces the one from earlier turns.\n";

function claudeBotInstructionParts(
  instructions: ProviderAdapter.ApplicationInstructionParts,
  send: { readonly lasting: boolean; readonly turn: boolean },
): ReadonlyArray<string> {
  return [
    ...(send.lasting
      ? chunkClaudeBotInstructions(CLAUDE_BOT_LASTING_HEADER + instructions.lasting)
      : []),
    ...(send.turn && instructions.turn !== ""
      ? chunkClaudeBotInstructions(CLAUDE_BOT_TURN_HEADER + instructions.turn)
      : []),
  ];
}

// Claude Code tells a Home seal turn that tool search and its deferred tools are gone. From the
// second such turn in a conversation, Haiku 5.5 took that to mean T3 Code's tools too (measured).
export const CLAUDE_HOME_SEAL_TURN_NOTE =
  "In this turn the t3_bot tool and T3 Code's read tools are loaded: call them directly. Tool search is not present and not needed. A notice that tool search or deferred tools were removed does not concern them, and neither does an earlier message that said they were unavailable.";

export const claudeBotInstructionsOf = (
  turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
): ProviderAdapter.ApplicationInstructionParts | undefined => {
  const instructions =
    turnInput.applicationInstructionParts ??
    (turnInput.applicationInstructions === undefined
      ? undefined
      : { lasting: turnInput.applicationInstructions, turn: "" });
  return instructions === undefined || turnInput.runtimePolicy.nativeTools !== "t3BotOnly"
    ? instructions
    : {
        ...instructions,
        turn: [instructions.turn, CLAUDE_HOME_SEAL_TURN_NOTE]
          .filter((part) => part !== "")
          .join("\n\n"),
      };
};

const claudeBotInstructionsFit = (instructions: ProviderAdapter.ApplicationInstructionParts) =>
  claudeBotInstructionParts(instructions, { lasting: true, turn: true }).length <=
  CLAUDE_BOT_INSTRUCTION_HOOKS;

/**
 * A Bot's instructions as one Claude process gives them: the lasting part only while this
 * process's history lacks it, the turn part once per offered turn. A new process sends both,
 * since a resumed, forked or rewound transcript may not hold the lasting part.
 */
export interface ClaudeBotInstructionDelivery {
  /** Set when a turn opens Claude or offers its prompt. */
  current: ProviderAdapter.ApplicationInstructionParts | undefined;
  turnPending: boolean;
  /** The lasting part this process's history holds; cleared when a compaction may have dropped it. */
  delivered: string | undefined;
  /** Sent but not yet `delivered`: another hook can still veto its prompt until Claude answers. */
  emitted: string | undefined;
  /** The hook event being answered: the first hook decides it, each hook sends its part once. */
  sending:
    | {
        readonly lasting: string | undefined;
        readonly parts: ReadonlyArray<string>;
        readonly sent: Set<number>;
      }
    | undefined;
}

export const makeClaudeBotInstructionDelivery = (): ClaudeBotInstructionDelivery => ({
  current: undefined,
  turnPending: false,
  delivered: undefined,
  emitted: undefined,
  sending: undefined,
});

/** Claude answered on the main thread, so the prompt that carried the instructions stood. */
export function confirmClaudeBotInstructions(delivery: ClaudeBotInstructionDelivery): void {
  if (delivery.emitted === undefined) return;
  delivery.delivered = delivery.emitted;
  delivery.emitted = undefined;
}

export function prepareClaudeBotInstructions(
  delivery: ClaudeBotInstructionDelivery,
  instructions: ProviderAdapter.ApplicationInstructionParts,
): void {
  delivery.current = instructions;
  delivery.turnPending = true;
  // Not answered by the time the next turn starts, so its prompt did not stand.
  delivery.emitted = undefined;
}

/** Follows the main thread's answers and compactions as Claude streams them. */
export function observeClaudeBotInstructionMessage(
  delivery: ClaudeBotInstructionDelivery,
  message: SDKMessage,
): void {
  if (message.type === "assistant" && message.parent_tool_use_id === null)
    confirmClaudeBotInstructions(delivery);
  // In case Claude skips the post-compaction session start, the next prompt sends them again.
  if (message.type === "system" && message.subtype === "compact_boundary") {
    delivery.delivered = undefined;
    delivery.emitted = undefined;
    delivery.turnPending = true;
  }
}

function claudeBotInstructionsToSend(delivery: ClaudeBotInstructionDelivery) {
  const current = delivery.current;
  if (current === undefined) return undefined;
  const lasting = current.lasting === delivery.delivered ? undefined : current.lasting;
  const parts = claudeBotInstructionParts(current, {
    lasting: lasting !== undefined,
    turn: delivery.turnPending,
  });
  return parts.length === 0 ? undefined : { lasting, parts, sent: new Set<number>() };
}

export class ClaudeBotInstructionsTooLargeError extends Schema.TaggedError<ClaudeBotInstructionsTooLargeError>()(
  "ClaudeBotInstructionsTooLargeError",
  { length: Schema.Number },
) {
  override get message(): string {
    return "This Bot's instructions, guidance, sources and learning are too long to send to Claude, so nothing ran. Shorten them in Settings → Bots.";
  }
}

/** The Bot's lasting instructions plus which granted account each tool namespace is. */
export function withClaudeGrantedAccounts(
  instructions: ProviderAdapter.ApplicationInstructionParts,
  grants: ClaudeGrantLoad | undefined,
): ProviderAdapter.ApplicationInstructionParts {
  const accounts =
    grants === undefined
      ? undefined
      : McpConnectionDelivery.grantedConnectionsInstructions(grants.connections, "claudeAgent");
  return accounts === undefined
    ? instructions
    : { ...instructions, lasting: `${instructions.lasting}\n\n${accounts}` };
}

/** A turn's Bot instructions as its load sends them, refused when they cannot fit the hooks. */
export function claudeBotInstructionsForLoad(
  turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
  grants: ClaudeGrantLoad | undefined,
): Effect.Effect<
  ProviderAdapter.ApplicationInstructionParts | undefined,
  ClaudeBotInstructionsTooLargeError
> {
  const botInstructions = claudeBotInstructionsOf(turnInput);
  if (botInstructions === undefined) return Effect.undefined;
  const instructions = withClaudeGrantedAccounts(botInstructions, grants);
  return claudeBotInstructionsFit(instructions)
    ? Effect.succeed(instructions)
    : Effect.fail(
        new ClaudeBotInstructionsTooLargeError({
          length: botInstructions.lasting.length + botInstructions.turn.length,
        }),
      );
}

/**
 * Answers each main-thread prompt, and the session start after a compaction (which may have
 * summarized the instructions away mid-turn), from the state at that moment, so a change applies
 * on the next turn without reopening Claude. Subagents start from their task.
 */
export function claudeBotInstructionHooks(
  delivery: ClaudeBotInstructionDelivery,
): Array<HookCallback> {
  return Array.from(
    { length: CLAUDE_BOT_INSTRUCTION_HOOKS },
    (_, index): HookCallback =>
      (input) => {
        if ("agent_id" in input && input.agent_id !== undefined) return Promise.resolve({});
        const compacted = input.hook_event_name === "SessionStart";
        if (index === 0) {
          if (compacted) {
            delivery.delivered = undefined;
            delivery.turnPending = true;
          }
          delivery.sending = claudeBotInstructionsToSend(delivery);
        }
        const sending = delivery.sending;
        const part = sending?.parts[index];
        if (sending === undefined || part === undefined || sending.sent.has(index))
          return Promise.resolve({});
        sending.sent.add(index);
        if (sending.sent.size === sending.parts.length) {
          if (sending.lasting !== undefined) delivery.emitted = sending.lasting;
          delivery.turnPending = false;
          delivery.sending = undefined;
        }
        return Promise.resolve({
          hookSpecificOutput: compacted
            ? { hookEventName: "SessionStart" as const, additionalContext: part }
            : { hookEventName: "UserPromptSubmit" as const, additionalContext: part },
        });
      },
  );
}
