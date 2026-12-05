import { layerCallerChangesAllowed } from "./McpToolAccess.testkit.ts";
import { expect, it } from "@effect/vitest";
import {
  BotId,
  EnvironmentId,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProviderInstanceId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";

import { OrchestratorProjectionError } from "../orchestration-v2/Orchestrator.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as McpCallerChanges from "./McpCallerChanges.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";

const supervisedThreadId = ThreadId.make("thread:supervised");
const planThreadId = ThreadId.make("thread:plan");
const fullAccessThreadId = ThreadId.make("thread:full-access");
const endedThreadId = ThreadId.make("thread:ended");
const backgroundThreadId = ThreadId.make("thread:background");
const oldProviderThreadId = ThreadId.make("thread:old-provider-background");
const archivedThreadId = ThreadId.make("thread:archived-background");
const unknownOwnerThreadId = ThreadId.make("thread:unknown-background-owner");
const noChangesThreadId = ThreadId.make("thread:no-changes");
const noChangesSubagentThreadId = ThreadId.make("thread:no-changes-subagent");
const unreadableTaskThreadId = ThreadId.make("thread:unreadable-task");
const plainSubagentThreadId = ThreadId.make("thread:plain-subagent");
// Recorded parents with no thread shell: one whose task row is restricted, one unrestricted.
const missingNoChangesParentId = ThreadId.make("thread:missing-no-changes-parent");
const missingPlainParentId = ThreadId.make("thread:missing-plain-parent");
const orphanedNoChangesSubagentThreadId = ThreadId.make("thread:orphaned-no-changes-subagent");
const orphanedPlainSubagentThreadId = ThreadId.make("thread:orphaned-plain-subagent");
const botHomeThreadId = ThreadId.make("bot-home:mail-bot:project");
const botSubagentThreadId = ThreadId.make("thread:mail-bot-subagent");
const readHomeThreadId = ThreadId.make("bot-home:mail-bot:bot-home-mail-bot");
const readHomeSubagentThreadId = ThreadId.make("thread:mail-bot-read-home-subagent");

const subagentShell = (threadId: ThreadId, parentThreadId: ThreadId) => {
  const shell = liveThreadShell(threadId);
  return {
    ...shell,
    lineage: { ...shell.lineage, parentThreadId, relationshipToParent: "subagent" as const },
  };
};

const backgroundShell = (threadId: ThreadId, providerInstanceId: ProviderInstanceId) => ({
  ...liveThreadShell(threadId, { activeRunId: null }),
  pendingBackgroundTasks: [
    { taskId: "task:background", kind: "subagent" as const, providerInstanceId },
  ],
});

const shells = new Map([
  [supervisedThreadId, liveThreadShell(supervisedThreadId, { runtimeMode: "approval-required" })],
  [
    planThreadId,
    liveThreadShell(planThreadId, { runtimeMode: "approval-required", interactionMode: "plan" }),
  ],
  [fullAccessThreadId, liveThreadShell(fullAccessThreadId)],
  [endedThreadId, liveThreadShell(endedThreadId, { activeRunId: null })],
  [backgroundThreadId, backgroundShell(backgroundThreadId, ProviderInstanceId.make("codex"))],
  [oldProviderThreadId, backgroundShell(oldProviderThreadId, ProviderInstanceId.make("claude"))],
  [
    archivedThreadId,
    {
      ...backgroundShell(archivedThreadId, ProviderInstanceId.make("codex")),
      archivedAt: liveThreadShell(archivedThreadId).updatedAt,
    },
  ],
  [
    unknownOwnerThreadId,
    {
      ...liveThreadShell(unknownOwnerThreadId, { activeRunId: null }),
      pendingBackgroundTasks: [{ taskId: "task:unknown", kind: "subagent" as const }],
    },
  ],
  [noChangesThreadId, liveThreadShell(noChangesThreadId)],
  [noChangesSubagentThreadId, subagentShell(noChangesSubagentThreadId, noChangesThreadId)],
  [unreadableTaskThreadId, liveThreadShell(unreadableTaskThreadId)],
  [plainSubagentThreadId, subagentShell(plainSubagentThreadId, fullAccessThreadId)],
  [
    orphanedNoChangesSubagentThreadId,
    subagentShell(orphanedNoChangesSubagentThreadId, missingNoChangesParentId),
  ],
  [
    orphanedPlainSubagentThreadId,
    subagentShell(orphanedPlainSubagentThreadId, missingPlainParentId),
  ],
  [botHomeThreadId, liveThreadShell(botHomeThreadId)],
  [botSubagentThreadId, subagentShell(botSubagentThreadId, botHomeThreadId)],
  [readHomeThreadId, liveThreadShell(readHomeThreadId)],
  [readHomeSubagentThreadId, subagentShell(readHomeSubagentThreadId, readHomeThreadId)],
]);

/** Stands in for the Bot task lookup; an unreadable task answers "none", as the live port does. */
const layerCallerChanges = Layer.succeed(McpCallerChanges.McpCallerChanges, {
  canReadThread: (home, target) =>
    Effect.succeed(home !== readHomeThreadId || target === botSubagentThreadId),
  forThread: (threadId) =>
    Effect.succeed(
      threadId === noChangesThreadId ||
        threadId === unreadableTaskThreadId ||
        threadId === missingNoChangesParentId
        ? "none"
        : threadId === readHomeThreadId
          ? "botTasks"
          : "allowed",
    ),
});

const threadCaller = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: `provider:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider:${threadId}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const clientCaller = (
  access: McpInvocationContext.McpClientCaller["access"],
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "client:session",
  thread: undefined,
  client: { sessionId: "session", label: "Claude Code", access },
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const probe = {
  success: Schema.Struct({ ran: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
    McpCallerChanges.McpCallerChanges,
  ],
};
const routineProbe = {
  ...probe,
  parameters: Schema.Struct({ botRoutine: Schema.optional(Schema.Boolean) }),
};
const ProbeToolkit = Toolkit.make(
  Tool.make("reads", probe),
  Tool.make("reads_thread", { ...probe, parameters: Schema.Struct({ threadId: ThreadId }) }),
  Tool.make("reads_as_caller", probe).annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  Tool.make("acts_as_caller", probe).annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  Tool.make("writes", probe),
  Tool.make("writes_with_capability", probe),
  Tool.make("writes_threads", {
    ...probe,
    parameters: Schema.Struct({ threadId: Schema.optional(ThreadId) }),
  }),
  Tool.make("starts_threads", {
    ...probe,
    parameters: Schema.Struct({
      runtimeMode: Schema.optional(RuntimeMode),
      interactionMode: Schema.optional(ProviderInteractionMode),
    }),
  }),
  Tool.make("starts_unstamped", probe),
  Tool.make("writes_environment", probe),
  Tool.make("writes_owner_work", probe),
  Tool.make("writes_bot_tasks", probe),
  Tool.make("writes_routine", routineProbe),
  Tool.make("starts_routine", routineProbe),
  Tool.make("writes_environment_routine", routineProbe),
);
const ran = Effect.succeed({ ran: "ran" });
/** The rule a scheduled task tool gives the Bot-level Home with read access: its Bot's routines. */
const botRoutine = (input: { readonly botRoutine?: boolean | undefined }) =>
  Effect.succeed(input.botRoutine === true);
const probeHandlers: McpToolAccess.Handlers<typeof ProbeToolkit.tools> = {
  reads: McpToolAccess.reads(() => ran),
  reads_thread: McpToolAccess.readsThread(() => ran),
  reads_as_caller: McpToolAccess.readsAsCaller(() => ran),
  acts_as_caller: McpToolAccess.actsAsCaller(() => ran),
  writes: McpToolAccess.writes(() => ran),
  writes_with_capability: McpToolAccess.writesWithCapability(() => ran),
  writes_threads: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    () => ran,
  ),
  starts_threads: McpToolAccess.startsThreads(
    (input) => input,
    (_, modes) =>
      Effect.succeed({
        ran: `${modes.runtimeMode}/${modes.interactionMode}${
          modes.botOrigin === undefined ? "" : ` for ${modes.botOrigin.botName}`
        }`,
      }),
    "stamped",
  ),
  starts_unstamped: McpToolAccess.startsThreads(
    () => ({}),
    () => ran,
    {
      refused: "start what cannot carry it",
    },
  ),
  writes_environment: McpToolAccess.writesEnvironment(() => ran),
  writes_owner_work: McpToolAccess.writesOwnerWork("drive owner work", () => ran),
  writes_bot_tasks: McpToolAccess.writesBotTasks(() => ran),
  writes_routine: McpToolAccess.writes(() => ran, { botTasks: botRoutine }),
  starts_routine: McpToolAccess.startsThreads(
    () => ({}),
    () => ran,
    { refused: "schedule tasks in this environment" },
    botRoutine,
  ),
  writes_environment_routine: McpToolAccess.writesEnvironment(() => ran, {
    botTasks: botRoutine,
  }),
};
const layerProbeHandlers = McpToolAccess.toLayer(ProbeToolkit, probeHandlers);

const unchecked = () => ran;

// `@ts-expect-error` fails the build if one ever compiles. Never called.
export const refusedAtCompileTime = () => {
  McpToolAccess.toLayer(ProbeToolkit, {
    ...probeHandlers,
    // @ts-expect-error a handler that skips its declaration
    reads: unchecked,
  });
  McpToolAccess.toLayer(ProbeToolkit, {
    ...probeHandlers,
    // @ts-expect-error a declaration's fields copied onto an unchecked handler
    reads: Object.assign(
      unchecked,
      McpToolAccess.reads(() => ran),
    ),
  });
  // @ts-expect-error a declaration built outside McpToolAccess
  McpToolAccess.Declaration.make(unchecked);
  // @ts-expect-error a declaration constructed directly
  new McpToolAccess.Declaration(unchecked); // oxlint-disable-line eslint/no-new -- This type-contract test checks direct construction.
  // @ts-expect-error a handlers layer built outside McpToolAccess
  McpToolAccess.HandlersLayer.make(Layer.empty);
  // @effect-diagnostics-next-line anyUnknownInErrorContext:off
  McpHttpServer.toolkitRegistration(
    ProbeToolkit,
    // @ts-expect-error a handlers layer that skipped `McpToolAccess.toLayer`
    ProbeToolkit.toLayer({
      reads: unchecked,
      reads_as_caller: unchecked,
      acts_as_caller: unchecked,
      writes: unchecked,
      writes_with_capability: unchecked,
      writes_threads: unchecked,
      starts_threads: unchecked,
      starts_unstamped: unchecked,
      writes_environment: unchecked,
      writes_owner_work: unchecked,
      writes_bot_tasks: unchecked,
      writes_routine: unchecked,
      starts_routine: unchecked,
      writes_environment_routine: unchecked,
    }),
  );
};

const probeServer = (threads: Layer.Layer<ThreadManagement.ThreadManagementService>) =>
  McpHttpServer.toolkitRegistration(ProbeToolkit, layerProbeHandlers).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(threads),
    Layer.provideMerge(layerCallerChanges),
  );

const decodeOutcome = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([Schema.Struct({ ran: Schema.String }), Schema.Struct({ code: Schema.String })]),
  ),
);

const call = (
  tool: string,
  scope: McpInvocationContext.McpInvocationScope,
  args: Record<string, unknown> = {},
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name: tool, arguments: args })),
    Effect.flatMap(({ content }) =>
      decodeOutcome(content.map((part) => (part.type === "text" ? part.text : "")).join("")),
    ),
    Effect.map((outcome) => ("code" in outcome ? outcome.code : outcome.ran)),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );

const supervised = threadCaller(supervisedThreadId);
const plan = threadCaller(planThreadId);
const fullAccess = threadCaller(fullAccessThreadId);
const ended = threadCaller(endedThreadId);
const background = threadCaller(backgroundThreadId);
const oldProviderBackground = threadCaller(oldProviderThreadId);
const archivedBackground = threadCaller(archivedThreadId);
const unknownOwnerBackground = threadCaller(unknownOwnerThreadId);
const mismatchedProvider = {
  ...background,
  thread: { ...background.thread!, providerInstanceId: ProviderInstanceId.make("claude") },
};
const supervisedClient = clientCaller("approval-required");
const fullAccessClient = clientCaller("full-access");
const readOnlyClient = clientCaller("read-only");
const linkedClient: McpInvocationContext.McpInvocationScope = {
  ...supervisedClient,
  client: { ...supervisedClient.client!, linked: true },
};
// A full-access link's agents can do anything this environment's user can.
const fullAccessLinkedClient: McpInvocationContext.McpInvocationScope = {
  ...fullAccessClient,
  client: { ...fullAccessClient.client!, linked: true },
};
// An administrator's ceiling narrows every client to it.
const atCeilingClient: McpInvocationContext.McpInvocationScope = {
  ...fullAccessClient,
  runtimeModeCeiling: "auto",
  client: {
    ...fullAccessClient.client!,
    narrowedTo: { runtimeMode: "auto", interactionMode: "default" },
  },
};

// Such a link's request made for its environment's Bot.
const botLinkedClient: McpInvocationContext.McpInvocationScope = {
  ...fullAccessLinkedClient,
  client: {
    ...fullAccessLinkedClient.client!,
    botOrigin: {
      environmentId: EnvironmentId.make("environment-laptop"),
      botId: BotId.make("researcher"),
      botName: "Researcher",
    },
  },
};
const previewOnly = { ...fullAccess, capabilities: new Set(["preview"] as const) };
const sealedLoad = { ...fullAccess, thread: { ...fullAccess.thread!, sealedLoad: true as const } };
const noChanges = threadCaller(noChangesThreadId);
const noChangesSubagent = threadCaller(noChangesSubagentThreadId);
const unreadableTask = threadCaller(unreadableTaskThreadId);
const plainSubagent = threadCaller(plainSubagentThreadId);
const botHome = threadCaller(botHomeThreadId);
const botSubagent = threadCaller(botSubagentThreadId);
const readHome = threadCaller(readHomeThreadId);
const readHomeSubagent = threadCaller(readHomeSubagentThreadId);
const orphanedNoChangesSubagent = threadCaller(orphanedNoChangesSubagentThreadId);
const orphanedPlainSubagent = threadCaller(orphanedPlainSubagentThreadId);

it.effect.each([
  ["reads", ended, {}, "ran"],
  ["reads", supervisedClient, {}, "ran"],
  ["reads", readOnlyClient, {}, "ran"],

  ["writes", readOnlyClient, {}, "capability_denied"],
  ["writes_threads", readOnlyClient, { threadId: supervisedThreadId }, "capability_denied"],
  ["starts_threads", readOnlyClient, {}, "capability_denied"],
  ["writes_environment", readOnlyClient, {}, "capability_denied"],

  ["reads_as_caller", ended, {}, "ran"],
  ["acts_as_caller", supervised, {}, "ran"],
  ["acts_as_caller", ended, {}, "parent_not_active"],
  ["acts_as_caller", background, {}, "ran"],
  ["acts_as_caller", oldProviderBackground, {}, "parent_not_active"],
  ["acts_as_caller", mismatchedProvider, {}, "parent_not_active"],
  ["acts_as_caller", archivedBackground, {}, "parent_not_active"],
  ["acts_as_caller", unknownOwnerBackground, {}, "parent_not_active"],

  ["writes", supervised, {}, "ran"],
  ["writes", ended, {}, "parent_not_active"],
  ["writes", background, {}, "ran"],
  ["writes", oldProviderBackground, {}, "parent_not_active"],
  ["writes", supervisedClient, {}, "ran"],
  ["writes", previewOnly, {}, "capability_denied"],
  ["writes_environment", previewOnly, {}, "capability_denied"],

  ["writes_with_capability", previewOnly, {}, "ran"],
  ["writes_with_capability", readOnlyClient, {}, "capability_denied"],
  ["writes_with_capability", ended, {}, "parent_not_active"],
  ["writes", linkedClient, {}, "capability_denied"],
  ["writes_with_capability", linkedClient, {}, "capability_denied"],
  ["writes", fullAccessLinkedClient, {}, "ran"],
  ["writes_with_capability", fullAccessLinkedClient, {}, "ran"],
  // What a link starts for its Bot carries that Bot, or is not started.
  ["starts_threads", fullAccessLinkedClient, {}, "full-access/default"],
  ["starts_threads", botLinkedClient, {}, "full-access/default for Researcher"],
  ["starts_unstamped", fullAccessLinkedClient, {}, "ran"],
  ["starts_unstamped", botLinkedClient, {}, "capability_denied"],

  ["writes_threads", supervised, {}, "ran"],
  ["writes_threads", supervised, { threadId: planThreadId }, "ran"],
  [
    "writes_threads",
    supervised,
    { threadId: fullAccessThreadId },
    "runtime_mode_escalation_denied",
  ],
  ["writes_threads", plan, { threadId: supervisedThreadId }, "interaction_mode_escalation_denied"],
  ["writes_threads", fullAccess, { threadId: supervisedThreadId }, "ran"],
  ["writes_threads", ended, { threadId: supervisedThreadId }, "parent_not_active"],
  ["writes_threads", supervisedClient, { threadId: supervisedThreadId }, "ran"],
  [
    "writes_threads",
    supervisedClient,
    { threadId: fullAccessThreadId },
    "runtime_mode_escalation_denied",
  ],
  ["writes_threads", supervised, { threadId: "thread:missing" }, "ran"],

  ["starts_threads", supervised, {}, "approval-required/default"],
  ["starts_threads", supervised, { runtimeMode: "full-access" }, "runtime_mode_escalation_denied"],
  ["starts_threads", plan, {}, "approval-required/plan"],
  ["starts_threads", plan, { interactionMode: "default" }, "interaction_mode_escalation_denied"],
  ["starts_threads", fullAccess, { runtimeMode: "auto", interactionMode: "plan" }, "auto/plan"],
  ["starts_threads", ended, {}, "parent_not_active"],
  ["starts_threads", supervisedClient, {}, "approval-required/default"],
  ["starts_threads", supervisedClient, { runtimeMode: "auto" }, "runtime_mode_escalation_denied"],
  ["starts_threads", fullAccessClient, { runtimeMode: "full-access" }, "full-access/default"],

  ["writes_environment", fullAccess, {}, "ran"],
  ["writes_environment", supervised, {}, "capability_denied"],
  ["writes_environment", plan, {}, "capability_denied"],
  ["writes_environment", fullAccessClient, {}, "ran"],
  ["writes_environment", supervisedClient, {}, "capability_denied"],

  ["writes_owner_work", fullAccess, {}, "ran"],
  ["writes_owner_work", supervised, {}, "capability_denied"],
  ["writes_owner_work", plan, {}, "capability_denied"],
  ["writes_owner_work", ended, {}, "parent_not_active"],
  ["writes_owner_work", fullAccessClient, {}, "ran"],
  ["writes_owner_work", supervisedClient, {}, "capability_denied"],
  ["writes_owner_work", readOnlyClient, {}, "capability_denied"],
  ["writes_owner_work", linkedClient, {}, "capability_denied"],
  ["writes_owner_work", fullAccessLinkedClient, {}, "ran"],
  ["writes_owner_work", atCeilingClient, {}, "ran"],
  ["writes_environment", atCeilingClient, {}, "capability_denied"],

  // A No changes task reads, and is refused every change however its thread's mode reads.
  ["reads", noChanges, {}, "ran"],
  ["reads_as_caller", noChanges, {}, "ran"],
  ["acts_as_caller", noChanges, {}, "capability_denied"],
  ["writes", noChanges, {}, "capability_denied"],
  ["writes_with_capability", noChanges, {}, "capability_denied"],
  ["writes_threads", noChanges, {}, "capability_denied"],
  ["writes_threads", noChanges, { threadId: fullAccessThreadId }, "capability_denied"],
  ["starts_threads", noChanges, {}, "capability_denied"],
  ["writes_environment", noChanges, {}, "capability_denied"],
  // Its subagents act for it.
  ["reads_as_caller", noChangesSubagent, {}, "ran"],
  ["acts_as_caller", noChangesSubagent, {}, "capability_denied"],
  ["writes", noChangesSubagent, {}, "capability_denied"],
  ["starts_threads", noChangesSubagent, {}, "capability_denied"],
  // A task that cannot be read is treated as restricted.
  ["writes", unreadableTask, {}, "capability_denied"],
  // So is a subagent whose recorded parent cannot be found.
  ["reads_as_caller", orphanedNoChangesSubagent, {}, "ran"],
  ["writes", orphanedNoChangesSubagent, {}, "capability_denied"],
  ["acts_as_caller", orphanedNoChangesSubagent, {}, "capability_denied"],
  ["writes", orphanedPlainSubagent, {}, "capability_denied"],
  // A restricted Bot run's sealed load reads, and is refused every change a full-access thread makes.
  ["reads", sealedLoad, {}, "ran"],
  ["reads_as_caller", sealedLoad, {}, "ran"],
  ["acts_as_caller", sealedLoad, {}, "capability_denied"],
  ["writes", sealedLoad, {}, "capability_denied"],
  ["writes_with_capability", sealedLoad, {}, "capability_denied"],
  ["writes_threads", sealedLoad, {}, "capability_denied"],
  ["starts_threads", sealedLoad, {}, "capability_denied"],
  ["writes_environment", sealedLoad, {}, "capability_denied"],
  ["writes_owner_work", noChanges, {}, "capability_denied"],
  ["writes_owner_work", sealedLoad, {}, "capability_denied"],
  ["writes_owner_work", readHome, {}, "capability_denied"],
  // The Bot-level Home with read access reads and changes things only through its Bot's tasks.
  ["reads", readHome, {}, "ran"],
  ["reads_as_caller", readHome, {}, "ran"],
  ["acts_as_caller", readHome, {}, "capability_denied"],
  ["writes", readHome, {}, "capability_denied"],
  ["writes_with_capability", readHome, {}, "capability_denied"],
  ["writes_threads", readHome, {}, "capability_denied"],
  ["starts_threads", readHome, {}, "capability_denied"],
  ["writes_environment", readHome, {}, "capability_denied"],
  ["writes_bot_tasks", readHome, {}, "ran"],
  ["reads_thread", readHome, { threadId: botSubagentThreadId }, "ran"],
  ["reads_thread", readHome, { threadId: noChangesThreadId }, "capability_denied"],
  ["writes", readHomeSubagent, {}, "capability_denied"],
  ["writes_bot_tasks", readHomeSubagent, {}, "ran"],
  // Bot task writes keep every other check of an environment write.
  ["writes_bot_tasks", fullAccess, {}, "ran"],
  ["writes_bot_tasks", supervised, {}, "capability_denied"],
  ["writes_bot_tasks", noChanges, {}, "capability_denied"],
  ["writes_bot_tasks", sealedLoad, {}, "capability_denied"],
  ["writes_bot_tasks", readOnlyClient, {}, "capability_denied"],
  // Its Bot's routines are tasks too; every other scheduled task stays refused.
  ["writes_routine", readHome, { botRoutine: true }, "ran"],
  ["writes_routine", readHome, {}, "capability_denied"],
  ["starts_routine", readHome, { botRoutine: true }, "ran"],
  ["starts_routine", readHome, {}, "capability_denied"],
  ["writes_environment_routine", readHome, { botRoutine: true }, "ran"],
  ["writes_environment_routine", readHome, {}, "capability_denied"],
  ["writes_routine", readHomeSubagent, { botRoutine: true }, "ran"],
  ["writes_routine", noChanges, { botRoutine: true }, "capability_denied"],
  ["starts_routine", sealedLoad, { botRoutine: true }, "capability_denied"],
  ["writes_environment_routine", supervised, { botRoutine: true }, "capability_denied"],
  // Others are unchanged.
  ["writes", plainSubagent, {}, "ran"],
  ["writes_environment", fullAccess, {}, "ran"],
] as const)("%s from %o with %o: %s", ([tool, scope, args, expected]) =>
  call(tool, scope, args).pipe(
    Effect.map((outcome) => expect(outcome).toBe(expected)),
    Effect.provide(
      probeServer(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
        }),
      ),
    ),
  ),
);

it("refuses a declaration or handlers layer that only wears another's fields", () => {
  const copiedDeclaration = Object.assign(
    unchecked,
    McpToolAccess.reads(() => ran),
  );
  expect(() =>
    McpToolAccess.toLayer(ProbeToolkit, {
      ...probeHandlers,
      // @ts-expect-error a declaration's fields copied onto an unchecked handler
      reads: copiedDeclaration,
    }),
  ).toThrow(TypeError);
  const copiedLayer = Object.assign(Layer.empty, layerProbeHandlers);
  expect(() => McpToolAccess.HandlersLayer.layer(copiedLayer)).toThrow(TypeError);
});

it.effect("refuses a change when the calling thread cannot be read", () =>
  call("writes", supervised).pipe(
    Effect.map((outcome) => expect(outcome).toBe("orchestration_error")),
    Effect.provide(
      probeServer(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (threadId) =>
            Effect.fail(new OrchestratorProjectionError({ threadId, cause: "unreadable" })),
        }),
      ),
    ),
  ),
);

const box = EnvironmentId.make("environment-box");
const here = EnvironmentId.make("environment");
const linkedProbe = {
  ...probe,
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    runtimeMode: Schema.optional(RuntimeMode),
    interactionMode: Schema.optional(ProviderInteractionMode),
  }),
};
const LinkedProbeToolkit = Toolkit.make(
  Tool.make("reads", linkedProbe).annotate(Tool.Readonly, true),
  Tool.make("writes", linkedProbe),
  Tool.make("writes_with_capability", linkedProbe),
  Tool.make("writes_threads", linkedProbe),
  Tool.make("starts_threads", linkedProbe),
  Tool.make("writes_environment", linkedProbe),
);
/** Runs here, and tells whether `environmentId` reached the handler. */
const ranHere = <P extends object>(params: P) =>
  Effect.succeed({ ran: "environmentId" in params ? "saw environmentId" : "here" });

const linkedProbeServer = McpHttpServer.toolkitRegistration(
  LinkedProbeToolkit,
  McpToolAccess.toLayer(LinkedProbeToolkit, {
    reads: McpToolAccess.reads(ranHere),
    writes: McpToolAccess.writes(ranHere),
    writes_with_capability: McpToolAccess.writesWithCapability(ranHere),
    writes_threads: McpToolAccess.writesThreads((input) => [input.threadId], ranHere),
    starts_threads: McpToolAccess.startsThreads((input) => input, ranHere, "stamped"),
    writes_environment: McpToolAccess.writesEnvironment(ranHere),
  }),
).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
    }),
  ),
  Layer.provideMerge(layerCallerChanges),
  // Stands in for the linked environment, answering with where the call went.
  Layer.provide(
    Layer.mock(PeerForwarding.PeerForwarding)({
      call: (_scope, tool, environmentId) =>
        Effect.succeed({ ran: `${tool.name} in ${environmentId}` } as never),
    }),
  ),
);

it.effect.each([
  ["reads", supervised, { environmentId: box }, "reads in environment-box"],
  ["reads", supervised, { environmentId: here }, "here"],
  ["reads", supervised, {}, "here"],

  // The caller is checked here before anything goes.
  ["writes", readOnlyClient, { environmentId: box }, "capability_denied"],
  ["writes", ended, { environmentId: box }, "parent_not_active"],
  ["writes", supervised, { environmentId: box }, "writes in environment-box"],
  ["writes_with_capability", readOnlyClient, { environmentId: box }, "capability_denied"],
  [
    "starts_threads",
    plan,
    { environmentId: box, interactionMode: "default" },
    "interaction_mode_escalation_denied",
  ],
  ["starts_threads", plan, { environmentId: box }, "starts_threads in environment-box"],
  ["writes_environment", supervised, { environmentId: box }, "capability_denied"],
  [
    "writes_environment",
    fullAccess,
    { environmentId: box },
    "writes_environment in environment-box",
  ],
  ["writes_environment", fullAccess, { environmentId: here }, "here"],
  ["reads", botHome, { environmentId: box }, "reads in environment-box"],
  ["writes", botHome, { environmentId: box }, "writes in environment-box"],
  ["writes_environment", botHome, { environmentId: box }, "writes_environment in environment-box"],
  ["writes_environment", botHome, { environmentId: here }, "here"],
  ["starts_threads", botSubagent, { environmentId: box }, "starts_threads in environment-box"],
  // A No changes task cannot reach a linked environment's tools either.
  ["reads", noChanges, { environmentId: box }, "reads in environment-box"],
  ["writes", noChanges, { environmentId: box }, "capability_denied"],
  ["writes_threads", noChanges, { environmentId: box }, "capability_denied"],
  ["starts_threads", noChanges, { environmentId: box }, "capability_denied"],
  ["writes_environment", noChanges, { environmentId: box }, "capability_denied"],
  ["writes", orphanedNoChangesSubagent, { environmentId: box }, "capability_denied"],
  ["starts_threads", orphanedPlainSubagent, { environmentId: box }, "capability_denied"],

  // A thread id names a thread where the call runs, and is checked there.
  [
    "writes_threads",
    supervised,
    { environmentId: box, threadId: fullAccessThreadId },
    "writes_threads in environment-box",
  ],
  [
    "writes_threads",
    supervised,
    { environmentId: here, threadId: fullAccessThreadId },
    "runtime_mode_escalation_denied",
  ],
] as const)("a linked %s from %o with %o: %s", ([tool, scope, args, expected]) =>
  call(tool, scope, args).pipe(
    Effect.map((outcome) => expect(outcome).toBe(expected)),
    Effect.provide(linkedProbeServer),
  ),
);

it.effect("refuses a linked environment to a tool that acts as its calling thread", () =>
  Effect.gen(function* () {
    const CallerToolkit = Toolkit.make(
      Tool.make("acts_as_caller", linkedProbe).annotate(
        McpSchema.EnabledWhen,
        McpInvocationContext.hiddenFromOutsideClients,
      ),
    );
    const built = yield* Layer.build(
      McpToolAccess.HandlersLayer.layer(
        McpToolAccess.toLayer(CallerToolkit, {
          acts_as_caller: McpToolAccess.actsAsCaller(ranHere),
        }),
      ),
    ).pipe(Effect.scoped, Effect.exit);
    expect(Exit.isFailure(built) && Cause.hasDies(built.cause)).toBe(true);
  }),
);

it.effect("runs two history reads at a time, so a burst leaves SQLite readers for the UI", () =>
  Effect.gen(function* () {
    let running = 0;
    let mostRunning = 0;
    const HistoryToolkit = Toolkit.make(Tool.make("reads", probe));
    const built = yield* HistoryToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(
          McpToolAccess.toLayer(HistoryToolkit, {
            reads: McpToolAccess.readsHistory(() =>
              Effect.gen(function* () {
                mostRunning = Math.max(mostRunning, ++running);
                // Every caller that got in is counted before the first one leaves.
                yield* Effect.yieldNow;
                running--;
                return { ran: "ran" };
              }),
            ),
          }),
        ),
      ),
    );
    yield* Effect.forEach(
      Array.from({ length: 6 }),
      () => built.handle("reads", {}).pipe(Stream.unwrap, Stream.runDrain),
      { concurrency: "unbounded", discard: true },
    );
    expect(mostRunning).toBe(2);
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, fullAccessClient),
    Effect.provide(
      Layer.mergeAll(Layer.mock(ThreadManagement.ThreadManagementService)({}), layerCallerChanges),
    ),
  ),
);

// Discovery hides these tools. The handler must refuse on its own if that ever changes.
it.effect.each(["reads_as_caller", "acts_as_caller"] as const)(
  "%s refuses an outside client behind discovery",
  (tool) =>
    Effect.gen(function* () {
      const built = yield* ProbeToolkit;
      const { result } = yield* built
        .handle(tool, {})
        .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption));
      expect(result).toMatchObject({ code: "thread_credential_required" });
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(layerProbeHandlers).pipe(
          Layer.provideMerge(
            Layer.merge(
              layerCallerChangesAllowed,
              Layer.mock(ThreadManagement.ThreadManagementService)({}),
            ),
          ),
        ),
      ),
      Effect.provideService(McpInvocationContext.McpInvocationContext, fullAccessClient),
    ),
);

it.effect("refuses to build a thread-bound tool that outside clients would be offered", () =>
  Effect.gen(function* () {
    const CallerToolkit = Toolkit.make(Tool.make("reads_as_caller", probe));
    const built = yield* Layer.build(
      McpToolAccess.HandlersLayer.layer(
        McpToolAccess.toLayer(CallerToolkit, {
          reads_as_caller: McpToolAccess.readsAsCaller(() => ran),
        }),
      ),
    ).pipe(Effect.scoped, Effect.exit);
    expect(Exit.isFailure(built) && Cause.pretty(built.cause)).toContain(
      "reads_as_caller acts as its calling thread",
    );
  }),
);
