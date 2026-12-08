import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CheckpointId,
  CodexSettings,
  EnvironmentId,
  MAC_CALENDAR_CONNECTION_ID,
  McpConnectionId,
  MessageId,
  isOrchestrationV2WorkActive,
  type ModelSelection,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as CodexClient from "effect-codex-app-server/client";
import * as CodexReplay from "effect-codex-app-server/replay";
import * as CodexError from "effect-codex-app-server/errors";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Exit from "effect/Exit";
import packageJson from "../../../package.json" with { type: "json" };
import type * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderReplayHarness from "../testkit/ProviderReplayHarness.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as McpConnectionDelivery from "../../mcpConnections/McpConnectionDelivery.ts";
import * as ServerConfig from "../../config.ts";
import { codexStoreStartPermit } from "../../provider/Drivers/CodexHomeLayout.ts";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as CodexAdapterV2 from "./CodexAdapterV2.ts";
import * as CodexBotConfig from "./codexBotThreadConfig.ts";
import { withCodexReplayChildMetadata } from "./CodexAdapterV2.testkit.ts";

// Fork-only tests, kept out of CodexAdapterV2.test.ts so upstream changes there don't conflict.
// The helpers they share are copies: importing a test file would register its tests again.
describe("CodexAdapterV2 runtime policy", () => {
  it.each([
    ["0.166.0", true],
    ["0.167.0", true],
    ["0.167.1", true],
    ["0.168.0", true],
    ["1.0.0", true],
    ["0.165.9", false],
    ["0.166.0-alpha.1", false],
    ["dev", false],
    [undefined, false],
  ] as const)("gates seals and grants on Codex %s: %s", (version, supported) => {
    assert.equal(CodexBotConfig.codexSealVersionSupported(version), supported);
  });

  it.effect("sends Bot instructions as trusted application context on every turn", () =>
    Effect.gen(function* () {
      const params = yield* CodexAdapterV2.buildCodexTurnStartParams({
        nativeThreadId: "native-bot",
        codexInput: [{ type: "text", text: "Is Strahd alive?" }],
        runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: null },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        hasT3Mcp: true,
        applicationInstructions: "Campaign A: Strahd is alive.",
      });
      assert.deepEqual(params.additionalContext?.["t3_bot_01"], {
        kind: "application",
        value: "Campaign A: Strahd is alive.",
      });
      assert.isDefined(params.additionalContext?.["t3_code_runtime"]);
    }),
  );
});

const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});

const CODEX_TEST_MODEL_SELECTION = {
  instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
  model: "gpt-5.4",
} satisfies ModelSelection;

const CODEX_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

const CODEX_TEST_THREAD_TITLE = "Codex continuation test";

function makeCodexTestAppThread(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: ProjectId.make(`project-${input.threadId}`),
    title: CODEX_TEST_THREAD_TITLE,
    providerInstanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
    modelSelection: CODEX_TEST_MODEL_SELECTION,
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

function makeCodexTestTurnInput(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly attemptId: RunAttemptId;
  readonly text: string;
}): ProviderAdapter.ProviderAdapterV2TurnInput {
  return {
    appThread: makeCodexTestAppThread(input),
    threadId: input.threadId,
    runId: RunId.make(`run-${input.attemptId}`),
    runOrdinal: 1,
    providerTurnOrdinal: 1,
    attemptId: input.attemptId,
    rootNodeId: NodeId.make(`node-${input.attemptId}`),
    providerThread: input.providerThread,
    message: {
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make(`message-${input.attemptId}`),
      text: input.text,
      attachments: [],
    },
    modelSelection: CODEX_TEST_MODEL_SELECTION,
    runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
  };
}

function makeCodexReplayTurn(input: {
  readonly id: string;
  readonly status: "inProgress" | "completed" | "interrupted" | "failed";
}): Record<string, unknown> {
  const terminal =
    input.status === "completed" || input.status === "interrupted" || input.status === "failed";
  return {
    id: input.id,
    items: [],
    itemsView: "notLoaded",
    status: input.status,
    error: null,
    startedAt: 1782622440,
    completedAt: terminal ? 1782622450 : null,
    durationMs: null,
  };
}

function codexReplayPreamble(input: {
  readonly nativeThreadId: string;
  readonly nativeTurnId: string;
  readonly prompt: string;
  readonly sentPrompt?: string;
  readonly effort?: string;
  readonly interactionMode?: "plan" | "default";
  readonly turnPolicy?: Pick<
    typeof CodexClient.V2TurnStartParams.Type,
    "approvalPolicy" | "sandboxPolicy"
  >;
  readonly additionalContext?: Readonly<Record<string, { readonly kind: string; value: string }>>;
}): Array<CodexReplay.CodexAppServerReplayEntry> {
  return [
    {
      type: "expect_outbound",
      label: "initialize",
      frame: {
        id: 1,
        method: "initialize",
        params: {
          clientInfo: { name: "T3 Code", title: "T3 Code", version: packageJson.version },
          capabilities: {
            experimentalApi: true,
            optOutNotificationMethods: ["turn/diff/updated"],
            extensions: {
              "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
            },
          },
        },
      },
    },
    {
      type: "emit_inbound",
      label: "initialize",
      frame: {
        id: 1,
        result: {
          userAgent: "T3 Code/0.156.1",
          codexHome: "/tmp/codex-home",
          platformFamily: "unix",
          platformOs: "macos",
        },
      },
    },
    { type: "expect_outbound", label: "initialized", frame: { method: "initialized" } },
    {
      type: "expect_outbound",
      label: "thread/start",
      frame: {
        id: 2,
        method: "thread/start",
        params: { config: CodexAdapterV2.CODEX_THREAD_CONFIG },
      },
    },
    {
      type: "emit_inbound",
      label: "thread/start",
      frame: {
        id: 2,
        result: {
          thread: {
            id: input.nativeThreadId,
            sessionId: input.nativeThreadId,
            projectId: null,
            forkedFromId: null,
            preview: "",
            ephemeral: false,
            modelProvider: "openai",
            createdAt: 1782622440,
            updatedAt: 1782622440,
            status: { type: "idle" },
            path: `/tmp/${input.nativeThreadId}.jsonl`,
            cwd: "/workspace",
            cliVersion: "0.144.0",
            source: "vscode",
            threadSource: null,
            agentNickname: null,
            agentRole: null,
            gitInfo: null,
            name: null,
            turns: [],
          },
          model: "gpt-5.4",
          modelProvider: "openai",
          serviceTier: null,
          cwd: "/workspace",
          instructionSources: [],
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
          sandbox: { type: "workspaceWrite", writableRoots: [], networkAccess: false },
          reasoningEffort: "medium",
        },
      },
    },
    {
      type: "expect_outbound",
      label: "turn/start",
      frame: {
        id: 3,
        method: "turn/start",
        params: {
          threadId: input.nativeThreadId,
          input: [{ type: "text", text: input.sentPrompt ?? input.prompt }],
          cwd: "/workspace",
          model: "gpt-5.4",
          approvalPolicy: "never",
          approvalsReviewer: "user",
          sandboxPolicy: { type: "dangerFullAccess" },
          ...input.turnPolicy,
          summary: "auto",
          ...(input.effort === undefined ? {} : { effort: input.effort }),
          ...(input.additionalContext === undefined
            ? {}
            : { additionalContext: input.additionalContext }),
          collaborationMode: {
            mode: input.interactionMode ?? "default",
            settings: {
              model: "gpt-5.4",
              ...(input.effort === undefined ? {} : { reasoning_effort: input.effort }),
            },
          },
        },
      },
    },
    {
      type: "emit_inbound",
      label: "turn/start",
      frame: {
        id: 3,
        result: { turn: makeCodexReplayTurn({ id: input.nativeTurnId, status: "inProgress" }) },
      },
    },
    {
      type: "emit_inbound",
      label: "turn/started",
      frame: {
        method: "turn/started",
        params: {
          threadId: input.nativeThreadId,
          turn: makeCodexReplayTurn({ id: input.nativeTurnId, status: "inProgress" }),
        },
      },
    },
  ];
}

/**
 * Every turn/start follows a config/read, and a thread's first turn on a connection names it
 * unless the transcript names it itself. A thread start, resume or fork follows a config/read
 * unless it retries a failed request or the transcript reads config itself. Inserts those
 * exchanges and shifts later client ids.
 */
function withConfigReadBeforeTurnStart(
  entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>,
  threadName = CODEX_TEST_THREAD_TITLE,
): Array<CodexReplay.CodexAppServerReplayEntry> {
  const result: Array<CodexReplay.CodexAppServerReplayEntry> = [];
  let offset = 0;
  let clientIds = new Map<number, number>();
  let namedThreads = new Set<unknown>();
  let transcriptReads = 0;
  let previousOutbound: { readonly method: string; readonly id: number } | undefined;
  let failedMethod: string | undefined;
  for (const entry of entries) {
    const frame = entry.type === "runtime_exit" ? undefined : entry.frame;
    if (!Predicate.isObject(frame) || typeof frame.id !== "number") {
      result.push(entry);
      continue;
    }
    if (entry.type === "expect_outbound" && typeof frame.method === "string") {
      const params = Predicate.isObject(frame.params) ? frame.params : {};
      if (frame.method === "initialize") {
        offset = 0;
        clientIds = new Map();
        namedThreads = new Set();
      }
      if (frame.method === "thread/name/set") namedThreads.add(params.threadId);
      const exchanges: Array<readonly [string, unknown, unknown]> = [];
      const isThreadRequest =
        frame.method === "thread/start" ||
        frame.method === "thread/resume" ||
        frame.method === "thread/fork";
      if (frame.method === "config/read") transcriptReads += 1;
      else if (isThreadRequest && transcriptReads > 0) transcriptReads -= 1;
      else if (
        isThreadRequest &&
        failedMethod !== frame.method &&
        previousOutbound?.method !== "thread/unarchive"
      ) {
        exchanges.push([
          "config/read",
          { ...(params.cwd === undefined ? {} : { cwd: params.cwd }), includeLayers: false },
          { config: {}, origins: {} },
        ]);
      }
      if (frame.method === "turn/start") {
        if (!namedThreads.has(params.threadId)) {
          namedThreads.add(params.threadId);
          exchanges.push(["thread/name/set", { threadId: params.threadId, name: threadName }, {}]);
        }
        exchanges.push([
          "config/read",
          { cwd: params.cwd, includeLayers: false },
          { config: {}, origins: {} },
        ]);
      }
      for (const [method, requestParams, response] of exchanges) {
        const id = frame.id + offset;
        result.push(
          {
            type: "expect_outbound",
            label: method,
            frame: { id, method, params: requestParams },
          },
          { type: "emit_inbound", label: method, frame: { id, result: response } },
        );
        offset += 1;
      }
      previousOutbound = { method: frame.method, id: frame.id };
      failedMethod = undefined;
      clientIds.set(frame.id, frame.id + offset);
      result.push(withReplayRequestId(entry, frame.id + offset));
      continue;
    }
    if (entry.type === "emit_inbound" && frame.id === previousOutbound?.id && "error" in frame) {
      failedMethod = previousOutbound.method;
    }
    const mapped = clientIds.get(frame.id);
    result.push(
      entry.type === "emit_inbound" && frame.method === undefined && mapped !== undefined
        ? withReplayRequestId(entry, mapped)
        : entry,
    );
  }
  return result;
}

function withConfigReads(
  transcript: CodexReplay.CodexAppServerReplayTranscript,
  threadName?: string,
): CodexReplay.CodexAppServerReplayTranscript {
  return { ...transcript, entries: withConfigReadBeforeTurnStart(transcript.entries, threadName) };
}

function makeCodexReplayTranscript(input: {
  readonly scenario: string;
  readonly entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>;
}): CodexReplay.CodexAppServerReplayTranscript {
  return {
    provider: "codex",
    protocol: "codex.app-server",
    version: "0.144.0",
    scenario: input.scenario,
    entries: input.entries,
  };
}

function withReplayRequestId(
  entry: CodexReplay.CodexAppServerReplayEntry,
  id: number,
): CodexReplay.CodexAppServerReplayEntry {
  return entry.type !== "runtime_exit" && Predicate.isObject(entry.frame)
    ? { ...entry, frame: { ...entry.frame, id } }
    : entry;
}

describe("CodexAdapterV2 store start permit", () => {
  it.effect.each(["explicit", "environment"] as const)(
    "holds the permit of the store the process launches on with %s CODEX_HOME",
    (mode) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "codex-store-permit-" });
        const home = path.join(root, "home");
        const accountHome = path.join(root, "account-store");
        yield* fileSystem.makeDirectory(home);
        yield* fileSystem.makeDirectory(accountHome);
        const accountPermit = yield* codexStoreStartPermit(accountHome);
        const defaultPermit = yield* codexStoreStartPermit(path.join(home, ".codex"));
        const isHeld = (permit: typeof accountPermit) =>
          permit.takeIfAvailable(1).pipe(
            Effect.tap((free) => (free ? permit.release(1) : Effect.void)),
            Effect.map((free) => !free),
          );
        const launched = yield* Deferred.make<{
          readonly accountStoreHeld: boolean;
          readonly defaultStoreHeld: boolean;
          readonly launchHome: string | undefined;
        }>();
        const instanceId = ProviderInstanceId.make("codex-store-permit");
        const adapter = yield* CodexAdapterV2.createCodexAdapterV2({
          instanceId,
          displayName: undefined,
          enabled: true,
          environment: [{ name: "CODEX_HOME", value: accountHome, sensitive: false }],
          config: {
            ...DEFAULT_CODEX_SETTINGS,
            homePath: mode === "explicit" ? accountHome : "",
            shadowHomePath: "",
          },
        }).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Environment, {}),
          Effect.provideService(CodexAdapterV2.CodexAppServerClientFactory, {
            open: (launch) =>
              Effect.all({
                accountStoreHeld: isHeld(accountPermit),
                defaultStoreHeld: isHeld(defaultPermit),
                launchHome: Effect.succeed(
                  launch.settings.homePath || launch.environment.CODEX_HOME,
                ),
              }).pipe(
                Effect.flatMap((observed) => Deferred.succeed(launched, observed)),
                Effect.andThen(Effect.die("stop before spawning Codex")),
              ),
          }),
        );

        yield* adapter
          .openSession({
            threadId: ThreadId.make("thread-store-permit"),
            providerSessionId: ProviderSessionId.make("session-store-permit"),
            modelSelection: { instanceId, model: "gpt-5.4" },
            runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
          })
          .pipe(Effect.scoped, Effect.exit);

        assert.deepStrictEqual(yield* Deferred.await(launched), {
          accountStoreHeld: true,
          defaultStoreHeld: false,
          launchHome: accountHome,
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            Layer.effect(
              ServerConfig.ServerConfig,
              ProviderReplayHarness.makeReplayServerConfig("store-permit").pipe(Effect.orDie),
            ),
            IdAllocator.layer,
            McpProviderSessions.layer,
            Layer.mock(PortScanner.PortDiscovery)({
              trackAgent: () => () => undefined,
              watchAgentCommandStops: () => Effect.void,
            }),
          ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
        ),
      ),
  );
});

describe("CodexAdapterV2 post-settle continuation", () => {
  // The harness notifies after every recorded event or continuation, so a wait
  // re-checks exactly when the state it reads changes. Subscribing before the
  // first check means a change that lands in between is not lost.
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

  const makeCodexReplayHarness = (
    transcript: CodexReplay.CodexAppServerReplayTranscript,
    onEvent: (event: ProviderAdapter.ProviderAdapterV2Event) => Effect.Effect<unknown> = () =>
      Effect.void,
    onRequest: (
      method: string,
      params: unknown,
    ) => Effect.Effect<void, CodexError.CodexAppServerError> = () => Effect.void,
    readChildMetadata?: Parameters<typeof withCodexReplayChildMetadata>[2],
    beforeEmitInbound?: CodexReplay.CodexAppServerReplayDriver["beforeEmitInbound"],
    onUsageLimits?: CodexAdapterV2.CodexAdapterV2Options["onUsageLimits"],
    promptSuggestions: Effect.Effect<boolean> = Effect.succeed(false),
    onNotification: (method: string) => Effect.Effect<void> = () => Effect.void,
    models?: CodexAdapterV2.CodexAdapterV2Options["models"],
  ) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const serverConfig = yield* ProviderReplayHarness.makeReplayServerConfig(
        transcript.scenario,
      ).pipe(Effect.orDie);
      const changes = yield* makeChangeSignal;
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      const commandStopWatchers: Array<PortScanner.AgentCommandStopWatcher> = [];
      const driver = yield* CodexReplay.makeReplayDriver(
        withConfigReads(transcript),
        beforeEmitInbound === undefined ? {} : { beforeEmitInbound },
      );
      const clientFactory: CodexAdapterV2.CodexAppServerClientFactoryShape = {
        open: (openInput) =>
          Layer.build(CodexReplay.layerReplayWithDriver(driver)).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterOpenSessionError({
                  driver: CodexAdapterV2.CODEX_DRIVER_KIND,
                  providerSessionId: openInput.providerSessionId,
                  cause,
                }),
            ),
            Effect.flatMap((context) =>
              Effect.service(CodexClient.CodexAppServerClient).pipe(
                Effect.map((client) =>
                  withCodexReplayChildMetadata(client, transcript, readChildMetadata),
                ),
                Effect.map(
                  (client) =>
                    ({
                      ...client,
                      request: (method, params) =>
                        onRequest(method, params).pipe(
                          Effect.andThen(client.request(method, params)),
                        ),
                      handleServerNotification: (method, handler) =>
                        client.handleServerNotification(method, (payload) =>
                          onNotification(method).pipe(Effect.andThen(handler(payload))),
                        ),
                      raw: {
                        ...client.raw,
                        request: (method, params) =>
                          onRequest(method, params).pipe(
                            Effect.andThen(client.raw.request(method, params)),
                          ),
                      },
                    }) satisfies CodexClient.CodexAppServerClient["Service"],
                ),
                Effect.provide(context),
              ),
            ),
          ),
      };
      const adapter = yield* CodexAdapterV2.makeCodexAdapterV2({
        instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CODEX_SETTINGS,
        environment: {},
        clientFactory,
        ...(onUsageLimits ? { onUsageLimits } : {}),
        ...(models ? { models } : {}),
        digest: yield* Digest.Digest,
        fileSystem,
        idAllocator,
        serverConfig,
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }).pipe(Effect.andThen(changes.notify)),
        },
        watchCommandStops: (watcher) =>
          Effect.sync(() => {
            commandStopWatchers.push(watcher);
          }),
      });
      const threadId = ThreadId.make(`thread-${transcript.scenario}`);
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(`provider-session-${transcript.scenario}`),
        modelSelection: CODEX_TEST_MODEL_SELECTION,
        runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
        promptSuggestions,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CODEX_TEST_MODEL_SELECTION,
        runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
      });
      const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      const firstTerminal = yield* Deferred.make<void>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            events.push(event);
          }).pipe(
            Effect.andThen(
              event.type === "turn.terminal"
                ? Deferred.succeed(firstTerminal, undefined)
                : Effect.void,
            ),
            Effect.andThen(changes.notify),
            Effect.andThen(onEvent(event)),
          ),
        ),
        Effect.forkScoped,
      );
      if (runtime.hasPendingBackgroundWork === undefined) {
        return yield* Effect.die("Codex adapter runtime must expose hasPendingBackgroundWork.");
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const terminalEvents = () =>
        events.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }> =>
            event.type === "turn.terminal",
        );
      const subagentUpdates = () =>
        events.filter(
          (
            event,
          ): event is Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { type: "subagent.updated" }
          > => event.type === "subagent.updated",
        );
      return {
        runtime,
        providerThread,
        threadId,
        serverConfig,
        events,
        continuationRequests,
        commandStopWatchers,
        terminalEvents,
        subagentUpdates,
        hasPendingBackgroundWork,
        firstTerminal: Deferred.await(firstTerminal),
        until: changes.until,
        awaitTerminal: (count: number) => changes.until(() => terminalEvents().length >= count),
      };
    });

  it.effect("does not apply managed MCP servers to a grant-free Windows Bot load", () =>
    Effect.gen(function* () {
      const scenario = "windows-bot-mcp-fallback";
      const threadId = ThreadId.make(`thread-${scenario}`);
      const preamble = codexReplayPreamble({
        nativeThreadId: "windows-bot-thread",
        nativeTurnId: "unused",
        prompt: "unused",
      }).slice(0, 5);
      const configs: Array<unknown> = [];
      const { runtime } = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({
          scenario,
          entries: [
            ...preamble,
            {
              type: "expect_outbound",
              label: "thread/start with the Windows Bot policy",
              frame: {
                id: 3,
                method: "thread/start",
                params: {
                  config: {
                    ...CodexAdapterV2.CODEX_THREAD_CONFIG,
                    "features.memories": false,
                    "memories.use_memories": false,
                    "memories.generate_memories": false,
                  },
                },
              },
            },
            withReplayRequestId(preamble[4]!, 3),
          ],
        }),
        undefined,
        (method, params) =>
          Effect.sync(() => {
            if (method === "thread/start" && Predicate.isObject(params))
              configs.push(params.config);
          }),
      );
      yield* (yield* McpProviderSessions.McpProviderSessions).set({
        environmentId: EnvironmentId.make("environment-windows-bot"),
        threadId,
        providerSessionId: `provider-session-${scenario}`,
        providerInstanceId: ProviderInstanceId.make("codex"),
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer synthetic",
        browserToolsAvailable: false,
        tools: {
          servers: [
            {
              name: "managed-fixture",
              transport: { type: "http", url: "https://example.test/mcp", headers: [] },
            },
          ],
          disabledSkills: [],
          fingerprint: "managed-fixture",
        },
      });
      yield* runtime.ensureThread({
        threadId,
        modelSelection: CODEX_TEST_MODEL_SELECTION,
        runtimePolicy: {
          ...CODEX_TEST_RUNTIME_POLICY,
          nativeMemory: "disabled",
          nativeMcpServersOnly: true,
        },
      });
      const config = configs.at(-1);
      assert.ok(Predicate.isObject(config));
      assert.notProperty(config, "mcp_servers.managed-fixture");
      assert.property(config, "mcp_servers.t3-code");
    }).pipe(
      Effect.scoped,
      Effect.provideService(HostProcess.Platform, "win32"),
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

  /** Frames of a Home seal on Codex 0.166.0, the first measured version. */
  const codexHomeSealReplay = (scenario: string, nativeThreadId: string) => {
    const step = (
      id: number,
      method: string,
      params: unknown,
      result: unknown,
    ): Array<CodexReplay.CodexAppServerReplayEntry> => [
      { type: "expect_outbound", label: `${method} ${id}`, frame: { id, method, params } },
      { type: "emit_inbound", label: `${method} ${id}`, frame: { id, result } },
    ];
    const setMcpSession = (tools?: McpProviderSession.McpProviderSessionTools) =>
      Effect.gen(function* () {
        yield* (yield* McpProviderSessions.McpProviderSessions).set({
          environmentId: EnvironmentId.make("environment-codex-home-seal"),
          threadId: ThreadId.make(`thread-${scenario}`),
          providerSessionId: `provider-session-${scenario}`,
          providerInstanceId: ProviderInstanceId.make("codex"),
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer home-seal-token",
          browserToolsAvailable: false,
          ...(tools === undefined ? {} : { tools }),
        });
      });
    return {
      setMcpSession: setMcpSession(),
      // Managed, project and per-thread servers, as settings resolve them for the thread.
      setMcpSessionWithResolvedServers: setMcpSession({
        servers: [
          {
            name: "docs",
            transport: { type: "http", url: "https://docs.example.test/mcp", headers: [] },
          },
        ],
        disabledSkills: [],
        fingerprint: "docs",
      }),
      onMeasuredVersion: (entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>) =>
        entries.map((entry) =>
          entry.type === "emit_inbound" && entry.label === "initialize"
            ? {
                ...entry,
                frame: {
                  id: 1,
                  result: {
                    userAgent: "codex_cli_rs/0.166.0",
                    codexHome: "/tmp/codex-home",
                    platformFamily: "unix",
                    platformOs: "macos",
                  },
                },
              }
            : entry,
        ),
      step,
      resumed: { thread: { id: nativeThreadId, updatedAt: 1782622450 } },
      sealedResume: {
        threadId: nativeThreadId,
        excludeTurns: true,
        sandbox: "read-only",
        approvalPolicy: "never",
        approvalsReviewer: "user",
        config: {
          ...CodexAdapterV2.CODEX_THREAD_CONFIG,
          "features.memories": false,
          "memories.use_memories": false,
          "memories.generate_memories": false,
          ...Object.fromEntries(
            [
              "shell_tool",
              "unified_exec",
              "multi_agent",
              "multi_agent_v2",
              "view_image",
              "goals",
              "apps",
              "plugins",
              "remote_plugin",
              "hooks",
              "browser_use",
              "browser_use_external",
              "computer_use",
              "in_app_browser",
              "in_app_local_automation",
              "image_generation",
              "tool_suggest",
              "skill_mcp_dependency_install",
            ].map((name) => [`features.${name}`, false]),
          ),
          web_search: "disabled",
          notify: [],
        },
      },
      ordinaryResume: {
        threadId: nativeThreadId,
        excludeTurns: true,
        config: CodexAdapterV2.CODEX_THREAD_CONFIG,
      },
      // What an ordinary load reads for its stdio servers here: none.
      noConfig: { config: {}, origins: {} },
      // As Codex 0.166.0 reports them: `launch` comes from launch arguments, not a config file.
      configRead: {
        config: {
          mcp_servers: {
            probe: {
              command: "probe",
              args: ["serve"],
              environment_id: "local",
              enabled: true,
              tool_timeout_sec: null,
            },
            launch: {
              command: "node",
              args: ["launch.mjs"],
              environment_id: "local",
              enabled: true,
              tool_timeout_sec: null,
            },
            remote: {
              url: "https://mcp.example.test/mcp",
              environment_id: "local",
              enabled: true,
              tool_timeout_sec: null,
            },
            "t3-code": {},
          },
        },
        origins: {},
      },
      /** What `mcpServerStatus/list` reports for a thread, by server name and runtime status. */
      listed: (
        id: number,
        threadId: string,
        statuses: Readonly<Record<string, string | null>>,
      ): Array<CodexReplay.CodexAppServerReplayEntry> =>
        step(
          id,
          "mcpServerStatus/list",
          { threadId, detail: "toolsAndAuthOnly" },
          {
            data: Object.entries(statuses).map(([name, runtimeStatus]) => ({
              name,
              runtimeStatus,
              authStatus: "unsupported",
              tools: {},
              resources: [],
              resourceTemplates: [],
            })),
            nextCursor: null,
          },
        ),
      // A Bot load as Codex reports it: the user's servers off, T3 Code's own connected.
      botLoadStatuses: {
        probe: "disabled",
        launch: "disabled",
        remote: "disabled",
        "t3-code": "connected",
        "t3-code-direct": "connected",
      },
      // Codex refuses the whole load for an entry with no transport, which a launch-argument
      // server's entry would be without its own, or for a reported null it reads back as "".
      disabledUserServers: {
        probe: { command: "probe", enabled: false },
        launch: { command: "node", enabled: false },
        remote: { url: "https://mcp.example.test/mcp", enabled: false },
      },
      sealedPolicy: {
        ...CODEX_TEST_RUNTIME_POLICY,
        nativeMemory: "disabled",
        nativeTools: "t3BotOnly",
      } as const,
      readOnlyPolicy: {
        ...CODEX_TEST_RUNTIME_POLICY,
        nativeMemory: "disabled",
        nativeTools: "readOnly",
      } as const,
      // The shell stays for reading; everything that acts outside the sandbox is off.
      readOnlyLoad: {
        sandbox: "read-only",
        approvalPolicy: "never",
        approvalsReviewer: "user",
        config: {
          ...CodexAdapterV2.CODEX_THREAD_CONFIG,
          "features.memories": false,
          "memories.use_memories": false,
          "memories.generate_memories": false,
          ...Object.fromEntries(
            [
              "multi_agent",
              "multi_agent_v2",
              "goals",
              "apps",
              "plugins",
              "remote_plugin",
              "hooks",
              "browser_use",
              "browser_use_external",
              "computer_use",
              "in_app_browser",
              "in_app_local_automation",
              "image_generation",
              "tool_suggest",
              "skill_mcp_dependency_install",
            ].map((name) => [`features.${name}`, false]),
          ),
          notify: [],
        },
      },
    };
  };

  it.effect("seals a Home load after releasing it, and releases it again for ordinary work", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const scenario = "codex-home-seal";
        const nativeThreadId = `native-${scenario}-thread`;
        const seal = codexHomeSealReplay(scenario, nativeThreadId);
        const { step, resumed, configRead, noConfig, sealedResume, ordinaryResume, sealedPolicy } =
          seal;
        yield* seal.setMcpSessionWithResolvedServers;
        const preamble = seal.onMeasuredVersion(
          codexReplayPreamble({
            nativeThreadId,
            nativeTurnId: "unused-turn",
            prompt: "unused-prompt",
          }).slice(0, 5),
        );
        const userDirect = {
          ...configRead,
          config: {
            mcp_servers: {
              ...configRead.config.mcp_servers,
              "t3-code-direct": { url: "http://user" },
            },
          },
        };
        const transcript = makeCodexReplayTranscript({
          scenario,
          entries: [
            ...preamble,
            // Normal to sealed: release, read the user's servers, load sealed.
            ...step(
              3,
              "thread/unsubscribe",
              { threadId: nativeThreadId },
              { status: "unsubscribed" },
            ),
            ...step(4, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
            ...step(5, "thread/resume", sealedResume, resumed),
            // Read again, so a server added while it loaded is found.
            ...step(6, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
            {
              type: "expect_outbound",
              label: "thread/memoryMode/set 7",
              frame: {
                id: 7,
                method: "thread/memoryMode/set",
                params: { threadId: nativeThreadId, mode: "disabled" },
              },
            },
            // A request from the sealed thread is declined at once, before the load returns.
            {
              type: "emit_inbound",
              label: "sealed approval",
              frame: {
                id: 100,
                method: "item/fileChange/requestApproval",
                params: {
                  threadId: nativeThreadId,
                  turnId: "unknown-turn",
                  itemId: "item-sealed",
                  startedAtMs: 2,
                  reason: null,
                  grantRoot: null,
                },
              },
            },
            {
              type: "expect_outbound",
              label: "sealed approval declined",
              frame: { id: 100, result: { decision: "decline" } },
            },
            {
              type: "emit_inbound",
              label: "thread/memoryMode/set 7",
              frame: { id: 7, result: {} },
            },
            // Same seal again: no release.
            // This time the user's own config also defines T3's direct server name.
            ...step(8, "config/read", { includeLayers: false, cwd: "/workspace" }, userDirect),
            ...step(9, "thread/resume", sealedResume, resumed),
            ...step(10, "config/read", { includeLayers: false, cwd: "/workspace" }, userDirect),
            ...step(
              11,
              "thread/memoryMode/set",
              { threadId: nativeThreadId, mode: "disabled" },
              {},
            ),
            // Sealed to normal: release, then an ordinary load, which reads its stdio servers.
            ...step(
              12,
              "thread/unsubscribe",
              { threadId: nativeThreadId },
              { status: "unsubscribed" },
            ),
            ...step(13, "config/read", { includeLayers: false, cwd: "/workspace" }, noConfig),
            ...step(14, "thread/resume", ordinaryResume, resumed),
            // A sealed load that fails after its release leaves the thread unknown.
            ...step(
              15,
              "thread/unsubscribe",
              { threadId: nativeThreadId },
              { status: "unsubscribed" },
            ),
            ...step(16, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
            {
              type: "expect_outbound",
              label: "thread/resume 17",
              frame: { id: 17, method: "thread/resume", params: sealedResume },
            },
            {
              type: "emit_inbound",
              label: "thread/resume 17",
              frame: { id: 17, error: { code: -32603, message: "resume failed" } },
            },
            // Unknown is released before the next ordinary load too.
            ...step(
              18,
              "thread/unsubscribe",
              { threadId: nativeThreadId },
              { status: "notLoaded" },
            ),
            ...step(19, "config/read", { includeLayers: false, cwd: "/workspace" }, noConfig),
            ...step(20, "thread/resume", ordinaryResume, resumed),
          ],
        });
        const resumeParams: Array<unknown> = [];
        const harness = yield* makeCodexReplayHarness(transcript, undefined, (method, params) =>
          Effect.sync(() => {
            if (method === "thread/resume") resumeParams.push(params);
          }),
        );
        const resume = (runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy) =>
          harness.runtime.resumeThread({
            providerThread: harness.providerThread,
            modelSelection: CODEX_TEST_MODEL_SELECTION,
            runtimePolicy,
          });
        const turnWith = (runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy) =>
          Effect.gen(function* () {
            const turn = makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("seal-check"),
              text: "work",
            });
            return yield* harness.runtime.startTurn({ ...turn, runtimePolicy }).pipe(Effect.flip);
          });

        yield* resume(sealedPolicy);
        assert.equal(
          (yield* turnWith(CODEX_TEST_RUNTIME_POLICY))._tag,
          "ProviderAdapterSealRefusedError",
        );
        yield* resume(sealedPolicy);
        yield* resume(CODEX_TEST_RUNTIME_POLICY);
        assert.equal((yield* turnWith(sealedPolicy))._tag, "ProviderAdapterSealRefusedError");
        assert.equal(
          (yield* Effect.flip(resume(sealedPolicy)))._tag,
          "ProviderAdapterResumeThreadError",
        );
        assert.equal(
          (yield* turnWith(CODEX_TEST_RUNTIME_POLICY))._tag,
          "ProviderAdapterSealRefusedError",
        );
        yield* resume(CODEX_TEST_RUNTIME_POLICY);

        // The sealed load keeps t3_bot and T3 Code's reads and turns the user's servers off.
        const sealedServers = (resumeParams[0] as { config: { mcp_servers: unknown } }).config
          .mcp_servers;
        const sealedTools = [
          "t3_bot",
          "t3_thread_read",
          "t3_thread_list",
          "t3_thread_search",
          "list_scheduled_tasks",
          "t3_project_list",
          "t3_project_read",
          "t3_environment_read",
          "t3_environment_links",
          "t3_worktree_list",
          "list_thread_pull_requests",
        ];
        assert.deepEqual(sealedServers, {
          ...seal.disabledUserServers,
          "t3-code": {
            url: "http://127.0.0.1:43123/mcp",
            tool_timeout_sec: 65 * 60,
            http_headers: { Authorization: "Bearer home-seal-token", "t3-sealed-load": "1" },
            enabled_tools: sealedTools,
            tools: Object.fromEntries(
              sealedTools.map((name) => [name, { approval_mode: "approve" }]),
            ),
          },
        });
        assert.deepEqual(
          (resumeParams[1] as { config: { mcp_servers: Record<string, unknown> } }).config
            .mcp_servers["t3-code-direct"],
          { url: "http://user", enabled: false },
        );
        assert.notProperty((resumeParams[2] as { config: object }).config, "mcp_servers");
        // The servers settings resolve for the thread reach ordinary work only.
        assert.property((resumeParams[2] as { config: object }).config, "mcp_servers.docs");
        assert.notInclude(JSON.stringify(resumeParams[1]), "docs.example.test");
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

  const privateMail = McpConnectionId.make("2a2a2a2a-0000-4000-8000-00000000002a");

  const workMail = McpConnectionId.make("2b2b2b2b-0000-4000-8000-00000000002b");

  /** What the catalog delivers, as the test sets it; each value stands for a credential. */
  const grantedLoad = (
    token: string,
    calendar = true,
  ): McpConnectionDelivery.McpConnectionLoad => ({
    identity: `identity-${token}`,
    connections: [
      {
        id: privateMail,
        label: "Private mail",
        revision: 1,
        transport: {
          type: "stdio",
          command: "mail-mcp",
          args: ["--stdio"],
          env: Redacted.make({ MAIL_TOKEN: token }),
        },
      },
      {
        id: workMail,
        label: "Work mail",
        revision: 1,
        transport: {
          type: "http",
          url: "https://mail.example.test/mcp",
          headers: Redacted.make({ Authorization: "Bearer work-header" }),
        },
      },
      ...(calendar
        ? [
            {
              id: MAC_CALENDAR_CONNECTION_ID,
              label: "Calendar (this Mac)",
              revision: 1,
              transport: { type: "t3", toolset: "calendar" } as const,
            },
          ]
        : []),
    ],
  });

  type DeliveryResult = Effect.Effect<
    McpConnectionDelivery.McpConnectionLoad,
    McpConnectionDelivery.McpConnectionDeliveryError
  >;

  const makeDelivery = Effect.gen(function* () {
    const current = yield* Ref.make<DeliveryResult>(Effect.succeed(grantedLoad("token-1")));
    return {
      set: (next: DeliveryResult) => Ref.set(current, next),
      layer: Layer.succeed(McpConnectionDelivery.McpConnectionDelivery, {
        resolve: () => Effect.flatten(Ref.get(current)),
        markRefused: () => Effect.void,
      }),
    };
  });

  it.effect(
    "loads exactly a Bot's granted connections and reloads only when what they resolve to changes",
    () =>
      Effect.gen(function* () {
        const delivery = yield* makeDelivery;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const scenario = "codex-grant-load";
            const nativeThreadId = `native-${scenario}-thread`;
            const seal = codexHomeSealReplay(scenario, nativeThreadId);
            const { step, resumed, configRead, readOnlyLoad, listed, botLoadStatuses } = seal;
            const grantedStatuses = Object.fromEntries(
              [privateMail, workMail, MAC_CALENDAR_CONNECTION_ID].map((id) => [
                `t3c-${id}`,
                "connected",
              ]),
            );
            yield* seal.setMcpSessionWithResolvedServers;
            const preamble = seal.onMeasuredVersion(
              codexReplayPreamble({
                nativeThreadId,
                nativeTurnId: "unused-turn",
                prompt: "unused-prompt",
              }).slice(0, 5),
            );
            const grantResume = {
              threadId: nativeThreadId,
              excludeTurns: true,
              config: {
                ...CodexAdapterV2.CODEX_THREAD_CONFIG,
                "features.memories": false,
                "memories.use_memories": false,
                "memories.generate_memories": false,
                "features.apps": false,
                "features.plugins": false,
                "features.remote_plugin": false,
                "features.skill_mcp_dependency_install": false,
              },
            };
            const load = (
              first: number,
              release: boolean,
              params: unknown,
              userStatuses: Readonly<Record<string, string>> = {},
            ) => [
              ...(release
                ? step(
                    first,
                    "thread/unsubscribe",
                    { threadId: nativeThreadId },
                    { status: "unsubscribed" },
                  )
                : []),
              ...step(
                release ? first + 1 : first,
                "config/read",
                { includeLayers: false, cwd: "/workspace" },
                configRead,
              ),
              ...step(release ? first + 2 : first + 1, "thread/resume", params, resumed),
              ...listed(release ? first + 3 : first + 2, nativeThreadId, {
                ...botLoadStatuses,
                ...grantedStatuses,
                ...userStatuses,
              }),
              ...step(
                release ? first + 4 : first + 3,
                "thread/memoryMode/set",
                { threadId: nativeThreadId, mode: "disabled" },
                {},
              ),
            ];
            const transcript = makeCodexReplayTranscript({
              scenario,
              entries: [
                ...preamble,
                // Ordinary to granted: release, read the user's servers, load, list what loaded.
                ...load(3, true, grantResume),
                // The same connections resolving to the same values: no release.
                ...load(8, false, grantResume),
                // A rotated credential releases before the reload.
                ...load(12, true, grantResume),
                // No changes keeps its grants under the read-only seal.
                ...load(17, true, {
                  threadId: nativeThreadId,
                  excludeTurns: true,
                  ...readOnlyLoad,
                }),
                // The Bot's own-servers switch releases and loads without turning the user's off,
                // and expects them loaded.
                ...load(22, true, grantResume, {
                  probe: "connected",
                  launch: "connected",
                  remote: "notStarted",
                }),
                // Switching it off again releases and turns them off.
                ...load(27, true, grantResume),
              ],
            });
            const resumeParams: Array<{ config: { mcp_servers: Record<string, unknown> } }> = [];
            const harness = yield* makeCodexReplayHarness(transcript, undefined, (method, params) =>
              Effect.sync(() => {
                if (method === "thread/resume") resumeParams.push(params as never);
              }),
            );
            const grantPolicy = {
              ...CODEX_TEST_RUNTIME_POLICY,
              nativeMemory: "disabled",
              mcpConnections: [privateMail, workMail, MAC_CALENDAR_CONNECTION_ID],
            } as const;
            const resume = (runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy) =>
              harness.runtime.resumeThread({
                providerThread: harness.providerThread,
                modelSelection: CODEX_TEST_MODEL_SELECTION,
                runtimePolicy,
              });
            const turnWith = (runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy) =>
              Effect.gen(function* () {
                const turn = makeCodexTestTurnInput({
                  threadId: harness.threadId,
                  providerThread: harness.providerThread,
                  now: yield* DateTime.now,
                  attemptId: RunAttemptId.make("grant-check"),
                  text: "check my private mail",
                });
                return yield* harness.runtime
                  .startTurn({ ...turn, runtimePolicy })
                  .pipe(Effect.flip);
              });

            yield* resume(grantPolicy);
            yield* resume(grantPolicy);
            yield* delivery.set(Effect.succeed(grantedLoad("token-2")));
            // A turn never runs on a thread still loaded with the earlier credential.
            const stale = yield* turnWith(grantPolicy);
            assert.equal(stale._tag, "ProviderAdapterMcpConnectionsRefusedError");
            yield* resume(grantPolicy);
            assert.equal(
              (yield* turnWith(CODEX_TEST_RUNTIME_POLICY))._tag,
              "ProviderAdapterMcpConnectionsRefusedError",
            );
            // A broken binding refuses before any native call, naming the connection only.
            yield* delivery.set(
              Effect.fail(
                new McpConnectionDelivery.McpConnectionDeliveryError({
                  reason: "invalid",
                  connectionId: privateMail,
                  label: "Private mail",
                  problem: { reason: "binding-unresolved", binding: "MAIL_TOKEN" },
                }),
              ),
            );
            const broken = yield* resume(grantPolicy).pipe(Effect.flip);
            assert.equal(
              broken.message,
              '"Private mail" can\'t be used: MAIL_TOKEN could not be read from its secret provider. Fix it in Settings → MCP connections, or remove it from this Bot. Nothing ran.',
            );
            yield* delivery.set(Effect.succeed(grantedLoad("token-2")));
            // No changes keeps the calendar: its one tool is read-only.
            yield* resume({
              ...seal.readOnlyPolicy,
              mcpConnections: [privateMail, workMail, MAC_CALENDAR_CONNECTION_ID],
            });
            const ownServersPolicy = { ...grantPolicy, userMcpServers: "enabled" } as const;
            yield* resume(ownServersPolicy);
            // A turn never runs with the user's servers on a thread loaded without them, or back.
            assert.equal(
              (yield* turnWith(grantPolicy))._tag,
              "ProviderAdapterMcpConnectionsRefusedError",
            );
            yield* resume(grantPolicy);
            assert.equal(
              (yield* turnWith(ownServersPolicy))._tag,
              "ProviderAdapterMcpConnectionsRefusedError",
            );

            const servers = resumeParams[0]!.config.mcp_servers;
            const t3Server = servers["t3-code"] as {
              url: string;
              http_headers: { Authorization: string };
            };
            const granted = {
              [`t3c-${privateMail}`]: {
                command: "mail-mcp",
                args: ["--stdio"],
                env: { MAIL_TOKEN: "token-1" },
              },
              [`t3c-${workMail}`]: {
                url: "https://mail.example.test/mcp",
                http_headers: { Authorization: "Bearer work-header" },
              },
              // The calendar is T3 Code's own endpoint, as this thread, listing only its tool.
              [`t3c-${MAC_CALENDAR_CONNECTION_ID}`]: {
                url: t3Server.url,
                http_headers: {
                  Authorization: t3Server.http_headers.Authorization,
                  "t3-toolset": "calendar",
                },
              },
            };
            assert.deepEqual(
              Object.fromEntries(
                Object.entries(servers).filter(([name]) => !name.startsWith("t3-code")),
              ),
              { ...seal.disabledUserServers, ...granted },
            );
            // Grants cap the servers settings resolve for the thread, with or without the Bot's
            // own servers, and under No changes.
            for (const params of resumeParams)
              assert.notInclude(JSON.stringify(params), "docs.example.test");
            assert.hasAllKeys(servers, [
              ...Object.keys(seal.disabledUserServers),
              ...Object.keys(granted),
              "t3-code",
              "t3-code-direct",
            ]);
            assert.deepEqual(resumeParams[2]!.config.mcp_servers[`t3c-${privateMail}`], {
              command: "mail-mcp",
              args: ["--stdio"],
              env: { MAIL_TOKEN: "token-2" },
            });
            assert.deepEqual(
              Object.keys(resumeParams[3]!.config.mcp_servers).filter((name) =>
                name.startsWith("t3c-"),
              ),
              Object.keys(granted),
            );
            const withOwnServers = resumeParams[4]!.config.mcp_servers;
            assert.hasAllKeys(withOwnServers, [
              ...Object.keys(granted),
              "t3-code",
              "t3-code-direct",
            ]);
            assert.deepEqual(
              Object.fromEntries(
                Object.entries(resumeParams[5]!.config.mcp_servers).filter(
                  ([name]) => !name.startsWith("t3"),
                ),
              ),
              seal.disabledUserServers,
            );
          }).pipe(
            Effect.provideService(HostProcess.Platform, "darwin"),
            Effect.provide(
              Layer.mergeAll(
                IdAllocator.layer,
                McpProviderSessions.layer,
                NodeServices.layer,
                NodeCrypto.layer,
                delivery.layer,
              ),
            ),
          ),
        );
      }),
  );

  it.effect("names the accounts a turn loaded, and a failed one without its error", () => {
    const refused: Array<readonly [McpConnectionId, "startup" | "call"]> = [];
    return Effect.scoped(
      Effect.gen(function* () {
        const scenario = "codex-grant-startup-failed";
        const nativeThreadId = `native-${scenario}-thread`;
        const nativeTurnId = `native-${scenario}-turn`;
        const seal = codexHomeSealReplay(scenario, nativeThreadId);
        const { step, resumed, configRead, listed, botLoadStatuses } = seal;
        // Granted but not delivered, as a signed-out OAuth account is: the model is not told of it.
        const lapsedMail = McpConnectionId.make("2e2e2e2e-0000-4000-8000-00000000002e");
        const preamble = seal.onMeasuredVersion(
          codexReplayPreamble({
            nativeThreadId,
            nativeTurnId,
            prompt: "check my mail",
            additionalContext: {
              t3_bot_01: {
                kind: "application",
                value: [
                  "Mail Bot canon.",
                  "",
                  "MCP connections granted to you, each a separate account. Use the one the request is about:",
                  '- "Private mail": tools in the mcp__t3c_2a2a2a2a_0000_4000_8000_00000000002a namespace',
                  '- "Work mail": tools in the mcp__t3c_2b2b2b2b_0000_4000_8000_00000000002b namespace',
                ].join("\n"),
              },
            },
          }),
        );
        const secret = "MAIL_TOKEN=sk-live-51NativeLeak rejected by mail.example.test";
        const failed = (connection: McpConnectionId) =>
          ({
            type: "emit_inbound",
            label: `startup failed ${connection}`,
            frame: {
              method: "mcpServer/startupStatus/updated",
              params: {
                threadId: nativeThreadId,
                name: `t3c-${connection}`,
                status: "failed",
                error: `${secret} (${connection})`,
              },
            },
          }) as const;
        // A call's result as Codex 0.167 reports a server's 401 (measured, T3B-15 evidence 3b).
        const call = (
          id: string,
          server: string,
          status: "completed" | "failed",
          result: { readonly text: string; readonly challenged: boolean },
        ) =>
          ({
            type: "emit_inbound",
            label: `call ${id}`,
            frame: {
              method: "item/completed",
              params: {
                threadId: nativeThreadId,
                turnId: nativeTurnId,
                completedAtMs: 1,
                item: {
                  type: "mcpToolCall",
                  id,
                  server,
                  tool: "whoami",
                  status,
                  arguments: {},
                  appContext: null,
                  mcpAppUi: null,
                  pluginId: null,
                  readOnlyHint: true,
                  result: {
                    content: [{ type: "text", text: result.text }],
                    structuredContent: null,
                    ...(result.challenged
                      ? { _meta: { "mcp/www_authenticate": ["[REDACTED]"] } }
                      : {}),
                  },
                  error: null,
                  durationMs: 1,
                },
              },
            },
          }) as const;
        const transcript = makeCodexReplayTranscript({
          scenario,
          entries: [
            ...preamble.slice(0, 5),
            ...step(
              3,
              "thread/unsubscribe",
              { threadId: nativeThreadId },
              { status: "unsubscribed" },
            ),
            ...step(4, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
            ...step(
              5,
              "thread/resume",
              {
                threadId: nativeThreadId,
                excludeTurns: true,
                config: {
                  ...CodexAdapterV2.CODEX_THREAD_CONFIG,
                  "features.memories": false,
                  "memories.use_memories": false,
                  "memories.generate_memories": false,
                  "features.apps": false,
                  "features.plugins": false,
                  "features.remote_plugin": false,
                  "features.skill_mcp_dependency_install": false,
                },
              },
              resumed,
            ),
            // Codex starts the thread's servers as it loads, before any turn can show a notice.
            failed(privateMail),
            // Granted servers that failed or are still starting don't refuse the turn.
            ...listed(6, nativeThreadId, {
              ...botLoadStatuses,
              [`t3c-${privateMail}`]: "failed",
              [`t3c-${workMail}`]: "starting",
            }),
            ...step(7, "thread/memoryMode/set", { threadId: nativeThreadId, mode: "disabled" }, {}),
            withReplayRequestId(preamble[5]!, 8),
            withReplayRequestId(preamble[6]!, 8),
            preamble[7]!,
            failed(workMail),
            // Only a granted server's refused token counts: not other failures, not a user server.
            call("auth-text", `t3c-${privateMail}`, "failed", {
              text: "Authentication required",
              challenged: false,
            }),
            call("auth-meta", `t3c-${workMail}`, "failed", { text: "401", challenged: true }),
            call("crashed", `t3c-${privateMail}`, "failed", {
              text: "mailbox locked",
              challenged: false,
            }),
            call("user-server", "my-mail", "failed", {
              text: "Authentication required",
              challenged: true,
            }),
            call("worked", `t3c-${privateMail}`, "completed", {
              text: "Authentication required",
              challenged: false,
            }),
            {
              type: "emit_inbound",
              label: "turn/completed",
              frame: {
                method: "turn/completed",
                params: {
                  threadId: nativeThreadId,
                  turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                },
              },
            },
          ],
        });
        const harness = yield* makeCodexReplayHarness(transcript);
        const grantPolicy = {
          ...CODEX_TEST_RUNTIME_POLICY,
          nativeMemory: "disabled",
          mcpConnections: [privateMail, workMail, lapsedMail],
        } as const;
        yield* harness.runtime.resumeThread({
          providerThread: harness.providerThread,
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimePolicy: grantPolicy,
        });
        const turn = makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("grant-startup-failed"),
          text: "check my mail",
        });
        yield* harness.runtime.startTurn({
          ...turn,
          runtimePolicy: grantPolicy,
          applicationInstructions: "Mail Bot canon.",
        });
        yield* harness.awaitTerminal(1);

        const notices = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "system_notice"
            ? [event.turnItem.message]
            : [],
        );
        assert.sameMembers(notices, [
          '"Private mail" could not start, so its tools are unavailable in this conversation. Check it in Settings → MCP connections.',
          '"Work mail" could not start, so its tools are unavailable in this conversation. Check it in Settings → MCP connections.',
        ]);
        assert.notInclude(JSON.stringify(harness.events), "sk-live-51NativeLeak");
        // Each refusal reaches the catalog, so an OAuth account refreshes before its next load.
        assert.deepEqual(refused, [
          [privateMail, "startup"],
          [workMail, "startup"],
          [privateMail, "call"],
          [workMail, "call"],
        ]);
      }).pipe(
        // Grant loads, unlike seals, also run on Linux.
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            McpProviderSessions.layer,
            NodeServices.layer,
            NodeCrypto.layer,
            Layer.succeed(McpConnectionDelivery.McpConnectionDelivery, {
              resolve: () => Effect.succeed(grantedLoad("token-1", false)),
              markRefused: (id, source) => Effect.sync(() => void refused.push([id, source])),
            }),
          ),
        ),
      ),
    );
  });

  it.effect(
    "starts and forks Bot threads with only their grants, and refuses what it can't confirm",
    () =>
      Effect.gen(function* () {
        const delivery = yield* makeDelivery;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const scenario = "codex-grant-start";
            const nativeThreadId = `native-${scenario}-thread`;
            const seal = codexHomeSealReplay(scenario, nativeThreadId);
            const { step, configRead, listed, botLoadStatuses, resumed } = seal;
            const granted = {
              [`t3c-${privateMail}`]: "connected",
              [`t3c-${workMail}`]: "connected",
            };
            const measured = seal.onMeasuredVersion(
              codexReplayPreamble({
                nativeThreadId,
                nativeTurnId: "unused-turn",
                prompt: "unused-prompt",
              }).slice(0, 5),
            );
            const ordinaryStart = measured[4] as { frame: { result: { thread: object } } };
            const started = (id: string) => ({
              ...ordinaryStart.frame.result,
              thread: { ...ordinaryStart.frame.result.thread, id },
            });
            const grantConfig = {
              config: {
                ...CodexAdapterV2.CODEX_THREAD_CONFIG,
                "features.memories": false,
                "memories.use_memories": false,
                "memories.generate_memories": false,
                "features.apps": false,
                "features.plugins": false,
                "features.remote_plugin": false,
                "features.skill_mcp_dependency_install": false,
              },
            };
            const read = (id: number, result: unknown) =>
              step(id, "config/read", { includeLayers: false, cwd: "/workspace" }, result);
            const unsubscribe = (id: number, threadId: string) =>
              step(id, "thread/unsubscribe", { threadId }, { status: "unsubscribed" });
            const grantResume = { threadId: nativeThreadId, excludeTurns: true, ...grantConfig };
            const transcript = makeCodexReplayTranscript({
              scenario,
              entries: [
                ...measured,
                // Codex has a server the Bot was not granted: released and refused.
                ...read(3, configRead),
                ...step(4, "thread/start", grantConfig, started(`${nativeThreadId}-fresh`)),
                ...listed(5, `${nativeThreadId}-fresh`, {
                  ...botLoadStatuses,
                  ...granted,
                  newly_added: "starting",
                }),
                ...unsubscribe(6, `${nativeThreadId}-fresh`),
                // Also one Codex would only start once the model calls it.
                ...unsubscribe(7, nativeThreadId),
                ...read(8, configRead),
                ...step(9, "thread/resume", grantResume, resumed),
                ...listed(10, nativeThreadId, {
                  ...botLoadStatuses,
                  ...granted,
                  lazy: "notStarted",
                }),
                ...unsubscribe(11, nativeThreadId),
                // The same thread with granted servers still starting, and a server added to the
                // config after the load, which the thread does not have.
                ...unsubscribe(12, nativeThreadId),
                ...read(13, configRead),
                ...step(14, "thread/resume", grantResume, resumed),
                ...listed(15, nativeThreadId, {
                  ...botLoadStatuses,
                  [`t3c-${privateMail}`]: "starting",
                  [`t3c-${workMail}`]: "failed",
                  added_later: null,
                }),
                ...step(
                  16,
                  "thread/memoryMode/set",
                  { threadId: nativeThreadId, mode: "disabled" },
                  {},
                ),
                // A fork of a Bot thread starts with the Bot's grants and nothing of the user's.
                ...read(17, configRead),
                ...step(
                  18,
                  "thread/fork",
                  {
                    threadId: nativeThreadId,
                    cwd: "/workspace",
                    excludeTurns: true,
                    model: "gpt-5.4",
                    config: {
                      ...grantConfig.config,
                      "shell_environment_policy.set.T3CODE_THREAD_ID": `thread-${scenario}-fork`,
                      mcp_servers: {
                        ...seal.disabledUserServers,
                        [`t3c-${privateMail}`]: {
                          command: "mail-mcp",
                          args: ["--stdio"],
                          env: { MAIL_TOKEN: "token-1" },
                        },
                        [`t3c-${workMail}`]: {
                          url: "https://mail.example.test/mcp",
                          http_headers: { Authorization: "Bearer work-header" },
                        },
                      },
                    },
                  },
                  started(`${nativeThreadId}-fork`),
                ),
                ...listed(19, `${nativeThreadId}-fork`, { ...botLoadStatuses, ...granted }),
              ],
            });
            const startParams: Array<{ config: { mcp_servers: Record<string, unknown> } }> = [];
            const harness = yield* makeCodexReplayHarness(transcript, undefined, (method, params) =>
              Effect.sync(() => {
                if (method === "thread/start" || method === "thread/fork")
                  startParams.push(params as never);
              }),
            );
            const grantPolicy = {
              ...CODEX_TEST_RUNTIME_POLICY,
              nativeMemory: "disabled",
              mcpConnections: [privateMail, workMail],
            } as const;
            const fresh = yield* harness.runtime
              .ensureThread({
                threadId: ThreadId.make(`thread-${scenario}-fresh`),
                modelSelection: CODEX_TEST_MODEL_SELECTION,
                runtimePolicy: grantPolicy,
              })
              .pipe(Effect.flip);
            assert.equal(
              fresh.message,
              "Codex loaded the MCP server \"newly_added\" into this Bot's conversation, but it isn't one of the Bot's granted connections, so nothing ran. Remove it from Codex's configuration, plugins or apps, then send again.",
            );
            const resume = harness.runtime.resumeThread({
              providerThread: harness.providerThread,
              modelSelection: CODEX_TEST_MODEL_SELECTION,
              runtimePolicy: grantPolicy,
            });
            const lazy = yield* resume.pipe(Effect.flip);
            assert.equal(
              lazy._tag === "ProviderAdapterMcpConnectionsRefusedError" && lazy.serverName,
              "lazy",
            );
            yield* resume;
            const fork = yield* harness.runtime.forkThread({
              sourceProviderThread: harness.providerThread,
              sourceProviderTurns: [],
              targetThreadId: ThreadId.make(`thread-${scenario}-fork`),
              modelSelection: CODEX_TEST_MODEL_SELECTION,
              runtimePolicy: grantPolicy,
            });
            assert.equal(fork.nativeThreadRef?.nativeId, `${nativeThreadId}-fork`);
            // The first start is the harness's own ordinary thread.
            assert.lengthOf(startParams, 3);
            for (const params of startParams.slice(1)) {
              assert.deepEqual(
                Object.keys(params.config.mcp_servers).filter(
                  (name) => !name.startsWith("t3-code"),
                ),
                [...Object.keys(seal.disabledUserServers), `t3c-${privateMail}`, `t3c-${workMail}`],
              );
            }
          }).pipe(
            Effect.provideService(HostProcess.Platform, "darwin"),
            Effect.provide(
              Layer.mergeAll(
                IdAllocator.layer,
                McpProviderSessions.layer,
                NodeServices.layer,
                NodeCrypto.layer,
                delivery.layer,
              ),
            ),
          ),
        );

        // An unmeasured Codex version or platform loads nothing, so no global server can start.
        for (const [scenario, platform, measured, reason] of [
          ["codex-grant-version", "darwin", false, "version"],
          ["codex-grant-platform", "win32", true, "platform"],
        ] as const) {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const nativeThreadId = `native-${scenario}-thread`;
              const seal = codexHomeSealReplay(scenario, nativeThreadId);
              const preamble = codexReplayPreamble({
                nativeThreadId,
                nativeTurnId: "unused-turn",
                prompt: "unused-prompt",
              }).slice(0, 5);
              const harness = yield* makeCodexReplayHarness(
                makeCodexReplayTranscript({
                  scenario,
                  entries: measured ? seal.onMeasuredVersion(preamble) : preamble,
                }),
              );
              const refused = yield* harness.runtime
                .resumeThread({
                  providerThread: harness.providerThread,
                  modelSelection: CODEX_TEST_MODEL_SELECTION,
                  runtimePolicy: { ...CODEX_TEST_RUNTIME_POLICY, mcpConnections: [] },
                })
                .pipe(Effect.flip);
              assert.equal(
                refused._tag === "ProviderAdapterMcpConnectionsRefusedError" && refused.reason,
                reason,
              );
            }).pipe(
              Effect.provideService(HostProcess.Platform, platform),
              Effect.provide(
                Layer.mergeAll(
                  IdAllocator.layer,
                  McpProviderSessions.layer,
                  NodeServices.layer,
                  NodeCrypto.layer,
                  delivery.layer,
                ),
              ),
            ),
          );
        }
      }),
  );

  it.effect(
    "starts a No changes work thread read-only in the process its ordinary threads use",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const scenario = "codex-read-only-seal";
          const nativeThreadId = `native-${scenario}-thread`;
          const workNativeThreadId = `native-${scenario}-work`;
          const workThreadId = ThreadId.make(`thread-${scenario}-work`);
          const seal = codexHomeSealReplay(scenario, nativeThreadId);
          const { step, configRead, readOnlyPolicy, readOnlyLoad } = seal;
          yield* (yield* McpProviderSessions.McpProviderSessions).set({
            environmentId: EnvironmentId.make("environment-codex-read-only-seal"),
            threadId: workThreadId,
            providerSessionId: `provider-session-${scenario}`,
            providerInstanceId: ProviderInstanceId.make("codex"),
            endpoint: "http://127.0.0.1:43123/mcp",
            authorizationHeader: "Bearer routine-token",
            browserToolsAvailable: false,
          });
          const preamble = seal.onMeasuredVersion(
            codexReplayPreamble({
              nativeThreadId,
              nativeTurnId: "unused-turn",
              prompt: "unused-prompt",
            }).slice(0, 5),
          );
          const ordinaryStart = preamble[4] as { frame: { result: { thread: object } } };
          const workStart = {
            ...ordinaryStart.frame.result,
            thread: { ...ordinaryStart.frame.result.thread, id: workNativeThreadId },
          };
          const workThreadResult = codexReplayThreadResult({
            nativeThreadId: workNativeThreadId,
            forkedFromId: null,
          });
          const readConfig = (id: number) =>
            step(id, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead);
          const transcript = makeCodexReplayTranscript({
            scenario,
            entries: [
              ...preamble,
              // Each sealed load reads the user's servers before and after it.
              ...readConfig(3),
              ...step(4, "thread/start", readOnlyLoad, workStart),
              ...readConfig(5),
              // Same seal again: no release.
              ...readConfig(6),
              ...step(
                7,
                "thread/resume",
                { threadId: workNativeThreadId, excludeTurns: true, ...readOnlyLoad },
                { thread: { id: workNativeThreadId, updatedAt: 1782622450 } },
              ),
              ...readConfig(8),
              ...step(
                9,
                "thread/memoryMode/set",
                { threadId: workNativeThreadId, mode: "disabled" },
                {},
              ),
              // The ordinary thread beside it keeps its ordinary load: no release.
              ...step(
                10,
                "config/read",
                { includeLayers: false, cwd: "/workspace" },
                seal.noConfig,
              ),
              ...step(11, "thread/resume", seal.ordinaryResume, seal.resumed),
              // A rollback loads an unloaded work thread with the work thread's own seal, not the
              // ordinary session's.
              ...step(
                12,
                "thread/read",
                { threadId: workNativeThreadId, includeTurns: false },
                {
                  thread: {
                    id: workNativeThreadId,
                    historyMode: "paginated",
                    status: { type: "notLoaded" },
                  },
                },
              ),
              ...readConfig(13),
              ...step(
                14,
                "thread/resume",
                { threadId: workNativeThreadId, excludeTurns: true, ...readOnlyLoad },
                workThreadResult,
              ),
              ...readConfig(15),
              ...step(
                16,
                "thread/turns/list",
                {
                  threadId: workNativeThreadId,
                  cursor: null,
                  limit: 2,
                  sortDirection: "desc",
                  itemsView: "summary",
                },
                {
                  data: [
                    { id: "native-turn-second", items: [], status: "completed", error: null },
                    { id: "native-turn-first", items: [], status: "completed", error: null },
                  ],
                  nextCursor: null,
                },
              ),
              ...step(
                17,
                "thread/revert",
                { threadId: workNativeThreadId, beforeTurnId: "native-turn-second" },
                workThreadResult,
              ),
              // So the next routine turn finds it already sealed: no release.
              ...readConfig(18),
              ...step(
                19,
                "thread/resume",
                { threadId: workNativeThreadId, excludeTurns: true, ...readOnlyLoad },
                { thread: { id: workNativeThreadId, updatedAt: 1782622450 } },
              ),
              ...readConfig(20),
              ...step(
                21,
                "thread/memoryMode/set",
                { threadId: workNativeThreadId, mode: "disabled" },
                {},
              ),
            ],
          });
          const loadParams: Array<unknown> = [];
          const harness = yield* makeCodexReplayHarness(transcript, undefined, (method, params) =>
            Effect.sync(() => {
              if (method === "thread/start" || method === "thread/resume") loadParams.push(params);
            }),
          );
          const workThread = yield* harness.runtime.ensureThread({
            threadId: workThreadId,
            modelSelection: CODEX_TEST_MODEL_SELECTION,
            runtimePolicy: readOnlyPolicy,
          });
          assert.equal(workThread.nativeThreadRef?.nativeId, workNativeThreadId);
          const turnOn = (
            providerThread: OrchestrationV2ProviderThread,
            runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
          ) =>
            Effect.gen(function* () {
              const turn = makeCodexTestTurnInput({
                threadId: providerThread.appThreadId ?? harness.threadId,
                providerThread,
                now: yield* DateTime.now,
                attemptId: RunAttemptId.make("read-only-seal-check"),
                text: "work",
              });
              return yield* harness.runtime.startTurn({ ...turn, runtimePolicy }).pipe(Effect.flip);
            });
          // A turn runs only on a thread loaded with its own run's seal.
          assert.equal(
            (yield* turnOn(workThread, CODEX_TEST_RUNTIME_POLICY))._tag,
            "ProviderAdapterSealRefusedError",
          );
          assert.equal(
            (yield* turnOn(harness.providerThread, readOnlyPolicy))._tag,
            "ProviderAdapterSealRefusedError",
          );
          yield* harness.runtime.resumeThread({
            providerThread: workThread,
            threadId: workThreadId,
            modelSelection: CODEX_TEST_MODEL_SELECTION,
            runtimePolicy: readOnlyPolicy,
          });
          yield* harness.runtime.resumeThread({
            providerThread: harness.providerThread,
            modelSelection: CODEX_TEST_MODEL_SELECTION,
            runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
          });
          const now = yield* DateTime.now;
          const [firstTurn, secondTurn] = [1, 2].map((ordinal) =>
            codexReplaySourceTurn({
              id: `provider-turn-${ordinal}`,
              ordinal,
              nativeId: ordinal === 1 ? "native-turn-first" : "native-turn-second",
              providerThreadId: workThread.id,
              now,
            }),
          ) as [OrchestrationV2ProviderTurn, OrchestrationV2ProviderTurn];
          yield* harness.runtime.rollbackThread({
            providerThread: workThread,
            target: {
              type: "provider_turn",
              checkpointId: CheckpointId.make("checkpoint-read-only-rollback"),
              appRunOrdinal: 1,
              providerTurn: firstTurn,
            },
            providerThreadTurns: [firstTurn, secondTurn],
            runtimePolicy: readOnlyPolicy,
          });
          yield* harness.runtime.resumeThread({
            providerThread: workThread,
            threadId: workThreadId,
            modelSelection: CODEX_TEST_MODEL_SELECTION,
            runtimePolicy: readOnlyPolicy,
          });

          // The user's servers are off; T3 Code's server stays whole, and its writes refuse the task.
          const t3Server = {
            url: "http://127.0.0.1:43123/mcp",
            tool_timeout_sec: 65 * 60,
            http_headers: { Authorization: "Bearer routine-token" },
          };
          for (const index of [1, 2, 4, 5]) {
            assert.deepEqual(
              (loadParams[index] as { config: { mcp_servers: unknown } }).config.mcp_servers,
              {
                ...seal.disabledUserServers,
                "t3-code": { ...t3Server, disabled_tools: ["t3_thread_wait", "delegate_task"] },
                "t3-code-direct": {
                  ...t3Server,
                  enabled_tools: ["t3_thread_wait", "delegate_task"],
                  omit_tools_from: ["code_mode", "deferred"],
                },
              },
            );
          }
          assert.notProperty((loadParams[3] as { config: object }).config, "mcp_servers");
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

  it.effect("allows task actions and thread reads in the read Home without approval", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const scenario = "codex-read-home-seal";
        const nativeThreadId = `native-${scenario}-thread`;
        const homeNativeThreadId = `native-${scenario}-home`;
        const homeThreadId = ThreadId.make(`thread-${scenario}-home`);
        const seal = codexHomeSealReplay(scenario, nativeThreadId);
        const { step, configRead, readOnlyLoad } = seal;
        yield* (yield* McpProviderSessions.McpProviderSessions).set({
          environmentId: EnvironmentId.make(`environment-${scenario}`),
          threadId: homeThreadId,
          providerSessionId: `provider-session-${scenario}`,
          providerInstanceId: ProviderInstanceId.make("codex"),
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer home-token",
          browserToolsAvailable: false,
        });
        const preamble = seal.onMeasuredVersion(
          codexReplayPreamble({
            nativeThreadId,
            nativeTurnId: "unused-turn",
            prompt: "unused-prompt",
          }).slice(0, 5),
        );
        const ordinaryStart = preamble[4] as { frame: { result: { thread: object } } };
        const homeStart = {
          ...ordinaryStart.frame.result,
          thread: { ...ordinaryStart.frame.result.thread, id: homeNativeThreadId },
        };
        const readConfig = (id: number) =>
          step(id, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead);
        const transcript = makeCodexReplayTranscript({
          scenario,
          entries: [
            ...preamble,
            ...readConfig(3),
            ...step(4, "thread/start", readOnlyLoad, homeStart),
            ...readConfig(5),
          ],
        });
        const loadParams: Array<unknown> = [];
        const harness = yield* makeCodexReplayHarness(transcript, undefined, (method, params) =>
          Effect.sync(() => {
            if (method === "thread/start") loadParams.push(params);
          }),
        );
        const homeThread = yield* harness.runtime.ensureThread({
          threadId: homeThreadId,
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimePolicy: { ...seal.readOnlyPolicy, nativeTools: "readOnlyT3Bot" },
        });
        // An ordinary turn is refused in the words of the seal the thread is held in.
        const turn = makeCodexTestTurnInput({
          threadId: homeThreadId,
          providerThread: homeThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("read-home-seal-check"),
          text: "edit the readme",
        });
        const refused = yield* harness.runtime
          .startTurn({ ...turn, runtimePolicy: CODEX_TEST_RUNTIME_POLICY })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "ProviderAdapterSealRefusedError");
        assert.include(refused.message, "This Bot's Home has read access");

        const t3Server = {
          url: "http://127.0.0.1:43123/mcp",
          tool_timeout_sec: 65 * 60,
          http_headers: { Authorization: "Bearer home-token" },
        };
        assert.deepEqual(
          (loadParams.at(-1) as { config: { mcp_servers: unknown } }).config.mcp_servers,
          {
            ...seal.disabledUserServers,
            "t3-code": {
              ...t3Server,
              disabled_tools: ["t3_thread_wait", "delegate_task"],
              tools: {
                t3_bot: { approval_mode: "approve" },
                t3_thread_read: { approval_mode: "approve" },
                schedule_task: { approval_mode: "approve" },
                delete_scheduled_task: { approval_mode: "approve" },
                run_scheduled_task_now: { approval_mode: "approve" },
              },
            },
            "t3-code-direct": {
              ...t3Server,
              enabled_tools: ["t3_thread_wait", "delegate_task"],
              omit_tools_from: ["code_mode", "deferred"],
            },
          },
        );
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

  it.effect("releases and refuses a sealed load a user MCP server joined while it loaded", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const scenario = "codex-seal-config-race";
        const nativeThreadId = `native-${scenario}-thread`;
        const workNativeThreadId = `native-${scenario}-work`;
        const seal = codexHomeSealReplay(scenario, nativeThreadId);
        const { step, configRead, readOnlyPolicy, readOnlyLoad, resumed } = seal;
        // Another writer adds a server after the seal read the config, before Codex loads it.
        const joined = {
          ...configRead,
          config: {
            mcp_servers: { ...configRead.config.mcp_servers, newly_added: { command: "added" } },
          },
        };
        const preamble = seal.onMeasuredVersion(
          codexReplayPreamble({
            nativeThreadId,
            nativeTurnId: "unused-turn",
            prompt: "unused-prompt",
          }).slice(0, 5),
        );
        const ordinaryStart = preamble[4] as { frame: { result: { thread: object } } };
        const workStart = {
          ...ordinaryStart.frame.result,
          thread: { ...ordinaryStart.frame.result.thread, id: workNativeThreadId },
        };
        const sealedResume = { threadId: nativeThreadId, excludeTurns: true, ...readOnlyLoad };
        const unsubscribe = (id: number, threadId: string) =>
          step(id, "thread/unsubscribe", { threadId }, { status: "unsubscribed" });
        const transcript = makeCodexReplayTranscript({
          scenario,
          entries: [
            ...preamble,
            // A fresh routine thread.
            ...step(3, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
            ...step(4, "thread/start", readOnlyLoad, workStart),
            ...step(5, "config/read", { includeLayers: false, cwd: "/workspace" }, joined),
            ...unsubscribe(6, workNativeThreadId),
            // An existing thread.
            ...unsubscribe(7, nativeThreadId),
            ...step(8, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
            ...step(9, "thread/resume", sealedResume, resumed),
            ...step(10, "config/read", { includeLayers: false, cwd: "/workspace" }, joined),
            ...unsubscribe(11, nativeThreadId),
            // The next sealed load names the new server too, and runs.
            ...unsubscribe(12, nativeThreadId),
            ...step(13, "config/read", { includeLayers: false, cwd: "/workspace" }, joined),
            ...step(14, "thread/resume", sealedResume, resumed),
            ...step(15, "config/read", { includeLayers: false, cwd: "/workspace" }, joined),
            ...step(
              16,
              "thread/memoryMode/set",
              { threadId: nativeThreadId, mode: "disabled" },
              {},
            ),
          ],
        });
        const loadParams: Array<unknown> = [];
        const harness = yield* makeCodexReplayHarness(transcript, undefined, (method, params) =>
          Effect.sync(() => {
            if (method === "thread/resume") loadParams.push(params);
          }),
        );
        const fresh = yield* Effect.flip(
          harness.runtime.ensureThread({
            threadId: ThreadId.make(`thread-${scenario}-work`),
            modelSelection: CODEX_TEST_MODEL_SELECTION,
            runtimePolicy: readOnlyPolicy,
          }),
        );
        assert.equal(fresh._tag, "ProviderAdapterSealRefusedError");
        const resume = harness.runtime.resumeThread({
          providerThread: harness.providerThread,
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimePolicy: readOnlyPolicy,
        });
        assert.equal((yield* Effect.flip(resume))._tag, "ProviderAdapterSealRefusedError");
        const turn = makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("config-race-check"),
          text: "work",
        });
        assert.equal(
          (yield* Effect.flip(
            harness.runtime.startTurn({ ...turn, runtimePolicy: readOnlyPolicy }),
          ))._tag,
          "ProviderAdapterSealRefusedError",
        );
        yield* resume;
        assert.deepEqual(
          (loadParams[1] as { config: { mcp_servers: Record<string, unknown> } }).config
            .mcp_servers["newly_added"],
          { command: "added", enabled: false },
        );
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
    { name: "version", userAgent: "codex_cli_rs/0.165.0", platform: "darwin", mcp: true },
    { name: "platform", userAgent: "codex_cli_rs/0.166.0", platform: "linux", mcp: true },
    { name: "unavailable", userAgent: "codex_cli_rs/0.166.0", platform: "darwin", mcp: false },
  ] as const)(
    "refuses a Home seal it cannot enforce: $name",
    ({ name, userAgent, platform, mcp }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const scenario = `codex-home-seal-refused-${name}`;
          const nativeThreadId = `native-${scenario}-thread`;
          if (mcp)
            yield* (yield* McpProviderSessions.McpProviderSessions).set({
              environmentId: EnvironmentId.make("environment-codex-home-seal"),
              threadId: ThreadId.make(`thread-${scenario}`),
              providerSessionId: `provider-session-${scenario}`,
              providerInstanceId: ProviderInstanceId.make("codex"),
              endpoint: "http://127.0.0.1:43123/mcp",
              authorizationHeader: "Bearer home-seal-token",
              browserToolsAvailable: false,
            });
          const transcript = makeCodexReplayTranscript({
            scenario,
            entries: codexReplayPreamble({
              nativeThreadId,
              nativeTurnId: "unused-turn",
              prompt: "unused-prompt",
            })
              .slice(0, 5)
              .map((entry) =>
                entry.type === "emit_inbound" && entry.label === "initialize"
                  ? {
                      ...entry,
                      frame: {
                        id: 1,
                        result: {
                          userAgent,
                          codexHome: "/tmp/codex-home",
                          platformFamily: "unix",
                          platformOs: "macos",
                        },
                      },
                    }
                  : entry,
              ),
          });
          const harness = yield* makeCodexReplayHarness(transcript);
          const sealed = { ...CODEX_TEST_RUNTIME_POLICY, nativeTools: "t3BotOnly" } as const;
          const reasonOf = (error: { readonly _tag: string }) =>
            error._tag === "ProviderAdapterSealRefusedError" && "reason" in error
              ? error.reason
              : error._tag;
          // Refused before anything reaches Codex: the transcript has no release or load.
          const refused = yield* harness.runtime
            .resumeThread({
              providerThread: harness.providerThread,
              modelSelection: CODEX_TEST_MODEL_SELECTION,
              runtimePolicy: sealed,
            })
            .pipe(Effect.flip, Effect.provideService(HostProcess.Platform, platform));
          assert.equal(reasonOf(refused), name);
          // A sealed run never starts a fresh native conversation instead.
          const fresh = yield* harness.runtime
            .ensureThread({
              threadId: harness.threadId,
              modelSelection: CODEX_TEST_MODEL_SELECTION,
              runtimePolicy: sealed,
            })
            .pipe(Effect.flip);
          assert.equal(reasonOf(fresh), "unavailable");
          // A No changes routine needs no T3 Code tools, but the same version and platform.
          if (name === "unavailable") return;
          const readOnly = { ...CODEX_TEST_RUNTIME_POLICY, nativeTools: "readOnly" } as const;
          for (const load of [
            harness.runtime.ensureThread({
              threadId: harness.threadId,
              modelSelection: CODEX_TEST_MODEL_SELECTION,
              runtimePolicy: readOnly,
            }),
            harness.runtime.resumeThread({
              providerThread: harness.providerThread,
              modelSelection: CODEX_TEST_MODEL_SELECTION,
              runtimePolicy: readOnly,
            }),
          ]) {
            const refusal = yield* load.pipe(
              Effect.flip,
              Effect.provideService(HostProcess.Platform, platform),
            );
            assert.equal(reasonOf(refusal), name);
            assert.equal(
              refusal.message,
              `This routine task is set to No changes, which its provider can't enforce here because ${name === "version" ? "this Codex version's tools have not been verified" : "it is only verified on macOS"}, so nothing ran. Start a new routine task once that is fixed, or ask the Bot directly.`,
            );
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
    "active-goal",
    "fresh-history",
    "accepted",
    "paused",
    "complete",
    "budgetLimited",
    "timeLimited",
    "missing-goal",
    "goal-read-error",
    "other-error",
    "wrong-code",
    "invalid-response",
    "transport-error",
    "fallback-rejected",
    "ordinary-empty",
    "cancelled-lookup",
    "stale-attempt",
    "accepted-notification",
    "completed-notification",
  ] as const)("bounds restart recovery for %s", (state) =>
    Effect.gen(function* () {
      const nativeThreadId = "restart-recovery-thread";
      const nativeTurnId = "restart-recovery-turn";
      const prompt = "Continue where you left off.";
      const emptyError = { code: -32603, message: "failed to submit turn input: EmptyInput" };
      const preamble = codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt });
      const params = {
        threadId: nativeThreadId,
        input: state === "fresh-history" ? [{ type: "text", text: prompt }] : [],
        cwd: "/workspace",
        model: "gpt-5.4",
        approvalPolicy: "never",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "dangerFullAccess" },
        summary: "auto",
        collaborationMode: { mode: "default", settings: { model: "gpt-5.4" } },
      };
      const exchange = (
        id: number,
        method: string,
        params: unknown,
        reply: { readonly result: unknown } | { readonly error: unknown },
      ): Array<CodexReplay.CodexAppServerReplayEntry> => [
        { type: "expect_outbound", label: method, frame: { id, method, params } },
        { type: "emit_inbound", label: method, frame: { id, ...reply } },
      ];
      const success = {
        result: { turn: makeCodexReplayTurn({ id: nativeTurnId, status: "inProgress" }) },
      };
      const goal = {
        threadId: nativeThreadId,
        objective: "Finish the work",
        status: "active",
        tokenBudget: null,
        tokensUsed: 10,
        timeUsedSeconds: 3,
        createdAt: 1782622440,
        updatedAt: 1782622450,
      };
      const completes = state === "completed-notification";
      const notifiesAcceptance = state === "accepted-notification" || completes;
      const acceptedNotifications: Array<CodexReplay.CodexAppServerReplayEntry> = [
        {
          type: "emit_inbound",
          label: "accepted before response",
          frame: {
            method: "turn/started",
            params: { threadId: nativeThreadId, turn: success.result.turn },
          },
        },
        ...(completes
          ? [
              {
                type: "emit_inbound" as const,
                label: "goal active",
                frame: {
                  method: "thread/goal/updated",
                  params: { threadId: nativeThreadId, turnId: nativeTurnId, goal },
                },
              },
              {
                type: "emit_inbound" as const,
                label: "accepted turn completed",
                frame: {
                  method: "turn/completed",
                  params: {
                    threadId: nativeThreadId,
                    turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                  },
                },
              },
              {
                type: "emit_inbound" as const,
                label: "goal accounted",
                frame: {
                  method: "thread/goal/updated",
                  params: {
                    threadId: nativeThreadId,
                    turnId: null,
                    goal: { ...goal, tokensUsed: 11 },
                  },
                },
              },
            ]
          : []),
      ];
      const successful =
        state === "fresh-history" || state === "accepted" || state === "active-goal";
      const readsGoal = ![
        "fresh-history",
        "accepted",
        "other-error",
        "wrong-code",
        "invalid-response",
        "transport-error",
        "ordinary-empty",
        "accepted-notification",
        "completed-notification",
      ].includes(state);
      const retries = state === "active-goal" || state === "fallback-rejected";
      const entries: Array<CodexReplay.CodexAppServerReplayEntry> = [
        ...preamble.slice(0, 5),
        ...exchange(
          3,
          "thread/resume",
          {
            threadId: nativeThreadId,
            excludeTurns: true,
            config: CodexAdapterV2.CODEX_THREAD_CONFIG,
          },
          { result: { thread: { id: nativeThreadId, updatedAt: 1782622450 } } },
        ),
      ];
      if (state !== "ordinary-empty") {
        entries.push({
          type: "expect_outbound",
          label: "first start",
          frame: { id: 4, method: "turn/start", params },
        });
        if (notifiesAcceptance) entries.push(...acceptedNotifications);
        if (state !== "transport-error")
          entries.push({
            type: "emit_inbound",
            label: "first start",
            frame: {
              id: 4,
              ...(state === "fresh-history" || state === "accepted"
                ? success
                : state === "invalid-response"
                  ? { result: {} }
                  : {
                      error:
                        state === "other-error"
                          ? { ...emptyError, message: "unrelated failure" }
                          : state === "wrong-code"
                            ? { ...emptyError, code: -32600 }
                            : emptyError,
                    }),
            },
          });
      }
      if (readsGoal) {
        const goalExchange = exchange(
          5,
          "thread/goal/get",
          { threadId: nativeThreadId },
          state === "goal-read-error"
            ? { error: { code: -32603, message: "lookup failed" } }
            : {
                result: {
                  goal:
                    state === "missing-goal"
                      ? null
                      : {
                          ...goal,
                          status: ["paused", "complete", "budgetLimited", "timeLimited"].includes(
                            state,
                          )
                            ? state
                            : "active",
                        },
                },
              },
        );
        entries.push(...goalExchange);
      }
      if (retries)
        entries.push(
          ...exchange(
            6,
            "turn/start",
            {
              ...params,
              input: [{ type: "text", text: prompt }],
            },
            state === "fallback-rejected" ? { error: emptyError } : success,
          ),
        );
      const transcript = makeCodexReplayTranscript({ scenario: `restart-${state}`, entries });
      const registered = yield* Deferred.make<void>();
      const completed = yield* Deferred.make<void>();
      const lookupStarted = yield* Deferred.make<void>();
      const releaseLookup = yield* Deferred.make<void>();
      const requests: Array<string> = [];
      // A thread's first turn on a connection also names it and reads config.
      const recoveryRequests = () =>
        requests
          .slice(requests.indexOf("thread/resume") + 1)
          .filter((method) => method !== "config/read" && method !== "thread/name/set");
      const harness = yield* makeCodexReplayHarness(
        transcript,
        (event) =>
          event.type === "provider_turn.updated"
            ? Deferred.succeed(registered, undefined)
            : event.type === "provider_thread.updated" &&
                event.providerThread.goal?.tokensUsed === 11
              ? Deferred.succeed(completed, undefined)
              : Effect.void,
        (method) =>
          Effect.gen(function* () {
            requests.push(method);
            if (state === "transport-error" && method === "turn/start")
              return yield* new CodexError.CodexAppServerTransportError({
                operation: "write-output-stream",
                cause: new Error("connection lost"),
              });
            if (state === "cancelled-lookup" && method === "thread/goal/get") {
              yield* Deferred.succeed(lookupStarted, undefined);
              yield* Deferred.await(releaseLookup);
            }
          }),
        undefined,
        (entry) => {
          if (state === "completed-notification" && entry.label === "first start")
            return Deferred.await(completed);
          return state === "accepted-notification" && entry.label === "first start"
            ? Deferred.await(registered)
            : Effect.void;
        },
      );
      const resumed = yield* harness.runtime.resumeThread({
        providerThread: harness.providerThread,
        modelSelection: CODEX_TEST_MODEL_SELECTION,
        runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
      });
      const turnInput = {
        ...makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: resumed,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("restart-attempt"),
          text: state === "ordinary-empty" ? "" : prompt,
        }),
        shouldStartProviderTurn: () => Effect.succeed(state !== "stale-attempt"),
        nativeThreadHasTurns: state !== "fresh-history",
        ...(state === "ordinary-empty"
          ? {}
          : { restartContinuationOfRunId: RunId.make("prior-run") }),
      };
      const started = yield* harness.runtime.startTurn(turnInput).pipe(Effect.forkChild);
      if (state === "cancelled-lookup") {
        yield* Deferred.await(lookupStarted);
        yield* Fiber.interrupt(started);
        yield* Deferred.succeed(releaseLookup, undefined);
        assert.deepEqual(recoveryRequests(), ["turn/start", "thread/goal/get"]);
        assert.isEmpty(harness.events.filter((event) => event.type === "provider_turn.updated"));
        return;
      }
      const result = yield* Fiber.join(started).pipe(Effect.result);
      assert.equal(result._tag, successful ? "Success" : "Failure", JSON.stringify(result));
      if (successful || notifiesAcceptance) {
        yield* Deferred.await(registered);
        const turns = harness.events.filter((event) => event.type === "provider_turn.updated");
        assert.lengthOf(turns, 1);
        assert.equal(turns[0]?.providerTurn.runAttemptId, turnInput.attemptId);
        assert.equal(turns[0]?.providerTurn.providerThreadId, resumed.id);
        assert.equal(turns[0]?.providerTurn.nodeId, turnInput.rootNodeId);
      } else {
        assert.isEmpty(harness.events.filter((event) => event.type === "provider_turn.updated"));
      }
      if (result._tag === "Failure") {
        if (state === "other-error")
          assert.nestedPropertyVal(result.failure, "cause.errorMessage", "unrelated failure");
        if (state === "wrong-code") assert.nestedPropertyVal(result.failure, "cause.code", -32600);
        if (state === "invalid-response")
          assert.nestedPropertyVal(result.failure, "cause.operation", "decode-payload");
        if (state === "transport-error")
          assert.nestedPropertyVal(result.failure, "cause._tag", "CodexAppServerTransportError");
      }
      assert.deepEqual(
        recoveryRequests(),
        state === "ordinary-empty"
          ? []
          : [
              "turn/start",
              ...(readsGoal ? ["thread/goal/get"] : []),
              ...(retries ? ["turn/start"] : []),
            ],
      );
      if (result._tag === "Failure" && (readsGoal || notifiesAcceptance)) {
        assert.nestedPropertyVal(result.failure, "cause.errorMessage", emptyError.message);
      }
    }).pipe(
      Effect.scoped,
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

  const MCP_APP_RESOURCE = "ui://weather/dashboard";

  const MCP_APP_HTML = "<!doctype html><html><body><p>Weather</p><script>1</script></body></html>";

  it.effect(
    "loads an unloaded Bot thread for an MCP App request with only its grants, or refuses it",
    () =>
      Effect.gen(function* () {
        const delivery = yield* makeDelivery;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const scenario = "mcp-app-bot-thread-recovery";
            const nativeThreadId = `native-${scenario}`;
            const seal = codexHomeSealReplay(scenario, nativeThreadId);
            const { step, resumed, configRead, listed, botLoadStatuses } = seal;
            yield* seal.setMcpSession;
            const grantedStatuses = Object.fromEntries(
              [privateMail, workMail, MAC_CALENDAR_CONNECTION_ID].map((id) => [
                `t3c-${id}`,
                "connected",
              ]),
            );
            const read = (id: number, result: unknown) =>
              step(
                id,
                "mcpServer/resource/read",
                { threadId: nativeThreadId, server: "weather", uri: MCP_APP_RESOURCE },
                result,
              );
            const unloaded = (id: number): Array<CodexReplay.CodexAppServerReplayEntry> => [
              {
                type: "expect_outbound",
                label: `mcpServer/resource/read ${id}`,
                frame: {
                  id,
                  method: "mcpServer/resource/read",
                  params: { threadId: nativeThreadId, server: "weather", uri: MCP_APP_RESOURCE },
                },
              },
              {
                type: "emit_inbound",
                label: `thread not found ${id}`,
                frame: {
                  id,
                  error: { code: -32600, message: `thread not found: ${nativeThreadId}` },
                },
              },
            ];
            const resourceResult = { contents: [{ uri: MCP_APP_RESOURCE, text: MCP_APP_HTML }] };
            const grantResume = {
              threadId: nativeThreadId,
              excludeTurns: true,
              config: {
                ...CodexAdapterV2.CODEX_THREAD_CONFIG,
                "features.memories": false,
                "memories.use_memories": false,
                "memories.generate_memories": false,
                "features.apps": false,
                "features.plugins": false,
                "features.remote_plugin": false,
                "features.skill_mcp_dependency_install": false,
              },
            };
            const transcript = makeCodexReplayTranscript({
              scenario,
              entries: [
                ...seal.onMeasuredVersion(
                  codexReplayPreamble({
                    nativeThreadId,
                    nativeTurnId: "unused-turn",
                    prompt: "unused-prompt",
                  }).slice(0, 5),
                ),
                // No load is recorded, which counts as ordinary, so the thread is loaded as a Bot
                // turn loads it before the request: released, the user's servers read and turned
                // off, the grants loaded, and what Codex loaded checked.
                ...step(
                  3,
                  "thread/unsubscribe",
                  { threadId: nativeThreadId },
                  { status: "notLoaded" },
                ),
                ...step(4, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
                ...step(5, "thread/resume", grantResume, resumed),
                ...listed(6, nativeThreadId, { ...botLoadStatuses, ...grantedStatuses }),
                ...read(7, resourceResult),
                // Unloaded again, and this time Codex loads a server the Bot wasn't granted.
                ...unloaded(8),
                ...step(9, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
                ...step(10, "thread/resume", grantResume, resumed),
                ...listed(11, nativeThreadId, {
                  ...botLoadStatuses,
                  ...grantedStatuses,
                  leak: "connected",
                }),
                ...step(
                  12,
                  "thread/unsubscribe",
                  { threadId: nativeThreadId },
                  { status: "unsubscribed" },
                ),
                // An unverified thread is reloaded before any request reaches it. Here the check
                // itself fails, which leaves the thread loaded and unverified.
                ...step(
                  13,
                  "thread/unsubscribe",
                  { threadId: nativeThreadId },
                  { status: "notLoaded" },
                ),
                ...step(14, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
                ...step(15, "thread/resume", grantResume, resumed),
                {
                  type: "expect_outbound",
                  label: "mcpServerStatus/list 16",
                  frame: {
                    id: 16,
                    method: "mcpServerStatus/list",
                    params: { threadId: nativeThreadId, detail: "toolsAndAuthOnly" },
                  },
                },
                {
                  type: "emit_inbound",
                  label: "status list fails",
                  frame: { id: 16, error: { code: -32603, message: "status unavailable" } },
                },
                ...step(
                  17,
                  "thread/unsubscribe",
                  { threadId: nativeThreadId },
                  { status: "unsubscribed" },
                ),
                ...step(18, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
                ...step(19, "thread/resume", grantResume, resumed),
                ...listed(20, nativeThreadId, { ...botLoadStatuses, ...grantedStatuses }),
                ...read(21, resourceResult),
                // A request stopped while its reload resumes the thread leaves it unchecked.
                ...unloaded(22),
                ...step(23, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
                ...step(24, "thread/resume", grantResume, resumed),
                ...step(
                  25,
                  "thread/unsubscribe",
                  { threadId: nativeThreadId },
                  { status: "unsubscribed" },
                ),
                ...step(26, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
                ...step(27, "thread/resume", grantResume, resumed),
                ...listed(28, nativeThreadId, { ...botLoadStatuses, ...grantedStatuses }),
                ...read(29, resourceResult),
                // A turn arriving during an app request's reload waits for its check.
                ...unloaded(30),
                ...step(31, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
                ...step(32, "thread/resume", grantResume, resumed),
                ...listed(33, nativeThreadId, { ...botLoadStatuses, ...grantedStatuses }),
                ...read(34, resourceResult),
                ...step(35, "thread/goal/get", { threadId: nativeThreadId }, { goal: null }),
                // A grant removed since the load releases the loaded thread and loads it without it.
                ...step(
                  36,
                  "thread/unsubscribe",
                  { threadId: nativeThreadId },
                  { status: "unsubscribed" },
                ),
                ...step(37, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
                ...step(38, "thread/resume", grantResume, resumed),
                ...listed(39, nativeThreadId, {
                  ...botLoadStatuses,
                  [`t3c-${privateMail}`]: "connected",
                  [`t3c-${workMail}`]: "connected",
                }),
                ...read(40, resourceResult),
                // The same policy again goes straight to Codex.
                ...read(41, resourceResult),
                // A grant added back reloads the thread with it.
                ...step(
                  42,
                  "thread/unsubscribe",
                  { threadId: nativeThreadId },
                  { status: "unsubscribed" },
                ),
                ...step(43, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
                ...step(44, "thread/resume", grantResume, resumed),
                ...listed(45, nativeThreadId, { ...botLoadStatuses, ...grantedStatuses }),
                ...read(46, resourceResult),
              ],
            });
            const heldResume = yield* Deferred.make<void>();
            const releaseHeldResume = yield* Deferred.make<void>();
            const interruptedResume = yield* Deferred.make<void>();
            const releaseResume = yield* Deferred.make<void>();
            const resumeParams: Array<{ config: { mcp_servers?: Record<string, unknown> } }> = [];
            const harness = yield* makeCodexReplayHarness(
              transcript,
              undefined,
              (method, params) =>
                Effect.sync(() => {
                  if (method === "thread/resume") resumeParams.push(params as never);
                }),
              undefined,
              (entry) =>
                entry.label === "thread/resume 24"
                  ? Deferred.succeed(interruptedResume, undefined).pipe(
                      Effect.andThen(Deferred.await(releaseResume)),
                    )
                  : entry.label === "thread/resume 32"
                    ? Deferred.succeed(heldResume, undefined).pipe(
                        Effect.andThen(Deferred.await(releaseHeldResume)),
                      )
                    : Effect.void,
            );
            const mcpApps = harness.runtime.mcpApps;
            assert.ok(mcpApps, "Codex runtime should expose MCP apps");
            const botPolicy = {
              ...CODEX_TEST_RUNTIME_POLICY,
              nativeMemory: "disabled",
              mcpConnections: [privateMail, workMail, MAC_CALENDAR_CONNECTION_ID],
            } as const;
            const readResource = mcpApps.readResource({
              providerThread: harness.providerThread,
              runtimePolicy: botPolicy,
              server: "weather",
              uri: MCP_APP_RESOURCE,
            });

            assert.deepEqual(yield* readResource, resourceResult);
            assert.hasAllKeys(resumeParams[0]!.config.mcp_servers ?? {}, [
              ...Object.keys(seal.disabledUserServers),
              ...Object.keys(grantedStatuses),
              "t3-code",
              "t3-code-direct",
            ]);
            assert.deepEqual(
              Object.fromEntries(
                Object.entries(resumeParams[0]!.config.mcp_servers ?? {}).filter(
                  ([name]) => name in seal.disabledUserServers,
                ),
              ),
              seal.disabledUserServers,
            );
            const refused = yield* readResource.pipe(Effect.flip);
            assert.include(refused.message, 'Codex loaded the MCP server "leak"');
            assert.equal(
              (yield* readResource.pipe(Effect.flip))._tag,
              "ProviderAdapterMcpConnectionsRefusedError",
            );
            assert.deepEqual(yield* readResource, resourceResult);
            const stopped = yield* readResource.pipe(Effect.forkChild);
            yield* Deferred.await(interruptedResume);
            yield* Fiber.interrupt(stopped);
            yield* Deferred.succeed(releaseResume, undefined);
            assert.deepEqual(yield* readResource, resourceResult);
            const reloading = yield* readResource.pipe(Effect.forkChild);
            yield* Deferred.await(heldResume);
            const turn = yield* harness.runtime
              .startTurn({
                ...makeCodexTestTurnInput({
                  threadId: harness.threadId,
                  providerThread: harness.providerThread,
                  now: yield* DateTime.now,
                  attemptId: RunAttemptId.make("goal-during-app-reload"),
                  text: "/goal",
                }),
                runtimePolicy: botPolicy,
              })
              .pipe(Effect.forkChild({ startImmediately: true }));
            yield* Deferred.succeed(releaseHeldResume, undefined);
            assert.deepEqual(yield* Fiber.join(reloading), resourceResult);
            yield* Fiber.join(turn);
            yield* delivery.set(Effect.succeed(grantedLoad("calendar-removed", false)));
            const withoutCalendar = mcpApps.readResource({
              providerThread: harness.providerThread,
              runtimePolicy: { ...botPolicy, mcpConnections: [privateMail, workMail] },
              server: "weather",
              uri: MCP_APP_RESOURCE,
            });
            assert.deepEqual(yield* withoutCalendar, resourceResult);
            assert.notProperty(
              resumeParams.at(-1)!.config.mcp_servers ?? {},
              `t3c-${MAC_CALENDAR_CONNECTION_ID}`,
            );
            assert.deepEqual(yield* withoutCalendar, resourceResult);
            yield* delivery.set(Effect.succeed(grantedLoad("token-1")));
            assert.deepEqual(yield* readResource, resourceResult);
            assert.property(
              resumeParams.at(-1)!.config.mcp_servers ?? {},
              `t3c-${MAC_CALENDAR_CONNECTION_ID}`,
            );
          }).pipe(
            Effect.provideService(HostProcess.Platform, "darwin"),
            Effect.provide(
              Layer.mergeAll(
                IdAllocator.layer,
                McpProviderSessions.layer,
                NodeServices.layer,
                NodeCrypto.layer,
                delivery.layer,
              ),
            ),
          ),
        );
      }),
  );

  const mcpAppReloadProbe = (scenario: string) => {
    const nativeThreadId = `native-${scenario}`;
    const nativeTurnId = `turn-${scenario}`;
    const prompt = "Keep this turn active";
    const server = `t3c-${workMail}`;
    const seal = codexHomeSealReplay(scenario, nativeThreadId);
    const { step, resumed, configRead, listed, botLoadStatuses } = seal;
    const preamble = seal.onMeasuredVersion(
      codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt }),
    );
    const runtimePolicy = {
      ...CODEX_TEST_RUNTIME_POLICY,
      nativeMemory: "disabled",
      mcpConnections: [privateMail, workMail, MAC_CALENDAR_CONNECTION_ID],
    } as const;
    const resource = { contents: [{ uri: MCP_APP_RESOURCE, text: MCP_APP_HTML }] };
    const reload = (id: number, initial = false) => [
      ...step(
        id,
        "thread/unsubscribe",
        { threadId: nativeThreadId },
        { status: initial ? "notLoaded" : "unsubscribed" },
      ),
      ...step(id + 1, "config/read", { includeLayers: false, cwd: "/workspace" }, configRead),
      ...step(
        id + 2,
        "thread/resume",
        {
          threadId: nativeThreadId,
          excludeTurns: true,
          config: {
            ...CodexAdapterV2.CODEX_THREAD_CONFIG,
            "features.memories": false,
            "memories.use_memories": false,
            "memories.generate_memories": false,
            "features.apps": false,
            "features.plugins": false,
            "features.remote_plugin": false,
            "features.skill_mcp_dependency_install": false,
          },
        },
        resumed,
      ),
      ...listed(id + 3, nativeThreadId, {
        ...botLoadStatuses,
        [`t3c-${privateMail}`]: "connected",
        [`t3c-${workMail}`]: "connected",
        [`t3c-${MAC_CALENDAR_CONNECTION_ID}`]: "connected",
      }),
    ];
    const read = (id: number) =>
      step(
        id,
        "mcpServer/resource/read",
        { threadId: nativeThreadId, server, uri: MCP_APP_RESOURCE },
        resource,
      );
    const setup = (
      entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>,
      onRequest?: Parameters<typeof makeCodexReplayHarness>[2],
    ) =>
      Effect.gen(function* () {
        yield* seal.setMcpSession;
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario,
            entries: [...preamble.slice(0, 5), ...reload(3, true), ...read(7), ...entries],
          }),
          undefined,
          onRequest,
        );
        const { mcpApps } = harness.runtime;
        assert.ok(mcpApps);
        const readResource = mcpApps.readResource({
          providerThread: harness.providerThread,
          runtimePolicy,
          server,
          uri: MCP_APP_RESOURCE,
        });
        assert.deepEqual(yield* readResource, resource);
        return { ...harness, readResource };
      });
    return { setup, read, reload, runtimePolicy, resource, prompt, preamble, nativeThreadId, seal };
  };

  const withMcpAppReloadProbe = <A, E>(
    run: (
      delivery: Effect.Success<typeof makeDelivery>,
    ) => Effect.Effect<
      A,
      E,
      Effect.Services<ReturnType<ReturnType<typeof mcpAppReloadProbe>["setup"]>>
    >,
  ) =>
    Effect.gen(function* () {
      const delivery = yield* makeDelivery;
      yield* run(delivery).pipe(
        Effect.scoped,
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provide(
          Layer.mergeAll(
            IdAllocator.layer,
            McpProviderSessions.layer,
            NodeServices.layer,
            NodeCrypto.layer,
            delivery.layer,
          ),
        ),
      );
    });

  it.effect("loads an unloaded Bot thread with only its grants before an MCP sign-in", () =>
    withMcpAppReloadProbe(() =>
      Effect.gen(function* () {
        const scenario = "mcp-sign-in-bot-thread";
        const probe = mcpAppReloadProbe(scenario);
        const server = `t3c-${workMail}`;
        yield* probe.seal.setMcpSession;
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario,
            entries: [
              ...probe.preamble.slice(0, 5),
              // Never loaded in this process: released, then loaded as its Bot's turn loads it.
              ...probe.reload(3, true),
              ...probe.seal.step(
                7,
                "mcpServerStatus/list",
                { serverName: server, threadId: probe.nativeThreadId, detail: "toolsAndAuthOnly" },
                {
                  data: [
                    {
                      name: server,
                      runtimeStatus: "connected",
                      authStatus: "oAuth",
                      tools: {},
                      resources: [],
                      resourceTemplates: [],
                    },
                  ],
                },
              ),
            ],
          }),
        );
        const { mcpSignIn } = harness.runtime;
        assert.ok(mcpSignIn);
        assert.deepEqual(
          yield* mcpSignIn.start({
            providerThread: harness.providerThread,
            runtimePolicy: probe.runtimePolicy,
            server,
          }),
          { authorizationUrl: null },
        );
      }),
    ),
  );

  it.effect("shares the reload between concurrent MCP App reads after a credential rotation", () =>
    withMcpAppReloadProbe((delivery) =>
      Effect.gen(function* () {
        const probe = mcpAppReloadProbe("mcp-app-concurrent-reload");
        const methods: string[] = [];
        const { readResource } = yield* probe.setup(
          [...probe.reload(8), ...probe.read(12), ...probe.read(13)],
          (method) =>
            Effect.sync(() => {
              methods.push(method);
            }),
        );
        methods.length = 0;

        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        yield* delivery.set(
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(grantedLoad("token-2")),
          ),
        );

        const first = yield* readResource.pipe(Effect.exit, Effect.forkChild);
        yield* Deferred.await(entered);
        const second = yield* readResource.pipe(
          Effect.exit,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.succeed(release, undefined);
        const firstResult = yield* Fiber.join(first);
        const secondResult = yield* Fiber.join(second);

        assert.deepEqual(
          methods.filter((method) => method !== "mcpServer/resource/read"),
          ["thread/unsubscribe", "config/read", "thread/resume", "mcpServerStatus/list"],
        );
        assert.deepEqual(firstResult, Exit.succeed(probe.resource));
        assert.deepEqual(secondResult, Exit.succeed(probe.resource));
      }),
    ),
  );

  it.effect("does not release a thread with an active turn for an MCP App reload", () =>
    withMcpAppReloadProbe((delivery) =>
      Effect.gen(function* () {
        const probe = mcpAppReloadProbe("mcp-app-reload-active-turn");
        const methods: string[] = [];
        const turnParams = yield* CodexAdapterV2.buildCodexTurnStartParams({
          nativeThreadId: probe.nativeThreadId,
          codexInput: [{ type: "text", text: probe.prompt }],
          runtimePolicy: probe.runtimePolicy,
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          hasT3Mcp: true,
          browserToolsAvailable: false,
          applicationInstructions: McpConnectionDelivery.grantedConnectionsInstructions(
            grantedLoad("token-1").connections,
            "codex",
          )!,
        });
        const harness = yield* probe.setup(
          [
            {
              type: "expect_outbound",
              label: "start the synthetic active turn",
              frame: { id: 8, method: "turn/start", params: turnParams },
            },
            withReplayRequestId(probe.preamble[6]!, 8),
            ...probe.preamble.slice(7),
          ],
          (method) =>
            Effect.sync(() => {
              methods.push(method);
            }),
        );
        yield* harness.runtime.startTurn({
          ...makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("mcp-app-active-turn"),
            text: probe.prompt,
          }),
          runtimePolicy: probe.runtimePolicy,
        });

        methods.length = 0;
        yield* delivery.set(Effect.succeed(grantedLoad("token-2")));
        const refused = yield* harness.readResource.pipe(Effect.flip);
        assert.notInclude(methods, "thread/unsubscribe");
        assert.include(refused.message, "changed while a turn is still running");
      }),
    ),
  );

  const RESUME_SCENARIO = "codex-resume-subagent";

  const RESUME_NATIVE_THREAD = "native-codex-resume-thread";

  const RESUME_NATIVE_TURN = "native-codex-resume-root-turn";

  const RESUME_CHILD_THREAD = "native-codex-resume-child-thread";

  const RESUME_CHILD_TURN_1 = "native-codex-resume-child-turn-1";

  const RESUME_CHILD_TURN_2 = "native-codex-resume-child-turn-2";

  const RESUME_PROMPT = "Spawn a sub-agent, nudge it, and reply NUDGED.";

  const childAgentMessage = (input: {
    readonly id: string;
    readonly text: string;
    readonly turnId: string;
    readonly completedAtMs: number;
    readonly afterMs?: number;
    readonly omitPhase?: boolean;
  }): CodexReplay.CodexAppServerReplayEntry => ({
    type: "emit_inbound",
    label: `item/completed/${input.id}`,
    ...(input.afterMs === undefined ? {} : { afterMs: input.afterMs }),
    frame: {
      method: "item/completed",
      params: {
        item: {
          type: "agentMessage",
          id: input.id,
          text: input.text,
          ...(input.omitPhase ? {} : { phase: "final_answer" as const }),
          memoryCitation: null,
        },
        threadId: RESUME_CHILD_THREAD,
        turnId: input.turnId,
        completedAtMs: input.completedAtMs,
      },
    },
  });

  const childTurnStarted = (
    turnId: string,
    afterMs?: number,
  ): CodexReplay.CodexAppServerReplayEntry => ({
    type: "emit_inbound",
    label: `turn/started/${turnId}`,
    ...(afterMs === undefined ? {} : { afterMs }),
    frame: {
      method: "turn/started",
      params: {
        threadId: RESUME_CHILD_THREAD,
        turn: {
          ...makeCodexReplayTurn({ id: turnId, status: "inProgress" }),
          startedAt: turnId === RESUME_CHILD_TURN_2 ? 1782622470 : 1782622440,
        },
      },
    },
  });

  const childTurnCompleted = (
    turnId: string,
    afterMs?: number,
  ): CodexReplay.CodexAppServerReplayEntry => ({
    type: "emit_inbound",
    label: `turn/completed/${turnId}`,
    ...(afterMs === undefined ? {} : { afterMs }),
    frame: {
      method: "turn/completed",
      params: {
        threadId: RESUME_CHILD_THREAD,
        turn: makeCodexReplayTurn({ id: turnId, status: "completed" }),
      },
    },
  });

  const resumeSubagentTranscript = makeCodexReplayTranscript({
    scenario: RESUME_SCENARIO,
    entries: [
      ...codexReplayPreamble({
        nativeThreadId: RESUME_NATIVE_THREAD,
        nativeTurnId: RESUME_NATIVE_TURN,
        prompt: RESUME_PROMPT,
      }),
      {
        type: "emit_inbound",
        label: "item/completed/subAgentActivity-started",
        frame: {
          method: "item/completed",
          params: {
            item: {
              type: "subAgentActivity",
              id: "call-codex-resume-spawn",
              kind: "started",
              agentThreadId: RESUME_CHILD_THREAD,
              agentPath: "/root/resume_agent",
            },
            threadId: RESUME_NATIVE_THREAD,
            turnId: RESUME_NATIVE_TURN,
            completedAtMs: 1782622441000,
          },
        },
      },
      childTurnStarted(RESUME_CHILD_TURN_1),
      childAgentMessage({
        id: "child-first-answer",
        text: "CODEX_FIRST_DONE",
        turnId: RESUME_CHILD_TURN_1,
        completedAtMs: 1782622442000,
      }),
      childAgentMessage({
        id: "child-first-answer-empty",
        text: "",
        turnId: RESUME_CHILD_TURN_1,
        completedAtMs: 1782622442001,
        omitPhase: true,
      }),
      childAgentMessage({
        id: "child-first-answer-duplicate",
        text: "CODEX_FIRST_DONE",
        turnId: RESUME_CHILD_TURN_1,
        completedAtMs: 1782622442002,
      }),
      childTurnCompleted(RESUME_CHILD_TURN_1, 100),
      {
        type: "emit_inbound",
        label: "item/completed/root-answer",
        frame: {
          method: "item/completed",
          params: {
            item: {
              type: "agentMessage",
              id: "root-answer-resume",
              text: "NUDGED",
              phase: "final_answer",
              memoryCitation: null,
            },
            threadId: RESUME_NATIVE_THREAD,
            turnId: RESUME_NATIVE_TURN,
            completedAtMs: 1782622443000,
          },
        },
      },
      {
        type: "emit_inbound",
        label: "turn/completed/root",
        frame: {
          method: "turn/completed",
          params: {
            threadId: RESUME_NATIVE_THREAD,
            turn: makeCodexReplayTurn({ id: RESUME_NATIVE_TURN, status: "completed" }),
          },
        },
      },
      childTurnStarted(RESUME_CHILD_TURN_2, 30_000),
      childAgentMessage({
        id: "child-resume-answer",
        text: "CODEX_RESUME_DONE",
        turnId: RESUME_CHILD_TURN_2,
        completedAtMs: 1782622480000,
        afterMs: 30_000,
      }),
      childTurnCompleted(RESUME_CHILD_TURN_2),
    ],
  });

  const lateChildPrefix = () => {
    const entries = resumeSubagentTranscript.entries;
    const labelIndex = (label: string) =>
      entries.findIndex((entry) => entry.type === "emit_inbound" && entry.label === label);
    const rootCompleted = labelIndex("turn/completed/root");
    return {
      spawned: entries.slice(0, labelIndex(`turn/started/${RESUME_CHILD_TURN_1}`) + 1),
      rootFinished: entries.slice(rootCompleted - 1, rootCompleted + 1),
    };
  };

  it.effect.each([
    ["live", "seal"],
    ["finished", "seal"],
    ["live", "grants"],
    ["finished", "grants"],
  ] as const)(
    "refuses a Home seal or grant change only while the Home's native child is live: %s, %s",
    ([child, change]) =>
      Effect.scoped(
        Effect.gen(function* () {
          const scenario = `codex-home-${change}-children-${child}`;
          const seal = codexHomeSealReplay(scenario, RESUME_NATIVE_THREAD);
          const { step } = seal;
          const { spawned, rootFinished } = lateChildPrefix();
          const grantResume = {
            threadId: RESUME_NATIVE_THREAD,
            excludeTurns: true,
            config: {
              ...CodexAdapterV2.CODEX_THREAD_CONFIG,
              "features.memories": false,
              "memories.use_memories": false,
              "memories.generate_memories": false,
              "features.apps": false,
              "features.plugins": false,
              "features.remote_plugin": false,
              "features.skill_mcp_dependency_install": false,
            },
          };
          const resumeParams: Array<{ config: { mcp_servers?: Record<string, unknown> } }> = [];
          // A live child's transcript ends with the ordinary turn: its refusal reaches Codex with nothing.
          const harness = yield* makeCodexReplayHarness(
            makeCodexReplayTranscript({
              scenario,
              entries: seal.onMeasuredVersion(
                child === "live"
                  ? [...spawned, ...rootFinished]
                  : [
                      ...spawned,
                      childTurnCompleted(RESUME_CHILD_TURN_1),
                      ...rootFinished,
                      // Still loaded, a finished child could be woken by the sealed turn.
                      ...step(
                        4,
                        "thread/loaded/list",
                        {},
                        { data: [RESUME_NATIVE_THREAD, RESUME_CHILD_THREAD] },
                      ),
                      ...step(5, "thread/archive", { threadId: RESUME_CHILD_THREAD }, {}),
                      ...step(
                        6,
                        "thread/unsubscribe",
                        { threadId: RESUME_NATIVE_THREAD },
                        { status: "unsubscribed" },
                      ),
                      ...step(
                        7,
                        "config/read",
                        { includeLayers: false, cwd: "/workspace" },
                        seal.configRead,
                      ),
                      ...step(
                        8,
                        "thread/resume",
                        change === "seal" ? seal.sealedResume : grantResume,
                        seal.resumed,
                      ),
                      ...(change === "seal"
                        ? step(
                            9,
                            "config/read",
                            { includeLayers: false, cwd: "/workspace" },
                            seal.configRead,
                          )
                        : seal.listed(9, RESUME_NATIVE_THREAD, {
                            ...seal.botLoadStatuses,
                            [`t3c-${privateMail}`]: "connected",
                          })),
                      ...step(
                        10,
                        "thread/memoryMode/set",
                        { threadId: RESUME_NATIVE_THREAD, mode: "disabled" },
                        {},
                      ),
                    ],
              ),
            }),
            undefined,
            (method, params) =>
              Effect.sync(() => {
                if (method === "thread/resume") resumeParams.push(params as never);
              }),
          );
          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("seal-children-ordinary"),
              text: RESUME_PROMPT,
            }),
          );
          yield* harness.awaitTerminal(1);
          yield* seal.setMcpSession;
          const changed = yield* harness.runtime
            .resumeThread({
              providerThread: harness.providerThread,
              modelSelection: CODEX_TEST_MODEL_SELECTION,
              runtimePolicy:
                change === "seal"
                  ? seal.sealedPolicy
                  : {
                      ...CODEX_TEST_RUNTIME_POLICY,
                      nativeMemory: "disabled",
                      mcpConnections: [privateMail],
                    },
            })
            .pipe(Effect.result);
          assert.equal(
            changed._tag === "Success"
              ? "loaded"
              : changed.failure._tag === "ProviderAdapterSealRefusedError" ||
                  changed.failure._tag === "ProviderAdapterMcpConnectionsRefusedError"
                ? changed.failure.reason
                : changed.failure._tag,
            child === "live" ? "children" : "loaded",
          );
          // The archived child is reopened by its caller's resume_agent under this new load.
          if (change === "grants" && child === "finished") {
            assert.deepEqual(
              Object.keys(resumeParams.at(-1)?.config.mcp_servers ?? {}).filter((name) =>
                name.startsWith("t3c-"),
              ),
              [`t3c-${privateMail}`],
            );
          }
        }).pipe(
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              McpProviderSessions.layer,
              NodeServices.layer,
              NodeCrypto.layer,
              Layer.succeed(McpConnectionDelivery.McpConnectionDelivery, {
                resolve: () =>
                  Effect.succeed({
                    ...grantedLoad("token-1"),
                    connections: grantedLoad("token-1").connections.slice(0, 1),
                  }),
                markRefused: () => Effect.void,
              }),
            ),
          ),
        ),
      ),
  );

  // The child finishes before its interrupt lands, so only the interrupt makes it "stopped".
  it.effect.each([
    { stop: "confirmed", order: ["child interrupted", "root completed"] },
    { stop: "refused", order: ["root failed"] },
  ] as const)(
    "a sealed run settles only once its native child's stop is $stop, and the child stays sealed",
    ({ stop, order: expectedOrder }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const scenario = `codex-home-seal-child-${stop}`;
          const seal = codexHomeSealReplay(scenario, RESUME_NATIVE_THREAD);
          const { step } = seal;
          yield* seal.setMcpSession;
          const { spawned, rootFinished } = lateChildPrefix();
          const askedUser = yield* Deferred.make<void>();
          const order: Array<string> = [];
          const harness = yield* makeCodexReplayHarness(
            makeCodexReplayTranscript({
              scenario,
              entries: [
                ...seal.onMeasuredVersion(spawned.slice(0, 5)),
                ...step(
                  3,
                  "thread/unsubscribe",
                  { threadId: RESUME_NATIVE_THREAD },
                  { status: "unsubscribed" },
                ),
                ...step(
                  4,
                  "config/read",
                  { includeLayers: false, cwd: "/workspace" },
                  seal.configRead,
                ),
                ...step(5, "thread/resume", seal.sealedResume, seal.resumed),
                ...step(
                  6,
                  "config/read",
                  { includeLayers: false, cwd: "/workspace" },
                  seal.configRead,
                ),
                ...step(
                  7,
                  "thread/memoryMode/set",
                  { threadId: RESUME_NATIVE_THREAD, mode: "disabled" },
                  {},
                ),
                {
                  type: "expect_outbound",
                  label: "sealed turn/start",
                  frame: {
                    id: 8,
                    method: "turn/start",
                    params: {
                      threadId: RESUME_NATIVE_THREAD,
                      input: [{ type: "text", text: RESUME_PROMPT }],
                      cwd: "/workspace",
                      model: "gpt-5.4",
                      approvalPolicy: "never",
                      approvalsReviewer: "user",
                      sandboxPolicy: { type: "readOnly", networkAccess: false },
                      summary: "auto",
                      collaborationMode: { mode: "default", settings: { model: "gpt-5.4" } },
                    },
                  },
                },
                {
                  type: "emit_inbound",
                  label: "sealed turn/start",
                  frame: {
                    id: 8,
                    result: {
                      turn: makeCodexReplayTurn({ id: RESUME_NATIVE_TURN, status: "inProgress" }),
                    },
                  },
                },
                // turn/started, then the child spawns; its turn is stopped as it starts.
                ...spawned.slice(7),
                {
                  type: "expect_outbound",
                  label: "turn/interrupt 9",
                  frame: {
                    id: 9,
                    method: "turn/interrupt",
                    params: { threadId: RESUME_CHILD_THREAD, turnId: RESUME_CHILD_TURN_1 },
                  },
                },
                {
                  type: "emit_inbound",
                  label: "turn/interrupt 9",
                  frame:
                    stop === "confirmed"
                      ? { id: 9, result: {} }
                      : { id: 9, error: { code: -32603, message: "interrupt failed" } },
                },
                ...rootFinished,
                ...(stop === "confirmed" ? [childTurnCompleted(RESUME_CHILD_TURN_1)] : []),
                ...step(
                  10,
                  "thread/unsubscribe",
                  { threadId: RESUME_NATIVE_THREAD },
                  { status: "unsubscribed" },
                ),
                ...step(
                  11,
                  "config/read",
                  { includeLayers: false, cwd: "/workspace" },
                  seal.noConfig,
                ),
                {
                  type: "expect_outbound",
                  label: "thread/resume 12",
                  frame: { id: 12, method: "thread/resume", params: seal.ordinaryResume },
                },
                // The child asks while its parent is being loaded for ordinary work.
                {
                  type: "emit_inbound",
                  label: "child approval",
                  frame: {
                    id: 100,
                    method: "execCommandApproval",
                    params: {
                      conversationId: RESUME_CHILD_THREAD,
                      callId: "child-exec",
                      command: ["touch", "child.txt"],
                      cwd: "/workspace",
                      parsedCmd: [],
                    },
                  },
                },
                {
                  type: "expect_outbound",
                  label: "child approval declined",
                  frame: {
                    id: 100,
                    result: { decision: { denied: { rejection: "User declined the request." } } },
                  },
                },
                {
                  type: "emit_inbound",
                  label: "thread/resume 12",
                  frame: { id: 12, result: seal.resumed },
                },
              ],
            }),
            (event) => {
              if (event.type === "turn.terminal") order.push(`root ${event.status}`);
              if (
                event.type === "subagent.updated" &&
                !isOrchestrationV2WorkActive(event.subagent.status)
              )
                order.push(`child ${event.subagent.status}`);
              return event.type === "runtime_request.updated"
                ? Deferred.succeed(askedUser, undefined)
                : Effect.void;
            },
          );
          const resume = (runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy) =>
            harness.runtime.resumeThread({
              providerThread: harness.providerThread,
              modelSelection: CODEX_TEST_MODEL_SELECTION,
              runtimePolicy,
            });
          yield* resume(seal.sealedPolicy);
          // Without a session the turn frame carries no T3 instructions; the seal is already loaded.
          yield* (yield* McpProviderSessions.McpProviderSessions).clear(harness.threadId);
          yield* harness.runtime.startTurn({
            ...makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("seal-child-sealed"),
              text: RESUME_PROMPT,
            }),
            runtimePolicy: seal.sealedPolicy,
          });
          yield* harness.awaitTerminal(1);
          assert.deepEqual(order, [...expectedOrder]);
          // The ordinary load completes only after the child's request was declined, never shown.
          const outcome = yield* Effect.raceFirst(
            resume(CODEX_TEST_RUNTIME_POLICY).pipe(Effect.as("declined")),
            Deferred.await(askedUser).pipe(Effect.as("asked the user")),
          );
          assert.equal(outcome, "declined");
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

  const codexReplayThreadResult = (input: {
    readonly nativeThreadId: string;
    readonly forkedFromId: string | null;
  }) => ({
    thread: {
      id: input.nativeThreadId,
      sessionId: input.nativeThreadId,
      forkedFromId: input.forkedFromId,
      preview: "",
      ephemeral: false,
      modelProvider: "openai",
      createdAt: 1782622440,
      updatedAt: 1782622440,
      status: { type: "idle" },
      path: `/tmp/${input.nativeThreadId}.jsonl`,
      cwd: "/workspace",
      cliVersion: "0.144.0",
      source: "vscode",
      threadSource: null,
      agentNickname: null,
      agentRole: null,
      gitInfo: null,
      name: null,
      turns: [],
    },
    model: "gpt-5.4",
    modelProvider: "openai",
    serviceTier: null,
    cwd: "/workspace",
    instructionSources: [],
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandbox: { type: "workspaceWrite", writableRoots: [], networkAccess: false },
    reasoningEffort: "medium",
  });

  const codexReplaySourceTurn = (input: {
    readonly id: string;
    readonly ordinal: number;
    readonly nativeId: string | null;
    readonly providerThreadId: ProviderThreadId;
    readonly now: DateTime.Utc;
  }): OrchestrationV2ProviderTurn => ({
    id: ProviderTurnId.make(input.id),
    providerThreadId: input.providerThreadId,
    nodeId: NodeId.make(`node-${input.id}`),
    runAttemptId: RunAttemptId.make(`run-attempt-${input.id}`),
    nativeTurnRef:
      input.nativeId === null
        ? { driver: CodexAdapterV2.CODEX_DRIVER_KIND, nativeId: null, strength: "none" }
        : {
            driver: CodexAdapterV2.CODEX_DRIVER_KIND,
            nativeId: input.nativeId,
            strength: "strong",
          },
    ordinal: input.ordinal,
    status: "completed",
    startedAt: input.now,
    completedAt: input.now,
  });
});
