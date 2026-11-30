import * as Schema from "effect/Schema";

import {
  CommandId,
  EnvironmentId,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "./baseSchemas.ts";
import { BotId, BotName, BotTaskId } from "./bot.ts";

/**
 * The Bot of another environment whose work a linked environment started here. Set with
 * `linkOrigin` and never changed; it holds the thread and its line to a Bot's limits there.
 */
export const OrchestrationV2BotOrigin = Schema.Struct({
  environmentId: EnvironmentId,
  botId: BotId,
  botName: BotName,
});
export type OrchestrationV2BotOrigin = typeof OrchestrationV2BotOrigin.Type;

/** A server-started Bot Home run that may only save its own note, or only append Waiting items. */
export const OrchestrationV2RunRestriction = Schema.Literals(["botNote", "botWaiting"]);
export type OrchestrationV2RunRestriction = typeof OrchestrationV2RunRestriction.Type;

export const OrchestrationV2ConversationRecoveryMode = Schema.Literals(["rewind", "fresh"]);
export type OrchestrationV2ConversationRecoveryMode =
  typeof OrchestrationV2ConversationRecoveryMode.Type;

/** A generated summary of a conversation's messages through a run; a later summary extends it. */
export const OrchestrationV2ConversationSummary = Schema.Struct({
  text: Schema.String,
  throughRunOrdinal: PositiveInt,
});

/** What a fresh start prepared for its next turn: a summary, no need for one, or why it failed. */
export const OrchestrationV2FreshConversationPreparation = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("summary"),
    summary: OrchestrationV2ConversationSummary,
  }),
  Schema.Struct({ type: Schema.Literal("verbatim") }),
  Schema.Struct({ type: Schema.Literal("failed"), reason: Schema.String }),
]);
export type OrchestrationV2FreshConversationPreparation =
  typeof OrchestrationV2FreshConversationPreparation.Type;

/** Applied by the next turn on this provider thread before it prompts. */
export const OrchestrationV2ConversationRecovery = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("rewind"),
    /** Native turns after this one are dropped; null drops them all. */
    keepProviderTurnId: Schema.NullOr(ProviderTurnId),
  }),
  Schema.Struct({
    type: Schema.Literal("fresh"),
    /** The recover command that asked for it; absent on fresh starts recorded before preparation. */
    requestId: Schema.optional(CommandId),
    /** Absent while the summary is still being prepared. */
    prepared: Schema.optional(OrchestrationV2FreshConversationPreparation),
  }),
]);
export type OrchestrationV2ConversationRecovery = typeof OrchestrationV2ConversationRecovery.Type;

/**
 * What a Stop found to end: a live run, the background work of a run that ended, or nothing,
 * when its request only fences the last run against late tool calls.
 */
export const OrchestrationV2StopReach = Schema.Literals(["run", "background", "nothing"]);
export type OrchestrationV2StopReach = typeof OrchestrationV2StopReach.Type;
export const OrchestrationV2AttributedStop = Schema.Struct({
  commandId: CommandId,
  reached: OrchestrationV2StopReach,
});

export const OrchestrationV2ConversationRecoverCommand = Schema.Struct({
  type: Schema.Literal("thread.conversation.recover"),
  commandId: CommandId,
  threadId: ThreadId,
  mode: OrchestrationV2ConversationRecoveryMode,
});

export const OrchestrationV2BotTaskResultDeliverCommand = Schema.Struct({
  type: Schema.Literal("bot-task.result.deliver"),
  commandId: CommandId,
  threadId: ThreadId,
  projectId: ProjectId,
  botId: BotId,
  taskId: BotTaskId,
  sourceThreadId: ThreadId,
  resultRunId: RunId,
  homeRunId: RunId,
  homeMessageId: MessageId,
  messageId: MessageId,
  text: Schema.String,
});

/** Starts only while the Bot Home is idle and its event sequence is still `ifIdleAtSequence`. */
export const OrchestrationV2RestrictedRunStartCommand = Schema.Struct({
  type: Schema.Literal("restricted_run.start"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  text: Schema.String,
  restriction: OrchestrationV2RunRestriction,
  ifIdleAtSequence: NonNegativeInt,
});

/** Records which Bot a Home or task work thread created before threads carried it belongs to. */
export const OrchestrationV2BotStampCommand = Schema.Struct({
  type: Schema.Literal("thread.bot.stamp"),
  commandId: CommandId,
  threadId: ThreadId,
  botId: BotId,
});

/** Records what fresh start `requestId` prepared for its next turn. */
export const OrchestrationV2ConversationSummaryRecordCommand = Schema.Struct({
  type: Schema.Literal("thread.conversation.summary.record"),
  commandId: CommandId,
  threadId: ThreadId,
  requestId: CommandId,
  prepared: OrchestrationV2FreshConversationPreparation,
});

/** The provider took a steering message into its running turn. */
export const OrchestrationV2MessageSteerAcceptCommand = Schema.Struct({
  type: Schema.Literal("message.steer.accept"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
});

/** Names of the thread whose agent sent a message, looked up when its turn starts or steers. */
export interface MessageSenderNames {
  readonly threadTitle?: string | undefined;
  /** The Bot whose Home or work thread it is. */
  readonly botName?: string | undefined;
}

/** A sender thread in a message sender note, by title when it has one. */
export const quotedSenderThread = (threadId: ThreadId, title: string | undefined) =>
  title === undefined
    ? `T3 thread ${JSON.stringify(threadId)}`
    : `T3 thread ${JSON.stringify(title)} (threadId ${JSON.stringify(threadId)})`;
