import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import { expect, it } from "@effect/vitest";
import {
  BotId,
  botHomeProjectId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type ServerProvider,
  type Project as ProjectRecord,
  type ModelSelection,
  type ProjectScript,
  type RuntimeMode,
  type OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as DocumentText from "../../../provider/DocumentText.ts";
import { OrchestratorRuntimeModeAboveCeilingError } from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as ProjectCloneTracker from "../../../project/ProjectCloneTracker.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../../vcs/VcsProcess.ts";
import * as McpCallerChanges from "../../McpCallerChanges.ts";
import type { McpCallerChangesValue } from "../../McpCallerChanges.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { layerCallerChangesAllowed, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ProjectHandlers from "./handlers.ts";
import { ProjectToolkit } from "./tools.ts";
import * as Exit from "effect/Exit";

// Fork-only tests, kept out of handlers.test.ts so upstream changes there don't conflict.
// The helpers they share are copies: importing a test file would register its tests again.
const clientLaunchHarness = (input: {
  readonly runtimeModeCeiling: RuntimeMode;
  readonly linked?: boolean;
  readonly defaultRuntimeMode?: RuntimeMode;
  readonly newWorktreesStartFromOrigin?: boolean;
  readonly defaultThreadEnvMode?: "local" | "worktree";
  readonly fallbackModel?: ModelSelection;
  readonly providers?: readonly ServerProvider[];
  /** Where Settings saves a project's model; the legacy project field stays null. */
  readonly overrideModel?: ModelSelection;
  readonly overrideScripts?: readonly ProjectScript[];
  readonly launched: Array<ThreadLaunch.ThreadLaunchInput>;
  readonly workspaceRoot?: string;
  readonly checkWorktreeBase?: ThreadLaunch.ThreadLaunchService["Service"]["checkWorktreeBase"];
  readonly hostedAppUrl?: string;
  /** The orchestrator refuses the new thread's mode, as under a managed ceiling. */
  readonly refusedByCeiling?: true;
  /** A thread making the call, instead of a client. */
  readonly callerThread?: OrchestrationV2ThreadShell;
}) => {
  const projectId = ProjectId.make("project:client-target");
  const modelSelection = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus",
  };
  // The project's own default model, which a test can clear between launches.
  const projectDefaults: { model: ModelSelection | null } = {
    model: input.overrideModel === undefined ? modelSelection : null,
  };
  const layerDependencies = Layer.mergeAll(
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Effect.succeed(input.providers ?? []),
      refreshWorkspaceSnapshot: () => Effect.succeed(input.providers ?? []),
    }),
    ServerSettings.layerTest({
      fallbackModelSelection: input.fallbackModel ?? null,
      ...(input.defaultRuntimeMode === undefined
        ? {}
        : { defaultRuntimeMode: input.defaultRuntimeMode }),
      ...(input.newWorktreesStartFromOrigin === undefined
        ? {}
        : { newWorktreesStartFromOrigin: input.newWorktreesStartFromOrigin }),
      ...(input.defaultThreadEnvMode === undefined
        ? {}
        : { defaultThreadEnvMode: input.defaultThreadEnvMode }),
      ...(input.overrideModel === undefined
        ? {}
        : {
            projectSettingsFolded: true,
            projectSettingsOverrides: {
              [projectId]: {
                defaultModelSelection: input.overrideModel,
                ...(input.overrideScripts === undefined
                  ? {}
                  : { defaultProjectScripts: input.overrideScripts }),
              },
            },
          }),
    }),
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment"),
      requestNamespace: "client:session-1",
      thread:
        input.callerThread === undefined
          ? undefined
          : {
              threadId: input.callerThread.id,
              providerSessionId: "provider-session-caller",
              providerInstanceId: input.callerThread.modelSelection.instanceId,
            },
      client:
        input.callerThread === undefined
          ? {
              sessionId: "session-1",
              label: "Claude Code",
              access: input.runtimeModeCeiling,
              ...(input.linked ? { linked: true } : {}),
              hostedAppUrl: input.hostedAppUrl,
            }
          : undefined,
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    }),
    layerCallerChangesAllowed,
    Layer.mock(ThreadManagement.ThreadManagementService)({
      // A thread exists once a launch started it.
      getThreadShell: (threadId) => {
        if (threadId === input.callerThread?.id) return Effect.succeed(input.callerThread);
        const launch = input.launched.find((candidate) => candidate.threadId === threadId);
        return Effect.succeed(
          launch === undefined
            ? null
            : ({
                id: launch.threadId,
                projectId: launch.projectId,
                modelSelection: launch.modelSelection,
                deletedAt: null,
              } as unknown as OrchestrationV2ThreadShell),
        );
      },
    }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({
      checkWorktreeBase: input.checkWorktreeBase ?? (() => Effect.void),
      launch: (launch) => {
        input.launched.push(launch);
        if (input.refusedByCeiling) {
          return Effect.fail(
            new ThreadLaunch.ThreadLaunchError({
              operation: "create-thread",
              commandId: launch.commandId,
              projectId: launch.projectId,
              cause: new OrchestratorRuntimeModeAboveCeilingError({
                commandId: launch.commandId,
                threadId: launch.threadId ?? ThreadId.make("thread:refused"),
                refused: "mode",
                runtimeMode: launch.runtimeMode,
                maxRuntimeMode: "approval-required",
                organization: "Example Corp",
              }),
            }),
          );
        }
        return Effect.succeed({
          threadId: launch.threadId,
          projection: {
            thread: {
              id: launch.threadId,
              projectId: launch.projectId,
              title: launch.title,
              modelSelection: launch.modelSelection,
            },
            runs: [],
          },
          resumed: false,
        } as unknown as ThreadLaunch.ThreadLaunchResult);
      },
    }),
    Layer.mock(Project.ProjectService)({
      getById: (id) =>
        Effect.succeed(
          id === projectId
            ? Option.some({
                id,
                workspaceRoot: input.workspaceRoot ?? "/projects/client-target",
                defaultModelSelection: projectDefaults.model,
              } as unknown as ProjectRecord)
            : Option.none(),
        ),
      workspaceScanDirectory: Effect.succeed,
    }),
    Layer.mock(PeerForwarding.PeerForwarding)({}),
    Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: () => Effect.succeed(false),
    }),
    DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
  ).pipe(
    Layer.provideMerge(GitVcsDriver.layer),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-client-launch-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return { projectId, modelSelection, projectDefaults, dependencies: layerDependencies };
};

it.effect("a Home thread launches top-level work on its current model", () =>
  Effect.gen(function* () {
    const callerId = ThreadId.make("bot-home:mail-bot:project");
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const harness = clientLaunchHarness({ runtimeModeCeiling: "full-access", launched });
    const dependencies = Layer.mergeAll(
      harness.dependencies,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment"),
        requestNamespace: "provider:home",
        thread: {
          threadId: callerId,
          providerSessionId: "provider:home",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        issuedAt: 0,
        capabilities: new Set(["orchestration" as const]),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (id) => Effect.succeed(liveThreadShell(id)),
      }),
    );
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const result = yield* toolkit
      .handle("t3_thread_launch", {
        projectId: harness.projectId,
        title: "Requested work",
        message: "Check the project.",
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    expect(result.at(-1)?.isFailure).toBe(false);
    expect(launched).toHaveLength(1);
    expect(launched[0]).toMatchObject({
      projectId: harness.projectId,
      modelSelection: liveThreadShell(callerId).modelSelection,
      initialMessage: { senderThreadId: callerId },
      createdByThreadId: callerId,
    });
  }),
);

it.effect("a launch over a link records the link and the Bot it works for", () =>
  Effect.gen(function* () {
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const harness = clientLaunchHarness({ runtimeModeCeiling: "full-access", launched });
    const botOrigin = {
      environmentId: EnvironmentId.make("environment-laptop"),
      botId: BotId.make("researcher"),
      botName: "Researcher",
    };
    const dependencies = Layer.mergeAll(
      harness.dependencies,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment"),
        requestNamespace: "client:link",
        thread: undefined,
        client: {
          sessionId: "session:link",
          label: "T3 Code · Laptop",
          access: "full-access",
          linked: true,
          botOrigin,
        },
        issuedAt: 0,
        capabilities: new Set(["orchestration" as const]),
      }),
    );
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(dependencies)),
      ),
    );
    const result = yield* toolkit
      .handle("t3_thread_launch", { projectId: harness.projectId, title: "Research" })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    expect(result.at(-1)?.isFailure).toBe(false);
    expect(launched[0]).toMatchObject({
      linkOrigin: { sessionId: "session:link", access: "full-access" },
      botOrigin,
    });
  }),
);

it.effect.each(["invalid-input", "attached-bot"] as const)(
  "a project mutation refused for %s tells the agent why",
  (reason) =>
    Effect.gen(function* () {
      const harness = clientLaunchHarness({ runtimeModeCeiling: "full-access", launched: [] });
      const rejection =
        reason === "invalid-input"
          ? new Project.ProjectInvalidError({
              projectId: harness.projectId,
              detail: "Project monograms must contain at most two characters.",
            })
          : new Project.ProjectBotAttachedError({
              projectId: harness.projectId,
              botNames: ["Companion"],
            });
      const dependencies = Layer.mergeAll(
        harness.dependencies,
        Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({ discard: () => Effect.void }),
        Layer.mock(Project.ProjectService)({
          update: () => Effect.fail(rejection),
          delete: () => Effect.fail(rejection),
        }),
      );
      const toolkit = yield* ProjectToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
            Layer.provide(dependencies),
          ),
        ),
      );
      const refused =
        reason === "invalid-input"
          ? yield* toolkit
              .handle("t3_project_update", {
                projectId: harness.projectId,
                projectIcon: { kind: "monogram", text: "ABC", color: "blue" },
              })
              .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies))
          : yield* toolkit
              .handle("t3_project_delete", { projectId: harness.projectId })
              .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      expect(refused.at(-1)?.result).toMatchObject({
        code: "invalid_request",
        message: rejection.message,
      });
    }),
);

const callProjectMutation = Effect.fn("test.callProjectMutation")(function* (
  name: "t3_project_update" | "t3_project_delete",
  updateFields: Record<string, unknown> = { title: "Renamed" },
  callerChanges: McpCallerChangesValue = "allowed",
  projectId = ProjectId.make("project:target"),
) {
  const threadId = ThreadId.make("thread:caller");
  const reached = yield* Ref.make<ReadonlyArray<unknown>>([]);
  const reach = (method: string, input?: unknown) =>
    Ref.update(reached, (current) => [...current, input === undefined ? method : input]).pipe(
      Effect.andThen(Effect.fail(new Project.ProjectInvalidError({ projectId, detail: method }))),
    );
  const result = yield* Effect.gen(function* () {
    const toolkit = yield* ProjectToolkit;
    const results = yield* toolkit
      .handle(
        name,
        // Rows also pass input the tool schema must refuse.
        { projectId, ...(name === "t3_project_update" ? updateFields : { force: true }) } as never,
      )
      .pipe(Stream.unwrap, Stream.runCollect, Effect.exit);
    return Exit.isSuccess(results) ? results.value.at(-1)?.result : "refused";
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("environment:here"),
              requestNamespace: "provider:caller",
              thread: {
                threadId,
                providerSessionId: "provider:caller",
                providerInstanceId: ProviderInstanceId.make("codex"),
              },
              client: undefined,
              capabilities: new Set(["orchestration" as const]),
              issuedAt: 0,
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (id) => Effect.succeed(liveThreadShell(id)),
            }),
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: "/projects",
              isScratchProject: () => Effect.succeed(false),
            }),
            Layer.succeed(McpCallerChanges.McpCallerChanges, {
              canReadThread: () => Effect.succeed(true),
              forThread: () => Effect.succeed(callerChanges),
            }),
            Layer.mock(Project.ProjectService)({
              update: (input) =>
                reach("update", "area" in updateFields ? { area: input.area } : undefined),
              delete: () => reach("delete"),
            }),
            Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
            ServerSettings.layerTest(),
            NodeCrypto.layer,
          ),
        ),
      ),
    ),
  );
  return { result, reached: yield* Ref.get(reached) };
});

it.effect.each(["t3_project_update", "t3_project_delete"] as const)(
  "%s reaches its service from a thread",
  (name) =>
    callProjectMutation(name).pipe(
      Effect.map(({ reached }) => {
        expect(reached).toEqual([name === "t3_project_update" ? "update" : "delete"]);
      }),
    ),
);

it.effect("t3_project_update refuses a Bot's hidden Home project before its service", () =>
  callProjectMutation(
    "t3_project_update",
    undefined,
    "allowed",
    botHomeProjectId(BotId.make("bot")),
  ).pipe(
    Effect.map(({ result, reached }) => {
      expect(reached).toEqual([]);
      expect(result).toMatchObject({ message: expect.stringContaining("Bot's own Home") });
    }),
  ),
);

it.effect.each([
  { area: "  Work  ", reached: [{ area: "Work" }] },
  { area: null, reached: [{ area: null }] },
  { area: "x".repeat(41), reached: [] },
  { area: "Two\nlines", reached: [] },
  { area: "   ", reached: [] },
])("t3_project_update sets or clears an area: $area", ({ area, reached: expected }) =>
  callProjectMutation("t3_project_update", { area }).pipe(
    Effect.map(({ reached }) => {
      expect(reached).toEqual(expected);
    }),
  ),
);

it.effect.each(["botNote", "botTasks"] as const)(
  "a restricted Bot turn cannot change a project's area: %s",
  (changes) =>
    callProjectMutation("t3_project_update", { area: "Work" }, changes).pipe(
      Effect.map(({ result, reached }) => {
        expect(reached).toEqual([]);
        expect(result).toMatchObject({ code: "capability_denied" });
      }),
    ),
);
