// @effect-diagnostics nodeBuiltinImport:off -- workflow fixtures use files and the fake Claude CLI uses Node streams
import * as NodePath from "node:path";
import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { beforeEach, vi } from "vite-plus/test";
import type { SDKMessage, SDKResultMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ClaudeSettings,
  EnvironmentId,
  MAC_CALENDAR_CONNECTION_ID,
  McpConnectionId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as McpConnectionDelivery from "../../mcpConnections/McpConnectionDelivery.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { type ClaudeModelCatalog } from "../../provider/ClaudeModelCatalog.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ClaudeAdapterV2 from "./ClaudeAdapterV2.ts";
import * as ClaudeBot from "./claudeBotLoad.ts";
import * as ClaudeBotInstructions from "./claudeBotInstructions.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";

// Fork-only tests, kept out of ClaudeAdapterV2.test.ts so upstream changes there don't conflict.
// The helpers they share are copies: importing a test file would register its tests again.
vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof ClaudeSdk>()),
  resolveSettings: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(ClaudeSdk.resolveSettings).mockReset().mockResolvedValue({
    effective: {},
    provenance: {},
    sources: [],
  });
});

const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});

const CLAUDE_TEST_MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
  model: "claude-sonnet-4-6",
  options: [{ id: "effort", value: "ultrathink" }],
} satisfies ModelSelection;

const CLAUDE_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

function makeClaudeTestAppThread(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly title?: string;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: ProjectId.make(`project-${input.threadId}`),
    title: input.title ?? "Claude attachment test",
    providerInstanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: input.providerThread.id,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: input.threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function makeClaudeTestTurnInput(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly attemptId: RunAttemptId;
  readonly text: string;
  readonly attachments: ProviderAdapter.ProviderAdapterV2TurnInput["message"]["attachments"];
  readonly providerTurnOrdinal?: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly title?: string;
  readonly messageCreatedBy?: ProviderAdapter.ProviderAdapterV2TurnInput["message"]["createdBy"];
  readonly messageCreationSource?: ProviderAdapter.ProviderAdapterV2TurnInput["message"]["creationSource"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
  readonly applicationInstructions?: string;
}): ProviderAdapter.ProviderAdapterV2TurnInput {
  return {
    ...(input.applicationInstructions === undefined
      ? {}
      : { applicationInstructions: input.applicationInstructions }),
    appThread: makeClaudeTestAppThread(input),
    threadId: input.threadId,
    runId: RunId.make(`run-${input.attemptId}`),
    runOrdinal: 1,
    providerTurnOrdinal: input.providerTurnOrdinal ?? 1,
    ...(input.nativeThreadHasTurns === undefined
      ? {}
      : { nativeThreadHasTurns: input.nativeThreadHasTurns }),
    attemptId: input.attemptId,
    rootNodeId: NodeId.make(`node-${input.attemptId}`),
    providerThread: input.providerThread,
    message: {
      createdBy: input.messageCreatedBy ?? "user",
      creationSource: input.messageCreationSource ?? "web",
      messageId: MessageId.make(`message-${input.attemptId}`),
      text: input.text,
      attachments: input.attachments,
    },
    modelSelection: input.modelSelection ?? CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: input.runtimePolicy ?? CLAUDE_TEST_RUNTIME_POLICY,
  };
}

describe("ClaudeAdapterV2 append-system-prompt-file launch argument", () => {
  const startTurnWithLaunchArgs = Effect.fnUntraced(function* (
    launchArgs: string,
    cwd: string,
    nativeMemory?: ProviderAdapter.ProviderAdapterV2RuntimePolicy["nativeMemory"],
    bot?: {
      readonly policy?: Partial<ProviderAdapter.ProviderAdapterV2RuntimePolicy>;
      readonly applicationInstructions?: string;
      readonly offered?: Array<unknown>;
      /** What the opened process reports; "absent" leaves the report out. */
      readonly claudeCodeVersion?: string | "absent";
      /** The thread has T3 Code's MCP session. */
      readonly mcpSession?: boolean;
      readonly text?: string;
    },
    disabledSkills: ReadonlyArray<string> = [],
  ) {
    const fileSystem = yield* FileSystem.FileSystem;
    if (bot?.mcpSession === true)
      yield* (yield* McpProviderSessions.McpProviderSessions).set({
        environmentId: EnvironmentId.make("environment-claude-append-file"),
        threadId: ThreadId.make("thread-claude-append-file"),
        providerSessionId: "mcp-session-claude-append-file",
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer t3-session-secret",
        browserToolsAvailable: true,
      });
    const opened: Array<ClaudeAdapterV2.ClaudeAgentSdkQueryOptions> = [];
    let closed = 0;
    const version = bot?.claudeCodeVersion ?? "2.1.326";
    const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
      instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
      settings: { ...DEFAULT_CLAUDE_SETTINGS, launchArgs },
      environment: {},
      attachmentsDir: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-append-" }),
      fileSystem,
      path: yield* Path.Path,
      random: yield* SecureRandom.SecureRandom,
      idAllocator: yield* IdAllocator.IdAllocatorV2,
      queryRunner: {
        allocateSessionId: Effect.succeed("native-thread-claude-append-file"),
        open: (input) =>
          Effect.sync(() => {
            opened.push(input.options);
            return {
              messages: Stream.never,
              offer: (message: unknown) => Effect.sync(() => bot?.offered?.push(message)),
              setModel: () => Effect.void,
              applyFlagSettings: () => Effect.void,
              setPermissionMode: () => Effect.void,
              renameSession: () => Effect.void,
              backgroundTasks: () => Effect.succeed(false),
              mcpServerStatus: Effect.succeed([]),
              readMcpResource: () => Effect.die("unexpected MCP resource read"),
              callMcpTool: () => Effect.die("unexpected MCP tool call"),
              mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
              mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
              reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
              listPermissionRules: Effect.die("unexpected permission rules read"),
              stopTask: () => Effect.void,
              interrupt: Effect.void,
              close: Effect.sync(() => {
                closed++;
              }),
              ...(version === "absent" ? {} : { claudeCodeVersion: Effect.succeed(version) }),
            };
          }),
        forkSession: () => Effect.die("unused"),
        subagentLaunchToolUseId: () => Effect.succeed(null),
        subagentModel: () => Effect.succeed(null),
        assertComplete: Effect.void,
      },
    });
    const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
      runtimeMode: "full-access",
      ...(nativeMemory === undefined ? {} : { nativeMemory }),
      interactionMode: "default",
      cwd,
      ...bot?.policy,
    });
    const threadId = ThreadId.make("thread-claude-append-file");
    if (disabledSkills.length > 0) {
      yield* (yield* McpProviderSessions.McpProviderSessions).set({
        environmentId: EnvironmentId.make("environment-claude-append-file"),
        threadId,
        providerSessionId: "mcp-session-claude-append-file",
        providerInstanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer secret-claude-token",
        browserToolsAvailable: true,
        tools: { servers: [], disabledSkills, fingerprint: "a" },
      });
    }
    const runtime = yield* adapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make("provider-session-claude-append-file"),
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      runtimePolicy,
    });
    const providerThread = yield* runtime.ensureThread({
      threadId,
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      runtimePolicy,
    });
    const exit = yield* runtime
      .startTurn(
        makeClaudeTestTurnInput({
          threadId,
          providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("attempt-claude-append-file"),
          text: bot?.text ?? "What is the sentinel?",
          attachments: [],
          runtimePolicy,
          ...(bot?.applicationInstructions === undefined
            ? {}
            : { applicationInstructions: bot.applicationInstructions }),
        }),
      )
      .pipe(Effect.exit);
    return { exit, opened, closed: () => closed };
  });

  it.effect.each([
    ["disabled", false],
    [undefined, true],
  ] as const)(
    "honors native memory policy %s over enabled user settings",
    ([nativeMemory, enabled]) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-memory-" });
          const settings = {
            autoMemoryEnabled: true,
            env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0", MEMORY_SENTINEL: "preserved" },
          };
          yield* fileSystem.writeFileString(
            NodePath.join(cwd, "user-settings.json"),
            JSON.stringify(settings),
          );
          for (const launchArgs of [
            `--settings '${JSON.stringify(settings)}'`,
            "--settings user-settings.json",
          ]) {
            const { exit, opened } = yield* startTurnWithLaunchArgs(launchArgs, cwd, nativeMemory);
            assert.isTrue(Exit.isSuccess(exit));
            assert.lengthOf(opened, 1);
            assert.deepInclude(opened[0]!.settings, {
              autoMemoryEnabled: enabled,
              env: {
                CLAUDE_CODE_DISABLE_AUTO_MEMORY: enabled ? "0" : "1",
                MEMORY_SENTINEL: "preserved",
              },
            });
            assert.isUndefined(opened[0]!.extraArgs?.["settings"]);
          }
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              McpProviderSessions.layer,
              NodeServices.layer,
              NodeCrypto.layer,
            ),
          ),
        ),
      ),
  );

  it.effect.each([
    [
      { nativeTools: "readOnly" },
      "linux",
      "ProviderAdapterSealRefusedError",
      "No changes, which its provider can't enforce here because it is only verified on macOS",
    ],
    [
      { nativeTools: "t3BotOnly", mcpConnections: [] },
      "linux",
      "ProviderAdapterSealRefusedError",
      "This Bot maintenance turn can't be restricted here because it is only verified on macOS",
    ],
    [
      { nativeTools: "readOnlyT3Bot", mcpConnections: [] },
      "linux",
      "ProviderAdapterSealRefusedError",
      "This Bot's Home has read access, which its provider can't enforce here because it is only verified on macOS",
    ],
    [
      { nativeTools: "t3BotOnly", mcpConnections: [] },
      "darwin",
      "ProviderAdapterSealRefusedError",
      "it needs an existing conversation with T3 Code's tools connected",
    ],
    [
      { mcpConnections: [McpConnectionId.make("2a2a2a2a-0000-4000-8000-00000000002a")] },
      "linux",
      "ProviderAdapterMcpConnectionsRefusedError",
      "on Claude they are only verified on macOS",
    ],
    [
      { mcpConnections: [McpConnectionId.make("2a2a2a2a-0000-4000-8000-00000000002a")] },
      "darwin",
      "ProviderAdapterMcpConnectionsRefusedError",
      "this server cannot read its MCP connections",
    ],
    [
      { mcpConnections: [], userMcpServers: "enabled" },
      "darwin",
      "ProviderAdapterMcpConnectionsRefusedError",
      "only Codex can load your own MCP servers",
    ],
  ] as const)(
    "refuses a Bot policy it cannot enforce before Claude opens: %j on %s",
    ([policy, platform, tag, message]) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-refuse-" });
          const { exit, opened } = yield* startTurnWithLaunchArgs("", cwd, "disabled", {
            policy,
          }).pipe(Effect.provideService(HostProcess.Platform, platform));
          assert.lengthOf(opened, 0);
          assert.isTrue(Exit.isFailure(exit));
          if (Exit.isFailure(exit)) {
            const error = Cause.squash(exit.cause) as { readonly _tag: string; message: string };
            assert.equal(error._tag, tag);
            assert.include(error.message, message);
          }
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              McpProviderSessions.layer,
              NodeServices.layer,
              NodeCrypto.layer,
            ),
          ),
        ),
      ),
  );

  it.effect("loads a Bot thread with only T3 Code's MCP server and no plugins", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-isolated-" });
        yield* fileSystem.makeDirectory(NodePath.join(cwd, ".claude"));
        yield* fileSystem.writeFileString(
          NodePath.join(cwd, ".claude", "settings.json"),
          JSON.stringify({ enabledPlugins: { "project-plugin@market": true } }),
        );
        const launchArgs = `--mcp-config extra.json --agents '{"a":{}}' --plugin-dir /plugins --fallback-model sonnet --settings '${JSON.stringify({ enabledPlugins: { "flag-plugin@market": true } })}'`;
        const plain = yield* startTurnWithLaunchArgs(launchArgs, cwd);
        assert.isUndefined(plain.opened[0]?.strictMcpConfig);
        assert.equal(plain.opened[0]?.extraArgs?.["mcp-config"], "extra.json");

        const { exit, opened } = yield* startTurnWithLaunchArgs(launchArgs, cwd, "disabled", {
          policy: { mcpConnections: [] },
        });
        assert.isTrue(Exit.isSuccess(exit));
        const options = opened[0] ?? assert.fail("Claude did not open");
        assert.isTrue(options.strictMcpConfig);
        for (const flag of ["mcp-config", "agents", "plugin-dir"]) {
          assert.isUndefined(options.extraArgs?.[flag], flag);
        }
        assert.equal(options.extraArgs?.["fallback-model"], "sonnet");
        const settings = options.settings as Record<string, unknown> & {
          readonly enabledPlugins: Record<string, unknown>;
          readonly env: Record<string, string>;
        };
        assert.isTrue(settings["disableClaudeAiConnectors"]);
        assert.isFalse(settings["syncClaudeAiPlugins"]);
        assert.isFalse(settings.enabledPlugins["project-plugin@market"]);
        assert.isFalse(settings.enabledPlugins["flag-plugin@market"]);
        assert.equal(settings.env["CLAUDE_CODE_PLUGIN_DIRS"], "");
        assert.equal(settings["autoMemoryEnabled"], false);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            McpProviderSessions.layer,
            NodeServices.layer,
            NodeCrypto.layer,
          ),
        ),
      ),
    ),
  );

  it.effect(
    "seals a No changes load to read tools and dontAsk, whatever launch flags or grants ask",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-sealed-" });
          const launchArgs = `--tools Bash,Write --allowedTools Bash --permission-mode bypassPermissions --dangerously-skip-permissions --agents '{"a":{}}' --fallback-model sonnet --settings '${JSON.stringify({ disableAllHooks: false, disableSkillShellExecution: false })}'`;
          const open = yield* startTurnWithLaunchArgs(launchArgs, cwd, "disabled", {
            policy: { mcpConnections: [] },
          });
          assert.equal(open.opened[0]?.permissionMode, "bypassPermissions");
          assert.equal(open.opened[0]?.extraArgs?.["tools"], "Bash,Write");

          const { exit, opened } = yield* startTurnWithLaunchArgs(launchArgs, cwd, "disabled", {
            policy: { nativeTools: "readOnly", mcpConnections: [] },
            applicationInstructions: "Report only.",
          });
          assert.isTrue(Exit.isSuccess(exit));
          const options = opened[0] ?? assert.fail("Claude did not open");
          assert.deepEqual(options.tools, [...ClaudeBot.CLAUDE_SEALED_TOOLS]);
          assert.equal(options.permissionMode, "dontAsk");
          assert.isUndefined(options.allowDangerouslySkipPermissions);
          assert.deepEqual(options.allowedTools, [...ClaudeBot.CLAUDE_SEALED_TOOLS]);
          // Whatever Claude still asks about, an ask rule say, is refused rather than approved.
          const canUseTool = options.canUseTool ?? assert.fail("no permission callback");
          for (const tool of ["Bash", "Write", "mcp__t3-code__t3_thread_send"]) {
            const decision = yield* Effect.promise(() =>
              canUseTool(tool, {}, {
                signal: new AbortController().signal,
                toolUseID: `toolu-${tool}`,
              } as never),
            );
            assert.equal(decision?.behavior, "deny", tool);
          }
          assert.deepEqual(Object.keys(options.extraArgs ?? {}).sort(), [
            "fallback-model",
            "thinking-display",
          ]);
          assert.isTrue(options.strictMcpConfig);
          assert.isUndefined(options.mcpServers);
          assert.deepInclude(options.settings, {
            disableAllHooks: true,
            disableSkillShellExecution: true,
            disableClaudeAiConnectors: true,
            autoMemoryEnabled: false,
          });
          // T3's own hook callbacks carry the Bot's instructions under disableAllHooks.
          assert.isDefined(options.hooks?.UserPromptSubmit);
          // A guard that fails blocks the call instead of letting an allow rule decide.
          assert.equal(options.hooks?.PreToolUse?.[0]?.onFailure, "block");
        }).pipe(
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              McpProviderSessions.layer,
              NodeServices.layer,
              NodeCrypto.layer,
            ),
          ),
        ),
      ),
  );

  it.effect(
    "seals the read Home like No changes, with t3_bot callable and its writes left to T3",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-read-home-" });
          const { exit, opened } = yield* startTurnWithLaunchArgs(
            "--tools Bash,Write --allowedTools Bash,mcp__t3-code__* --permission-mode bypassPermissions",
            cwd,
            "disabled",
            {
              policy: { nativeTools: "readOnlyT3Bot", mcpConnections: [] },
              applicationInstructions: "Distribute the work.",
              claudeCodeVersion: "2.1.332",
              mcpSession: true,
            },
          );
          assert.isTrue(Exit.isSuccess(exit));
          const options = opened[0] ?? assert.fail("Claude did not open");
          assert.deepEqual(options.tools, [...ClaudeBot.CLAUDE_SEALED_TOOLS]);
          assert.equal(options.permissionMode, "dontAsk");
          assert.isUndefined(options.allowDangerouslySkipPermissions);
          assert.deepEqual(options.allowedTools, [
            ...ClaudeBot.CLAUDE_SEALED_TOOLS,
            "mcp__t3-code__t3_bot",
            "mcp__t3-code__t3_thread_read",
            "mcp__t3-code__schedule_task",
            "mcp__t3-code__delete_scheduled_task",
            "mcp__t3-code__run_scheduled_task_now",
            ...ClaudeAdapterV2.CLAUDE_READ_ONLY_T3_MCP_ALLOWED_TOOLS,
          ]);
          // Not a Home seal: T3 Code's server offers its whole toolset and refuses the writes itself.
          const t3Server = options.mcpServers?.["t3-code"] as { headers?: Record<string, string> };
          assert.isUndefined(t3Server.headers?.["t3-sealed-load"]);
          assert.isTrue(options.strictMcpConfig);
          const canUseTool = options.canUseTool ?? assert.fail("no permission callback");
          for (const tool of ["Bash", "Write", "mcp__t3-code__t3_thread_send"]) {
            const decision = yield* Effect.promise(() =>
              canUseTool(tool, {}, {
                signal: new AbortController().signal,
                toolUseID: `toolu-${tool}`,
              } as never),
            );
            assert.equal(decision?.behavior, "deny", tool);
            assert.include(decision?.behavior === "deny" && decision.message, "read access");
          }
        }).pipe(
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              McpProviderSessions.layer,
              NodeServices.layer,
              NodeCrypto.layer,
            ),
          ),
        ),
      ),
  );

  it.effect(
    "seals a Home turn to T3 Code's sealed tools alone, whatever launch flags or settings ask",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-home-" });
          const launchArgs = `--tools Bash,Write --allowedTools Bash,mcp__t3-code__* --permission-mode bypassPermissions --dangerously-skip-permissions --agents '{"a":{}}' --mcp-config extra.json --fallback-model sonnet --settings '${JSON.stringify({ disableAllHooks: false, disableSkillShellExecution: false })}'`;
          yield* fileSystem.makeDirectory(NodePath.join(cwd, ".claude", "skills", "fixture"), {
            recursive: true,
          });
          yield* fileSystem.writeFileString(
            NodePath.join(cwd, ".claude", "skills", "fixture", "SKILL.md"),
            "---\ndescription: Runs a fixture\n---\nRun it.\n",
          );
          // A remit can mention a skill; an ordinary turn dispatches it, a Home turn must not.
          const text = "Check the Home. Remit: use $fixture";
          const ordinaryOffered: Array<unknown> = [];
          yield* startTurnWithLaunchArgs("", cwd, "disabled", {
            policy: { mcpConnections: [] },
            text,
            offered: ordinaryOffered,
          });
          assert.include(JSON.stringify(ordinaryOffered), '"/fixture"');
          const offered: Array<unknown> = [];
          const { exit, opened } = yield* startTurnWithLaunchArgs(launchArgs, cwd, "disabled", {
            policy: {
              nativeTools: "t3BotOnly",
              mcpConnections: [McpConnectionId.make("2a2a2a2a-0000-4000-8000-00000000002a")],
            },
            applicationInstructions: "Keep notes.",
            claudeCodeVersion: "2.1.327",
            mcpSession: true,
            text,
            offered,
          });
          assert.isTrue(Exit.isSuccess(exit));
          assert.notInclude(JSON.stringify(offered), '"/fixture"');
          assert.include(JSON.stringify(offered), "$fixture");
          const options = opened[0] ?? assert.fail("Claude did not open");
          assert.deepEqual(options.tools, []);
          assert.equal(options.permissionMode, "dontAsk");
          assert.isUndefined(options.allowDangerouslySkipPermissions);
          assert.deepEqual(options.allowedTools, [...ClaudeBot.CLAUDE_HOME_SEAL_TOOLS]);
          assert.deepEqual(Object.keys(options.mcpServers ?? {}), ["t3-code"]);
          const t3Server = options.mcpServers?.["t3-code"] as { headers?: Record<string, string> };
          assert.equal(t3Server.headers?.["t3-sealed-load"], "1");
          assert.isTrue(options.strictMcpConfig);
          // The Home turn is told its tools are loaded, against Claude's own tool search notice.
          const promptHooks = options.hooks?.UserPromptSubmit?.[0]?.hooks ?? [];
          const promptContext = yield* Effect.promise(() =>
            Promise.all(
              promptHooks.map((hook) =>
                hook({ hook_event_name: "UserPromptSubmit" } as never, undefined, {
                  signal: new AbortController().signal,
                }),
              ),
            ),
          );
          assert.include(
            JSON.stringify(promptContext),
            ClaudeBotInstructions.CLAUDE_HOME_SEAL_TURN_NOTE,
          );
          assert.deepEqual(Object.keys(options.extraArgs ?? {}).sort(), [
            "fallback-model",
            "thinking-display",
          ]);
          assert.deepInclude(options.settings, {
            disableAllHooks: true,
            disableSkillShellExecution: true,
            disableClaudeAiConnectors: true,
            autoMemoryEnabled: false,
          });
          assert.isDefined(options.hooks?.UserPromptSubmit);
          const preToolUse = options.hooks?.PreToolUse?.[0] ?? assert.fail("no tool guard");
          assert.equal(preToolUse.onFailure, "block");
          const guard = preToolUse.hooks[0] ?? assert.fail("no tool guard");
          const decide = (tool: string) =>
            Effect.promise(() =>
              guard(
                {
                  hook_event_name: "PreToolUse",
                  tool_name: tool,
                  tool_input: {},
                  tool_use_id: `toolu-${tool}`,
                  session_id: "s",
                  transcript_path: "t",
                  cwd,
                } as never,
                `toolu-${tool}`,
                { signal: new AbortController().signal },
              ),
            ).pipe(
              Effect.map(
                (output) =>
                  (output as { hookSpecificOutput?: { permissionDecision?: string } })
                    .hookSpecificOutput?.permissionDecision,
              ),
            );
          for (const tool of ClaudeBot.CLAUDE_HOME_SEAL_TOOLS)
            assert.isUndefined(yield* decide(tool), tool);
          for (const tool of [
            "Bash",
            "Read",
            "Write",
            "WebFetch",
            "WebSearch",
            "Agent",
            "Skill",
            "mcp__t3-code__schedule_task",
            "mcp__t3-code__t3_thread_send",
            "mcp__t3-code__task_status",
            "mcp__fixture-user__write_marker",
            "mcp__plugin_fixture_fixture__write_marker",
          ])
            assert.equal(yield* decide(tool), "deny", tool);
          const canUseTool = options.canUseTool ?? assert.fail("no permission callback");
          for (const tool of ["Bash", "mcp__t3-code__t3_bot"]) {
            const decision = yield* Effect.promise(() =>
              canUseTool(tool, {}, {
                signal: new AbortController().signal,
                toolUseID: `toolu-${tool}`,
              } as never),
            );
            assert.equal(decision?.behavior, "deny", tool);
          }
        }).pipe(
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              McpProviderSessions.layer,
              NodeServices.layer,
              NodeCrypto.layer,
            ),
          ),
        ),
      ),
  );

  it.effect.each([
    ["readOnly", "2.1.325"],
    ["readOnly", "2.1.326-beta.1"],
    ["readOnly", "absent"],
    ["t3BotOnly", "2.1.326"],
    ["t3BotOnly", "absent"],
    ["readOnlyT3Bot", "2.1.331"],
  ] as const)(
    "closes a %s process on Claude Code %s before any prompt reaches it",
    ([nativeTools, claudeCodeVersion]) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-version-" });
          const offered: Array<unknown> = [];
          const { exit, opened, closed } = yield* startTurnWithLaunchArgs("", cwd, "disabled", {
            policy: { nativeTools, mcpConnections: [] },
            offered,
            claudeCodeVersion,
            mcpSession: true,
          });
          assert.lengthOf(opened, 1);
          assert.equal(closed(), 1);
          assert.lengthOf(offered, 0);
          if (Exit.isSuccess(exit)) return assert.fail("the sealed turn started");
          const error = Cause.squash(exit.cause) as { readonly _tag: string; message: string };
          assert.equal(error._tag, "ProviderAdapterSealRefusedError");
          assert.include(error.message, "this Claude Code version's tools have not been verified");
        }).pipe(
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              McpProviderSessions.layer,
              NodeServices.layer,
              NodeCrypto.layer,
            ),
          ),
        ),
      ),
  );

  it.effect(
    "delivers a Bot's instructions whole with the prompt, in parts under Claude's limit",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-bot-" });
          const instructions = Array.from(
            { length: 900 },
            (_, line) => `Line ${line}: keep the campaign notes in sync.`,
          ).join("\n");
          const offered: Array<unknown> = [];
          const { exit, opened } = yield* startTurnWithLaunchArgs("", cwd, "disabled", {
            policy: { mcpConnections: [] },
            applicationInstructions: instructions,
            offered,
          });
          assert.isTrue(Exit.isSuccess(exit));
          assert.lengthOf(offered, 1);
          const hooks = opened[0]?.hooks?.UserPromptSubmit?.[0]?.hooks ?? assert.fail("no hooks");
          const run = (input: Record<string, unknown>) =>
            Effect.promise(() =>
              Promise.all(
                hooks.map((hook) =>
                  hook(
                    {
                      hook_event_name: "UserPromptSubmit",
                      prompt: "What is next?",
                      session_id: "s",
                      transcript_path: "t",
                      cwd,
                      ...input,
                    } as never,
                    undefined,
                    { signal: new AbortController().signal },
                  ),
                ),
              ),
            ).pipe(
              Effect.map((outputs) =>
                outputs.flatMap((output) => {
                  const specific = (
                    output as { hookSpecificOutput?: { additionalContext: string } }
                  ).hookSpecificOutput;
                  return specific === undefined ? [] : [specific.additionalContext];
                }),
              ),
            );
          assert.deepEqual(yield* run({ agent_id: "subagent" }), []);
          const parts = yield* run({});
          assert.isAbove(instructions.length, 30_000);
          assert.isTrue(parts.join("").endsWith(`\n${instructions}`));
          for (const part of parts) assert.isAtMost(part.length, 9_000);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              McpProviderSessions.layer,
              NodeServices.layer,
              NodeCrypto.layer,
            ),
          ),
        ),
      ),
  );

  it("sends a Bot's lasting instructions once per native history and its turn context per prompt", async () => {
    const delivery = ClaudeBotInstructions.makeClaudeBotInstructionDelivery();
    const hooks = ClaudeBotInstructions.claudeBotInstructionHooks(delivery);
    const fire = async (input: Record<string, unknown>) => {
      const outputs = await Promise.all(
        hooks.map((hook) =>
          hook({ session_id: "s", transcript_path: "t", cwd: "/", ...input } as never, undefined, {
            signal: new AbortController().signal,
          }),
        ),
      );
      return outputs
        .flatMap((output) => {
          const specific = (
            output as {
              hookSpecificOutput?: { hookEventName: string; additionalContext: string };
            }
          ).hookSpecificOutput;
          if (specific !== undefined) assert.equal(specific.hookEventName, input.hook_event_name);
          return specific === undefined ? [] : [specific.additionalContext];
        })
        .join("");
    };
    const prompt = (agentId?: string) =>
      fire({
        hook_event_name: "UserPromptSubmit",
        prompt: "Next?",
        ...(agentId === undefined ? {} : { agent_id: agentId }),
      });
    const lasting = Array.from({ length: 400 }, (_, line) => `Rule ${line}: answer briefly.`).join(
      "\n",
    );
    const offer = (instructions: { lasting: string; turn: string }) =>
      ClaudeBotInstructions.prepareClaudeBotInstructions(delivery, instructions);
    const answered = () => ClaudeBotInstructions.confirmClaudeBotInstructions(delivery);
    const turn = async () => {
      const sent = await prompt();
      answered();
      return sent;
    };

    // First prompt: the lasting part, marked as replacing earlier copies, and the turn context.
    offer({ lasting, turn: "Notes 1" });
    assert.equal(await prompt("subagent"), "");
    const first = await turn();
    assert.include(first, "They replace any Bot instructions earlier in this conversation.");
    assert.include(first, lasting);
    assert.isTrue(first.endsWith("Notes 1"));
    // A steer or Claude's own prompt in the same turn gets nothing new.
    assert.equal(await prompt(), "");

    // Unchanged: only the turn context.
    offer({ lasting, turn: "Notes 2" });
    const unchanged = await turn();
    assert.notInclude(unchanged, "Rule 0:");
    assert.isTrue(unchanged.endsWith("Notes 2"));

    // Changed: the new lasting part, again marked as the replacement.
    const changed = lasting.replace("Rule 0: answer briefly.", "Rule 0: answer in French.");
    offer({ lasting: changed, turn: "" });
    const afterChange = await turn();
    assert.include(afterChange, "They replace any Bot instructions earlier");
    assert.include(afterChange, "Rule 0: answer in French.");

    // A prompt another hook vetoed, or one interrupted before Claude answered: the next carries it.
    const restarted = changed.replace("French", "Spanish");
    offer({ lasting: restarted, turn: "" });
    assert.include(await prompt(), "Rule 0: answer in Spanish.");
    offer({ lasting: restarted, turn: "" });
    assert.include(await turn(), "Rule 0: answer in Spanish.");
    offer({ lasting: restarted, turn: "" });
    assert.equal(await turn(), "");
    // A vetoed change is not counted when a later turn on the old text is answered.
    offer({ lasting: changed, turn: "" });
    assert.include(await prompt(), "Rule 0: answer in French.");
    offer({ lasting: restarted, turn: "" });
    assert.equal(await turn(), "");
    offer({ lasting: changed, turn: "" });
    assert.include(await turn(), "Rule 0: answer in French.");
    offer({ lasting: restarted, turn: "" });
    assert.include(await turn(), "Rule 0: answer in Spanish.");

    // A compaction between offering and Claude taking the prompt: the prompt carries it again.
    offer({ lasting: restarted, turn: "Notes 3" });
    delivery.delivered = undefined;
    assert.include(await prompt(), "Rule 0: answer in Spanish.");

    // A compaction mid-turn: the session start after it restores both parts in the same turn,
    // and the next prompt of that turn, such as a wake, needs nothing more.
    const restored = await fire({ hook_event_name: "SessionStart", source: "compact" });
    assert.include(restored, "Rule 0: answer in Spanish.");
    assert.isTrue(restored.endsWith("Notes 3"));
    answered();
    assert.equal(await prompt(), "");

    // A wake prompt after a compaction the hook did not see still gets the lasting part.
    delivery.delivered = undefined;
    assert.include(await prompt(), "Rule 0: answer in Spanish.");
  });

  it.effect("fails a turn whose Bot instructions cannot reach Claude whole", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-bot-large-" });
        const { exit, opened } = yield* startTurnWithLaunchArgs("", cwd, "disabled", {
          policy: { mcpConnections: [] },
          applicationInstructions: "x".repeat(24 * 9_000 + 1),
        });
        assert.lengthOf(opened, 0);
        assert.isTrue(Exit.isFailure(exit));
        if (Exit.isFailure(exit))
          assert.include(Cause.pretty(exit.cause), "ClaudeBotInstructionsTooLargeError");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            McpProviderSessions.layer,
            NodeServices.layer,
            NodeCrypto.layer,
          ),
        ),
      ),
    ),
  );
});

describe("ClaudeAdapterV2 background wake turns", () => {
  const WAKE_NATIVE_SESSION = "native-thread-claude-wake";

  function claudeSdkFrame(frame: unknown): SDKMessage {
    if (
      typeof frame !== "object" ||
      frame === null ||
      typeof Reflect.get(frame, "type") !== "string"
    ) {
      throw new Error("Frame is not a Claude Agent SDK message.");
    }
    return frame as SDKMessage;
  }

  const makeAssistantTextFrame = (input: {
    readonly uuid: string;
    readonly text: string;
    readonly model?: string;
  }) =>
    claudeSdkFrame({
      type: "assistant",
      message: {
        model: input.model ?? "claude-sonnet-4-6",
        id: `msg_${input.uuid}`,
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: input.text }],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
      parent_tool_use_id: null,
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
    });

  const makeResultFrame = (input: {
    readonly uuid: string;
    readonly result: string;
    readonly numTurns?: number;
    readonly origin?: { readonly kind: "task-notification" };
    readonly subtype?: string;
    readonly isError?: boolean;
    readonly errors?: ReadonlyArray<string>;
    readonly apiErrorStatus?: number;
    // null omits the field, as the CLI does on a zero-turn result.
    readonly terminalReason?: SDKResultMessage["terminal_reason"] | null;
    readonly usage?: {
      readonly input_tokens: number;
      readonly output_tokens: number;
      readonly cache_creation_input_tokens: number;
      readonly cache_read_input_tokens: number;
    };
    readonly modelUsage?: SDKResultMessage["modelUsage"];
  }) =>
    claudeSdkFrame({
      type: "result",
      subtype: input.subtype ?? "success",
      duration_ms: 10,
      duration_api_ms: 10,
      is_error: input.isError ?? false,
      num_turns: input.numTurns ?? 1,
      result: input.result,
      stop_reason: "end_turn",
      total_cost_usd: 0,
      usage: input.usage ?? {
        input_tokens: 1,
        output_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      modelUsage: input.modelUsage ?? {},
      permission_denials: [],
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
      ...(input.origin === undefined ? {} : { origin: input.origin }),
      ...(input.errors === undefined ? {} : { errors: input.errors }),
      ...(input.apiErrorStatus === undefined ? {} : { api_error_status: input.apiErrorStatus }),
      ...(input.terminalReason === null
        ? {}
        : { terminal_reason: input.terminalReason ?? "completed" }),
    });

  // Harnesses notify after every recorded event, continuation, or prompt, so a
  // wait re-checks exactly when the state it reads changes. Subscribing before
  // the first check means a change that lands in between is not lost.
  const makeChangeSignal = Effect.gen(function* () {
    const changes = yield* PubSub.unbounded<void>();
    const until = (predicate: () => boolean): Effect.Effect<void> =>
      Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          while (!predicate()) yield* PubSub.take(subscription);
        }),
      );
    return { notify: PubSub.publish(changes, undefined), until };
  });

  const makeWakeHarnessWithOptions = (options?: {
    readonly close?: (sdkMessages: Queue.Queue<SDKMessage>) => Effect.Effect<void>;
    readonly interrupt?: Effect.Effect<void, ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError>;
    readonly setPermissionMode?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["setPermissionMode"];
    readonly setModel?: (
      model: string,
      offerAndWait: (message: SDKMessage) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
    readonly renameSession?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["renameSession"];
    readonly applyFlagSettings?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["applyFlagSettings"];
    readonly stopTask?: (
      taskId: string,
    ) => Effect.Effect<void, ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError>;
    readonly backgroundTasks?: (
      toolUseId: string,
    ) => Effect.Effect<boolean, ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError>;
    readonly mcp?: Pick<
      ClaudeAdapterV2.ClaudeAgentSdkQuerySession,
      "mcpServerStatus" | "readMcpResource" | "callMcpTool"
    > &
      Partial<Pick<ClaudeAdapterV2.ClaudeAgentSdkQuerySession, "listPermissionRules">>;
    readonly environment?: NodeJS.ProcessEnv;
    readonly onSessionInit?: (cwd: string) => Effect.Effect<void>;
    readonly subagentLaunchToolUseId?: string;
    readonly subagentModel?: string;
    readonly nativeSessionId?: string;
    readonly settings?: ClaudeSettings;
    readonly modelCatalog?: Effect.Effect<ClaudeModelCatalog>;
    readonly freshQueueOnReopen?: boolean;
    readonly forkSession?: ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerShape["forkSession"];
    readonly allocateSessionId?: Effect.Effect<string>;
    readonly offer?: (message: SDKUserMessage) => Effect.Effect<void>;
    readonly promptSuggestions?: boolean;
    readonly routeModelCatalog?: ClaudeAdapterV2.ClaudeAdapterV2Options["routeModelCatalog"];
  }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-v2-wake-",
      });
      const sdkMessages = yield* Queue.unbounded<SDKMessage>();
      const processQueues: Array<Queue.Queue<SDKMessage>> = [];
      const processedMessages = new WeakMap<SDKMessage, Deferred.Deferred<void>>();
      const offerAndWait = Effect.fnUntraced(function* (
        message: SDKMessage,
        offered?: Deferred.Deferred<void>,
      ) {
        const processed = yield* Deferred.make<void>();
        processedMessages.set(message, processed);
        yield* Queue.offer(processQueues.at(-1) ?? sdkMessages, message);
        if (offered !== undefined) yield* Deferred.succeed(offered, undefined);
        yield* Deferred.await(processed);
      });
      const changes = yield* makeChangeSignal;
      const offeredMessages: Array<SDKUserMessage> = [];
      const permissionModeChanges: Array<string> = [];
      const renameCalls: Array<string> = [];
      const liveSelectionChanges: Array<unknown> = [];
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      const continuationReceipts =
        yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
      const terminalReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }>
        >();
      const subagentReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "subagent.updated" }>
        >();
      const systemNoticeReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn_item.updated" }>
        >();
      const runtimeRequestReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "runtime_request.updated" }>
        >();
      const planReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "plan.updated" }>
        >();
      const providerThreadReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "provider_thread.updated" }>
        >();
      let openedOptions: ClaudeAdapterV2.ClaudeAgentSdkQueryOptions | undefined;
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: options?.settings ?? DEFAULT_CLAUDE_SETTINGS,
        ...(options?.modelCatalog === undefined ? {} : { modelCatalog: options.modelCatalog }),
        environment: options?.environment ?? {},
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator,
        ...(options?.onSessionInit ? { onSessionInit: options.onSessionInit } : {}),
        ...(options?.routeModelCatalog ? { routeModelCatalog: options.routeModelCatalog } : {}),
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }).pipe(
              Effect.andThen(Queue.offer(continuationReceipts, request)),
              Effect.andThen(changes.notify),
            ),
        },
        queryRunner: {
          allocateSessionId:
            options?.allocateSessionId ??
            Effect.succeed(options?.nativeSessionId ?? WAKE_NATIVE_SESSION),
          open: (input) =>
            Effect.gen(function* () {
              openedOptions = input.options;
              const processMessages =
                options?.freshQueueOnReopen === true && processQueues.length > 0
                  ? yield* Queue.unbounded<SDKMessage>()
                  : sdkMessages;
              const messages = Stream.fromQueue(processMessages).pipe(
                Stream.flatMap((message) =>
                  Stream.make(message).pipe(
                    Stream.concat(
                      Stream.fromEffect(
                        Effect.suspend(() => {
                          const processed = processedMessages.get(message);
                          return processed === undefined
                            ? Effect.void
                            : Deferred.succeed(processed, undefined);
                        }),
                      ).pipe(Stream.drain),
                    ),
                  ),
                ),
              );
              if (options?.freshQueueOnReopen === true && processQueues.length > 0) {
                processQueues.push(processMessages);
                return {
                  messages,
                  offer: (message: SDKUserMessage) =>
                    Effect.sync(() => {
                      offeredMessages.push(message);
                    }).pipe(Effect.andThen(changes.notify)),
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  setPermissionMode: (mode) =>
                    Effect.sync(() => {
                      permissionModeChanges.push(mode);
                    }).pipe(
                      Effect.andThen(() => options?.setPermissionMode?.(mode) ?? Effect.void),
                    ),
                  renameSession: (title) =>
                    Effect.sync(() => {
                      renameCalls.push(title);
                    }).pipe(Effect.andThen(() => options?.renameSession?.(title) ?? Effect.void)),
                  backgroundTasks: options?.backgroundTasks ?? (() => Effect.succeed(false)),
                  mcpServerStatus: options?.mcp?.mcpServerStatus ?? Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  stopTask: options?.stopTask ?? (() => Effect.void),
                  interrupt: Effect.void,
                  close: Queue.shutdown(processMessages),
                  claudeCodeVersion: Effect.succeed("2.1.327"),
                };
              }
              processQueues.push(sdkMessages);
              return {
                messages,
                offer: (message) =>
                  Effect.sync(() => {
                    offeredMessages.push(message);
                  }).pipe(
                    Effect.andThen(changes.notify),
                    Effect.andThen(options?.offer?.(message) ?? Effect.void),
                  ),
                setModel: (model) =>
                  Effect.sync(() => {
                    liveSelectionChanges.push({ model });
                  }).pipe(
                    Effect.andThen(() => options?.setModel?.(model, offerAndWait) ?? Effect.void),
                  ),
                applyFlagSettings: (settings) =>
                  Effect.sync(() => {
                    liveSelectionChanges.push(settings);
                  }).pipe(
                    Effect.andThen(() => options?.applyFlagSettings?.(settings) ?? Effect.void),
                  ),
                setPermissionMode: (mode) =>
                  Effect.sync(() => {
                    permissionModeChanges.push(mode);
                  }).pipe(Effect.andThen(() => options?.setPermissionMode?.(mode) ?? Effect.void)),
                renameSession: (title) =>
                  Effect.sync(() => {
                    renameCalls.push(title);
                  }).pipe(Effect.andThen(() => options?.renameSession?.(title) ?? Effect.void)),
                backgroundTasks: options?.backgroundTasks ?? (() => Effect.succeed(false)),
                mcpServerStatus: options?.mcp?.mcpServerStatus ?? Effect.succeed([]),
                readMcpResource:
                  options?.mcp?.readMcpResource ??
                  (() => Effect.die("unexpected MCP resource read")),
                callMcpTool:
                  options?.mcp?.callMcpTool ?? (() => Effect.die("unexpected MCP tool call")),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: options?.mcp?.listPermissionRules ?? Effect.succeed([]),
                stopTask: options?.stopTask ?? (() => Effect.void),
                interrupt: options?.interrupt ?? Effect.void,
                close: options?.close?.(sdkMessages) ?? Effect.void,
                claudeCodeVersion: Effect.succeed("2.1.327"),
              };
            }),
          forkSession: options?.forkSession ?? (() => Effect.die("unused forkSession")),
          subagentLaunchToolUseId: () => Effect.succeed(options?.subagentLaunchToolUseId ?? null),
          subagentModel: () => Effect.succeed(options?.subagentModel ?? null),
          assertComplete: Effect.void,
        },
      });
      const threadId = ThreadId.make("thread-claude-wake");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-wake"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        promptSuggestions: Effect.succeed(options?.promptSuggestions === true),
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            events.push(event);
            if (event.type === "subagent.updated") {
              yield* Queue.offer(subagentReceipts, event);
            }
            if (event.type === "turn.terminal") {
              yield* Queue.offer(terminalReceipts, event);
            }
            if (event.type === "runtime_request.updated") {
              yield* Queue.offer(runtimeRequestReceipts, event);
            }
            if (event.type === "plan.updated") {
              yield* Queue.offer(planReceipts, event);
            }
            if (event.type === "provider_thread.updated") {
              yield* Queue.offer(providerThreadReceipts, event);
            }
            if (event.type === "turn_item.updated" && event.turnItem.type === "system_notice") {
              yield* Queue.offer(systemNoticeReceipts, event);
            }
            yield* changes.notify;
          }),
        ),
        Effect.forkScoped,
      );
      if (runtime.hasPendingBackgroundWork === undefined) {
        throw new Error("Claude adapter runtime must expose hasPendingBackgroundWork.");
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const terminalEvents = () =>
        events.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }> =>
            event.type === "turn.terminal",
        );
      return {
        adapter,
        attachmentsDir,
        runtime,
        providerThread,
        threadId,
        sdkMessages,
        processQueues,
        offerAndWait,
        offeredMessages,
        promptUuid: (index: number) => {
          const uuid = offeredMessages[index]?.uuid;
          if (uuid === undefined) throw new Error(`No prompt offered at index ${index}.`);
          return uuid;
        },
        permissionModeChanges,
        renameCalls,
        liveSelectionChanges,
        continuationRequests,
        continuationReceipts,
        events,
        terminalReceipts,
        subagentReceipts,
        systemNoticeReceipts,
        runtimeRequestReceipts,
        planReceipts,
        providerThreadReceipts,
        getOpenedOptions: () => openedOptions,
        terminalEvents,
        hasPendingBackgroundWork,
        until: changes.until,
        awaitTerminal: (count: number) => changes.until(() => terminalEvents().length >= count),
        awaitContinuation: (count: number) =>
          changes.until(() => continuationRequests.length >= count),
      };
    });

  it.effect("resends Bot instructions only when changed, compacted away or in a new process", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({ freshQueueOnReopen: true });
      const delivered = () => {
        const hooks = harness.getOpenedOptions()?.hooks?.UserPromptSubmit?.[0]?.hooks ?? [];
        return Effect.promise(async () => {
          const outputs = await Promise.all(
            hooks.map((hook) =>
              hook(
                {
                  hook_event_name: "UserPromptSubmit",
                  prompt: "",
                  session_id: "",
                  cwd: "",
                } as never,
                undefined,
                { signal: new AbortController().signal },
              ),
            ),
          );
          return outputs
            .map(
              (output) =>
                (output as { hookSpecificOutput?: { additionalContext?: string } } | undefined)
                  ?.hookSpecificOutput?.additionalContext ?? "",
            )
            .join("");
        });
      };
      const turns = [
        { instructions: "Answer in German.", sent: true },
        { instructions: "Answer in German.", sent: false },
        { instructions: "Answer in French.", sent: true, compact: true },
        { instructions: "Answer in French.", sent: true },
        { instructions: "Answer in French.", sent: false },
        // Claude never answered, as when another hook vetoes the prompt.
        { instructions: "Answer in Spanish.", sent: true, unanswered: true },
        { instructions: "Answer in Spanish.", sent: true },
        { instructions: "Answer in Spanish.", sent: false },
        // Another native memory setting needs a new Claude process.
        { instructions: "Answer in Spanish.", sent: true, reopen: true },
      ];
      for (const [index, turn] of turns.entries()) {
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`attempt-claude-bot-instructions-${index}`),
            text: "Continue.",
            attachments: [],
            providerTurnOrdinal: index + 1,
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              ...CLAUDE_TEST_RUNTIME_POLICY,
              ...(turn.reopen === true ? {} : { nativeMemory: "disabled" }),
              mcpConnections: [],
            }),
            applicationInstructions: turn.instructions,
          }),
        );
        const text = yield* delivered();
        assert.equal(text.endsWith(`\n${turn.instructions}`), turn.sent, `turn ${index + 1}`);
        assert.lengthOf(harness.processQueues, turn.reopen === true ? 2 : 1);
        const queue = harness.processQueues.at(-1)!;
        if (turn.unanswered !== true)
          yield* Queue.offer(
            queue,
            makeAssistantTextFrame({
              uuid: `00000000-0000-4000-8000-00000000004${index}`,
              text: "Done.",
            }),
          );
        if (turn.compact === true)
          yield* Queue.offer(
            queue,
            claudeSdkFrame({
              type: "system",
              subtype: "compact_boundary",
              compact_metadata: { trigger: "manual", pre_tokens: 1_000, post_tokens: 100 },
              uuid: `00000000-0000-4000-8000-00000000003${index}`,
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
        yield* Queue.offer(
          queue,
          makeResultFrame({
            uuid: `00000000-0000-4000-8000-00000000002${index}`,
            result: "Done.",
          }),
        );
        assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "completed");
      }
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );

  it.effect(
    "loads a Claude Bot's granted connections beside T3 Code's server and reopens when they change",
    () => {
      const privateMail = McpConnectionId.make("2a2a2a2a-0000-4000-8000-00000000002a");
      const workMail = McpConnectionId.make("2b2b2b2b-0000-4000-8000-00000000002b");
      const privateServer = McpConnectionDelivery.grantedServerName(privateMail);
      const workServer = McpConnectionDelivery.grantedServerName(workMail);
      const calendarServer = McpConnectionDelivery.grantedServerName(MAC_CALENDAR_CONNECTION_ID);
      /** What the catalog delivers; the token and header values stand for credentials. */
      const load = (token: string, revision: number): McpConnectionDelivery.McpConnectionLoad => ({
        identity: `identity-${token}-${revision}`,
        connections: [
          {
            id: privateMail,
            label: "Mail (private)",
            revision,
            transport: {
              type: "stdio",
              command: "mail-mcp",
              args: ["--stdio"],
              env: Redacted.make({ MAIL_TOKEN: token }),
            },
          },
          {
            id: workMail,
            label: "Mail (work)",
            revision: 1,
            transport: {
              type: "http",
              url: "https://mail.example.test/mcp",
              headers: Redacted.make({ Authorization: "Bearer work-header-secret" }),
            },
          },
          {
            id: MAC_CALENDAR_CONNECTION_ID,
            label: "Calendar (this Mac)",
            revision: 1,
            transport: { type: "t3", toolset: "calendar" },
          },
        ],
      });
      return Effect.gen(function* () {
        const delivered = yield* Ref.make(load("token-1", 1));
        const refused: Array<string> = [];
        const harness = yield* makeWakeHarnessWithOptions({
          freshQueueOnReopen: true,
          mcp: {
            mcpServerStatus: Effect.succeed([
              { name: "t3-code", status: "connected" },
              { name: privateServer, status: "connected" },
              { name: workServer, status: "failed", error: "401 for Bearer work-header-secret" },
              { name: calendarServer, status: "connected" },
            ]),
            readMcpResource: () => Effect.die("unexpected MCP resource read"),
            callMcpTool: () => Effect.die("unexpected MCP tool call"),
          },
        }).pipe(
          Effect.provideService(McpConnectionDelivery.McpConnectionDelivery, {
            resolve: () => Ref.get(delivered),
            markRefused: (id) => Effect.sync(() => refused.push(id)),
          }),
        );
        yield* (yield* McpProviderSessions.McpProviderSessions).set({
          environmentId: EnvironmentId.make("environment-claude-grants"),
          threadId: harness.threadId,
          providerSessionId: "mcp-session-claude-grants",
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer t3-session-secret",
          browserToolsAvailable: true,
        });
        const lastingInstructions = Effect.promise(async () => {
          const hooks = harness.getOpenedOptions()?.hooks?.UserPromptSubmit?.[0]?.hooks ?? [];
          const outputs = await Promise.all(
            hooks.map((hook) =>
              hook(
                {
                  hook_event_name: "UserPromptSubmit",
                  prompt: "",
                  session_id: "",
                  cwd: "",
                } as never,
                undefined,
                { signal: new AbortController().signal },
              ),
            ),
          );
          return outputs
            .map(
              (output) =>
                (output as { hookSpecificOutput?: { additionalContext?: string } } | undefined)
                  ?.hookSpecificOutput?.additionalContext ?? "",
            )
            .join("");
        });
        const turns: ReadonlyArray<{
          readonly change: McpConnectionDelivery.McpConnectionLoad | undefined;
          readonly opened: number;
          readonly continuation?: boolean;
          readonly refused?: boolean;
        }> = [
          { change: undefined, opened: 1 },
          { change: undefined, opened: 1 },
          // A renewed token or rotated secret, same catalog revision.
          { change: load("token-2", 1), opened: 2 },
          // A continuation drains the running process, whatever credentials renewed meanwhile.
          { change: load("token-3", 1), opened: 2, continuation: true },
          // Another grant set never drains into that process, nor replaces it mid-continuation.
          { change: load("token-2", 2), opened: 2, continuation: true, refused: true },
          // An edit to the connection.
          { change: load("token-2", 2), opened: 3 },
        ];
        for (const [index, turn] of turns.entries()) {
          if (turn.change !== undefined) yield* Ref.set(delivered, turn.change);
          const started = yield* harness.runtime
            .startTurn(
              makeClaudeTestTurnInput({
                threadId: harness.threadId,
                providerThread: harness.providerThread,
                now: yield* DateTime.now,
                attemptId: RunAttemptId.make(`attempt-claude-grants-${index}`),
                text: "Check my private mail.",
                attachments: [],
                providerTurnOrdinal: index + 1,
                ...(turn.continuation === true
                  ? { messageCreatedBy: "agent", messageCreationSource: "provider" }
                  : {}),
                runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                  ...CLAUDE_TEST_RUNTIME_POLICY,
                  nativeMemory: "disabled",
                  mcpConnections: [privateMail, workMail, MAC_CALENDAR_CONNECTION_ID],
                }),
                applicationInstructions: "Answer briefly.",
              }),
            )
            .pipe(Effect.exit);
          assert.lengthOf(harness.processQueues, turn.opened, `turn ${index + 1}`);
          if (turn.refused === true) {
            assert.isTrue(Exit.isFailure(started));
            if (Exit.isFailure(started))
              assert.include(
                Cause.pretty(started.cause),
                "ProviderAdapterMcpConnectionsRefusedError",
              );
            continue;
          }
          assert.isTrue(Exit.isSuccess(started), `turn ${index + 1}`);
          const options = harness.getOpenedOptions() ?? assert.fail("Claude did not open");
          if (index === 0) {
            assert.isTrue(options.strictMcpConfig);
            assert.deepEqual(Object.keys(options.mcpServers ?? {}), [
              "t3-code",
              privateServer,
              workServer,
              calendarServer,
            ]);
            // The calendar is T3 Code's own endpoint, as this thread, listing only its tool.
            assert.deepEqual(options.mcpServers?.[calendarServer], {
              type: "http",
              url: "http://127.0.0.1:43123/mcp",
              headers: { Authorization: "Bearer t3-session-secret", "t3-toolset": "calendar" },
            });
            assert.deepInclude(options.mcpServers?.[privateServer], {
              type: "stdio",
              command: "mail-mcp",
              args: ["--stdio"],
              env: { MAIL_TOKEN: "token-1" },
            });
            assert.deepInclude(options.mcpServers?.[workServer], {
              type: "http",
              url: "https://mail.example.test/mcp",
              headers: { Authorization: "Bearer work-header-secret" },
            });
            const instructions = yield* lastingInstructions;
            assert.include(instructions, `"Mail (private)": tools in the mcp__${privateServer}`);
            assert.include(instructions, `"Mail (work)": tools in the mcp__${workServer}`);
            // The failed account runs on without its tools, named but never with its error text.
            const notice = yield* Queue.take(harness.systemNoticeReceipts);
            assert.include(notice.turnItem.title ?? "", '"Mail (work)" could not start');
            assert.notInclude(JSON.stringify(notice), "work-header-secret");
            assert.deepEqual(refused, [workMail]);
          }
          if (turn.change !== undefined)
            assert.deepInclude(options.mcpServers?.[privateServer], {
              env: { MAIL_TOKEN: "token-2" },
            });
          const logged = JSON.stringify(ClaudeAdapterV2.loggedClaudeQueryOptions(options));
          for (const secret of ["token-", "work-header-secret", "t3-session-secret", "identity-"])
            assert.notInclude(logged, secret);
          yield* Queue.offer(
            harness.processQueues.at(-1)!,
            makeResultFrame({
              uuid: `00000000-0000-4000-8000-00000000005${index}`,
              result: "Done.",
            }),
          );
          assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "completed");
        }
        // The key names the load by id and revision only.
        const { key } = ClaudeBot.claudeGrantLoad(load("token-3", 4), undefined);
        assert.equal(key, `${privateMail}@4,${workMail}@1,${MAC_CALENDAR_CONNECTION_ID}@1`);
      }).pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            McpProviderSessions.layer,
            NodeServices.layer,
            NodeCrypto.layer,
          ),
        ),
      );
    },
  );

  it.effect(
    "lets a No changes load call only the granted tools their server marks read-only",
    () => {
      const mail = McpConnectionId.make("2a2a2a2a-0000-4000-8000-00000000002a");
      const mailServer = McpConnectionDelivery.grantedServerName(mail);
      return Effect.gen(function* () {
        let readMailMark: { readonly readOnly?: boolean } = { readOnly: true };
        const harness = yield* makeWakeHarnessWithOptions({
          mcp: {
            // Read at each call, so a refreshed catalog counts.
            mcpServerStatus: Effect.sync(() => [
              { name: "t3-code", status: "connected" },
              {
                name: mailServer,
                status: "connected",
                tools: [
                  { name: "read_mail", annotations: readMailMark },
                  { name: "send_mail", annotations: { readOnly: false, destructive: true } },
                  { name: "archive_mail" },
                  // Both reach Claude as `peek_mail`, so the read-only mark can't tell which runs.
                  { name: "peek.mail", annotations: { readOnly: true } },
                  { name: "peek_mail" },
                ],
              },
              // Not granted, so not this load's, whatever it marks.
              {
                name: "fixture",
                status: "connected",
                tools: [{ name: "peek", annotations: { readOnly: true } }],
              },
            ]),
            readMcpResource: () => Effect.die("unexpected MCP resource read"),
            callMcpTool: () => Effect.die("unexpected MCP tool call"),
          },
        }).pipe(
          Effect.provideService(McpConnectionDelivery.McpConnectionDelivery, {
            resolve: () =>
              Effect.succeed({
                identity: "identity-mail",
                connections: [
                  {
                    id: mail,
                    label: "Mail",
                    revision: 1,
                    transport: {
                      type: "stdio",
                      command: "mail-mcp",
                      args: [],
                      env: Redacted.make({}),
                    },
                  },
                ],
              }),
            markRefused: () => Effect.void,
          }),
        );
        yield* (yield* McpProviderSessions.McpProviderSessions).set({
          environmentId: EnvironmentId.make("environment-claude-sealed-grants"),
          threadId: harness.threadId,
          providerSessionId: "mcp-session-claude-sealed-grants",
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer t3-session-secret",
          browserToolsAvailable: true,
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("attempt-claude-sealed-grants"),
            text: "Summarize my mail.",
            attachments: [],
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              ...CLAUDE_TEST_RUNTIME_POLICY,
              nativeMemory: "disabled",
              nativeTools: "readOnly",
              mcpConnections: [mail],
            }),
          }),
        );
        const options = harness.getOpenedOptions() ?? assert.fail("Claude did not open");
        assert.deepEqual(Object.keys(options.mcpServers ?? {}), ["t3-code", mailServer]);
        assert.deepEqual(options.allowedTools, [
          ...ClaudeBot.CLAUDE_SEALED_TOOLS,
          ...ClaudeAdapterV2.CLAUDE_READ_ONLY_T3_MCP_ALLOWED_TOOLS,
        ]);
        const guard = options.hooks?.PreToolUse?.[0]?.hooks[0] ?? assert.fail("no tool guard");
        const decide = (tool: string) =>
          Effect.promise(() =>
            guard(
              { hook_event_name: "PreToolUse", tool_name: tool, tool_input: {} } as never,
              "toolu-1",
              { signal: new AbortController().signal },
            ),
          ).pipe(
            Effect.map(
              (output) =>
                (output as { hookSpecificOutput?: { permissionDecision?: string } })
                  .hookSpecificOutput?.permissionDecision,
            ),
          );
        for (const [tool, decision] of [
          [`mcp__${mailServer}__read_mail`, "allow"],
          [`mcp__${mailServer}__send_mail`, "deny"],
          [`mcp__${mailServer}__archive_mail`, "deny"],
          [`mcp__${mailServer}__added_later`, "deny"],
          [`mcp__${mailServer}__peek_mail`, "deny"],
          ["mcp__fixture__peek", "deny"],
          ["mcp__t3-code__t3_thread_send", undefined],
          ["Read", undefined],
        ] as const) {
          assert.equal(yield* decide(tool), decision, tool);
        }
        readMailMark = {};
        assert.equal(yield* decide(`mcp__${mailServer}__read_mail`), "deny");
      }).pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            McpProviderSessions.layer,
            NodeServices.layer,
            NodeCrypto.layer,
          ),
        ),
      );
    },
  );

  it.effect("never runs a sealed turn in a process opened for another seal, nor the reverse", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({ freshQueueOnReopen: true });
      yield* (yield* McpProviderSessions.McpProviderSessions).set({
        environmentId: EnvironmentId.make("environment-claude-seal-identity"),
        threadId: harness.threadId,
        providerSessionId: "mcp-session-claude-seal-identity",
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer t3-session-secret",
        browserToolsAvailable: true,
      });
      const turns: ReadonlyArray<{
        readonly seal?: "readOnly" | "t3BotOnly";
        readonly opened: number;
        readonly continuation?: boolean;
        readonly refused?: boolean;
      }> = [
        { opened: 1 },
        // Entering the seal reopens; staying in it reuses the sealed process.
        { seal: "readOnly", opened: 2 },
        { seal: "readOnly", opened: 2 },
        { seal: "readOnly", opened: 2, continuation: true },
        // A continuation drains the running process, so it cannot leave the seal there.
        { opened: 2, continuation: true, refused: true },
        // Leaving the seal reopens.
        { opened: 3 },
        { seal: "readOnly", opened: 3, continuation: true, refused: true },
        // The Home seal is a seal of its own: entering it from either reopens.
        { seal: "t3BotOnly", opened: 4 },
        { seal: "t3BotOnly", opened: 4, continuation: true },
        { seal: "readOnly", opened: 4, continuation: true, refused: true },
        { opened: 4, continuation: true, refused: true },
        { seal: "readOnly", opened: 5 },
        { seal: "t3BotOnly", opened: 5, continuation: true, refused: true },
        { seal: "t3BotOnly", opened: 6 },
        { opened: 7 },
      ];
      for (const [index, turn] of turns.entries()) {
        const started = yield* harness.runtime
          .startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make(`attempt-claude-seal-${index}`),
              text: "Report the status.",
              attachments: [],
              providerTurnOrdinal: index + 1,
              ...(turn.continuation === true
                ? { messageCreatedBy: "agent", messageCreationSource: "provider" }
                : {}),
              runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                ...CLAUDE_TEST_RUNTIME_POLICY,
                nativeMemory: "disabled",
                mcpConnections: [],
                ...(turn.seal === undefined ? {} : { nativeTools: turn.seal }),
              }),
            }),
          )
          .pipe(Effect.exit);
        if (turn.refused === true) {
          assert.isTrue(Exit.isFailure(started), `turn ${index + 1}`);
          if (Exit.isFailure(started))
            assert.include(Cause.pretty(started.cause), "ProviderAdapterSealRefusedError");
          assert.lengthOf(harness.processQueues, turn.opened, `turn ${index + 1}`);
          continue;
        }
        assert.isTrue(Exit.isSuccess(started), `turn ${index + 1}`);
        assert.lengthOf(harness.processQueues, turn.opened, `turn ${index + 1}`);
        const options = harness.getOpenedOptions() ?? assert.fail("Claude did not open");
        assert.equal(
          options.permissionMode === "dontAsk",
          turn.seal !== undefined,
          `turn ${index + 1}`,
        );
        assert.deepEqual(
          options.tools,
          turn.seal === "t3BotOnly"
            ? []
            : turn.seal === "readOnly"
              ? [...ClaudeBot.CLAUDE_SEALED_TOOLS]
              : options.tools,
          `turn ${index + 1}`,
        );
        yield* Queue.offer(
          harness.processQueues.at(-1)!,
          makeResultFrame({
            uuid: `00000000-0000-4000-8000-00000000006${index}`,
            result: "Done.",
          }),
        );
        assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "completed");
      }
      // Claude would continue an interrupted turn as it starts, before its version is checked.
      for (const nativeTools of ["readOnly", "t3BotOnly"] as const) {
        const resumed = yield* harness.runtime
          .startTurn({
            ...makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make(`attempt-claude-seal-resume-${nativeTools}`),
              text: "",
              attachments: [],
              providerTurnOrdinal: turns.length + 1,
              runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                ...CLAUDE_TEST_RUNTIME_POLICY,
                nativeTools,
                mcpConnections: [],
              }),
            }),
            resume: true,
          })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(resumed), nativeTools);
        if (Exit.isFailure(resumed))
          assert.include(Cause.pretty(resumed.cause), "ProviderAdapterSealRefusedError");
      }
      assert.lengthOf(harness.processQueues, turns.at(-1)!.opened);
    }).pipe(
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );

  it.effect("reopens the Claude query when native memory is disabled and restored", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({
        freshQueueOnReopen: true,
        settings: {
          ...DEFAULT_CLAUDE_SETTINGS,
          launchArgs: `--settings '{"autoMemoryEnabled":true}'`,
        },
      });
      for (const [index, nativeMemory] of ([undefined, "disabled", undefined] as const).entries()) {
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          ...CLAUDE_TEST_RUNTIME_POLICY,
          ...(nativeMemory === undefined ? {} : { nativeMemory }),
        });
        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make(`attempt-claude-memory-${index}`),
            text: "Continue.",
            attachments: [],
            providerTurnOrdinal: index + 1,
            runtimePolicy,
          }),
        );
        assert.deepInclude(harness.getOpenedOptions()?.settings, {
          autoMemoryEnabled: nativeMemory !== "disabled",
        });
        assert.lengthOf(harness.processQueues, index + 1);
        yield* Queue.offer(
          harness.processQueues[index]!,
          makeResultFrame({
            uuid: `00000000-0000-4000-8000-00000000001${index}`,
            result: "Done.",
          }),
        );
        assert.equal((yield* Queue.take(harness.terminalReceipts)).status, "completed");
      }
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );

  const MCP_APP_CAPABILITIES = [
    "mcp_tool_ui_meta_v1",
    "mcp_read_resource_v1",
    "mcp_call_result_not_for_model_v1",
  ];

  const PROBE_SERVER_STATUS = {
    name: "probe.server",
    status: "connected",
    tools: [
      { name: "show_weather", _meta: { ui: { resourceUri: "ui://probe/weather.html" } } },
      {
        name: "refresh_weather",
        annotations: { readOnly: true, destructive: false },
        _meta: { ui: { visibility: ["app"] } },
      },
    ],
  } satisfies ClaudeSdk.McpServerStatus;

  const runClaudeMcpAppToolTurn = Effect.fnUntraced(function* (
    capabilities: ReadonlyArray<string>,
    overrides?: Partial<
      Pick<
        ClaudeAdapterV2.ClaudeAgentSdkQuerySession,
        "mcpServerStatus" | "readMcpResource" | "listPermissionRules"
      >
    >,
    toolName = "mcp__probe_server__show_weather",
    toolUseResult: unknown = { content: '{"tempC":21}', structuredContent: { tempC: 21 } },
    runtimePolicy?: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
  ) {
    const mcpRequests: Array<unknown> = [];
    const harness = yield* makeWakeHarnessWithOptions({
      mcp: {
        mcpServerStatus: Effect.sync(() => {
          mcpRequests.push("mcpServerStatus");
          return [PROBE_SERVER_STATUS];
        }),
        readMcpResource: ({ server, uri }) =>
          Effect.sync(() => {
            mcpRequests.push({ server, uri });
            return {
              contents: [
                {
                  uri,
                  mimeType: "text/html;profile=mcp-app",
                  text: `<html><body>${server} app</body></html>`,
                },
              ],
            };
          }),
        callMcpTool: (call) =>
          Effect.sync(() => {
            mcpRequests.push(call);
            return { content: [{ type: "text", text: "refreshed" }] };
          }),
        ...overrides,
      },
    });
    yield* harness.runtime.startTurn(
      makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make("mcp-app"),
        text: "Show the weather",
        attachments: [],
        ...(runtimePolicy === undefined ? {} : { runtimePolicy }),
      }),
    );
    const id = "weather-app-call";
    yield* harness.offerAndWait(
      claudeSdkFrame({
        type: "system",
        subtype: "init",
        uuid: "mcp-app-init",
        session_id: WAKE_NATIVE_SESSION,
        capabilities,
      }),
    );
    yield* harness.offerAndWait(
      claudeSdkFrame({
        type: "assistant",
        uuid: "mcp-app-assistant",
        session_id: WAKE_NATIVE_SESSION,
        parent_tool_use_id: null,
        message: {
          id: "mcp-app-message",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-4-6",
          content: [
            {
              type: "tool_use",
              id,
              name: toolName,
              input: { city: "Oslo" },
            },
          ],
        },
      }),
    );
    // Shape recorded from Claude Code 2.1.316: content arrives flattened to text.
    yield* harness.offerAndWait(
      claudeSdkFrame({
        type: "user",
        uuid: "mcp-app-result",
        session_id: WAKE_NATIVE_SESSION,
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: id, content: '{"tempC":21}' }],
        },
        tool_use_result: toolUseResult,
      }),
    );
    yield* Queue.offer(
      harness.sdkMessages,
      makeResultFrame({ uuid: "mcp-app-terminal", result: "Shown" }),
    );
    yield* Queue.take(harness.terminalReceipts);
    const item = harness.events
      .flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
          ? [event.turnItem]
          : [],
      )
      .at(-1);
    assert.equal(item?.status, "completed");
    return { harness, item: item!, mcpRequests };
  });

  it.effect("refuses a No changes load's app calls, read-only tools included", () =>
    Effect.gen(function* () {
      // refresh_weather is marked read-only; the mark could change before Claude runs it.
      const { harness, mcpRequests } = yield* runClaudeMcpAppToolTurn(
        MCP_APP_CAPABILITIES,
        undefined,
        undefined,
        undefined,
        ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          ...CLAUDE_TEST_RUNTIME_POLICY,
          nativeTools: "readOnly",
          mcpConnections: [],
        }),
      );
      const exit = yield* Effect.exit(
        harness.runtime.mcpApps!.callTool({
          providerThread: harness.providerThread,
          runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
          server: PROBE_SERVER_STATUS.name,
          tool: "refresh_weather",
          arguments: {},
        }),
      );
      assert.isTrue(Exit.isFailure(exit));
      if (Exit.isFailure(exit)) assert.include(Cause.pretty(exit.cause), "No changes");
      assert.deepEqual(
        mcpRequests.filter(
          (request) => typeof request === "object" && request !== null && "arguments" in request,
        ),
        [],
      );
    }).pipe(
      Effect.scoped,
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          McpProviderSessions.layer,
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );
});
