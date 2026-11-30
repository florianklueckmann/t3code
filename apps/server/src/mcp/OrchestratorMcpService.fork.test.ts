import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  BotId,
  botHomeProjectId,
  EnvironmentId,
  type OrchestratorMcpFailure,
  type OrchestrationV2BotOrigin,
  type ScheduledTask,
  ScheduledTaskId,
  type ScheduledTaskUpsertInput,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as BotService from "../bots/BotService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { BotRoutineTarget } from "../scheduledTasks/BotRoutineTarget.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import {
  idleThreadProjection,
  layerNoBotOwners,
  liveThreadShell,
} from "./McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

// Fork-only tests, kept out of OrchestratorMcpService.test.ts so upstream changes there don't conflict.
// The helpers they share are copies: importing a test file would register its tests again.
describe("OrchestratorMcpService provider resolution", () => {
  describe("the base branch of an unbound scheduled task", () => {
    const projectId = ProjectId.make("project:scheduled-base");

    const workspaceRoot = "/repo/scheduled-base";

    const existing: ScheduledTask = {
      id: ScheduledTaskId.make("scheduled-task:base"),
      title: "Nightly",
      prompt: "Check the build",
      enabled: true,
      schedule: { type: "interval", everyMs: 3_600_000 },
      projectId,
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
      createdAt: "2026-10-05T00:00:00.000Z",
      updatedAt: "2026-10-05T00:00:00.000Z",
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: "never",
      lastRunError: null,
      runCount: 0,
    };

    const client: McpInvocationScope = {
      environmentId: EnvironmentId.make("environment:scheduled-base"),
      requestNamespace: "client:scheduled-base",
      thread: undefined,
      client: {
        sessionId: "scheduled-base",
        label: "Claude Code",
        access: "approval-required",
      },
      capabilities: new Set(["orchestration"]),
      issuedAt: 1,
    };

    const masterRepository: Partial<GitVcsDriver.GitVcsDriver["Service"]> = {
      resolvePrimaryRemoteName: () => Effect.succeed("origin"),
      resolveDefaultBranchName: (cwd, remoteName) =>
        Effect.succeed(cwd === workspaceRoot && remoteName === "origin" ? "master" : null),
      resolveCommit: () => Effect.succeed({ commitSha: "abc123" }),
    };

    it.effect("sets up a Bot routine on the Bot's model only for a full-access caller", () =>
      Effect.gen(function* () {
        const saved = yield* Ref.make<ReadonlyArray<ScheduledTaskUpsertInput>>([]);
        const botModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-bot" };
        const storedRoutine: ScheduledTask = {
          ...existing,
          runtimeMode: "full-access",
          threadMode: "new_thread",
          bot: { botId: BotId.make("campaign-companion"), allowChanges: true },
        };
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.provide(
            OrchestratorMcpService.layer.pipe(
              Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
              Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)(masterRepository)),
              Layer.provide(layerNoBotOwners),
              Layer.provide(
                Layer.mergeAll(
                  NodeServices.layer,
                  NodeCrypto.layer,
                  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
                  ServerSettings.layerTest(),
                  Layer.mock(ProviderRegistry.ProviderRegistry)({
                    getProviders: Effect.succeed([]),
                  }),
                  Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
                    list: () => Effect.succeed([]),
                  }),
                  // No default model: the routine must not need one.
                  Layer.mock(ProjectService.ProjectService)({
                    getById: () =>
                      Effect.succeedSome({
                        id: projectId,
                        workspaceRoot,
                        defaultModelSelection: null,
                      } as never),
                  }),
                  Layer.mock(SecretRequests.SecretRequests)({}),
                  Layer.mock(RemoteDelegation.RemoteDelegation)({}),
                  Layer.succeed(BotRoutineTarget, {
                    requireRunnable: () => Effect.succeed({ modelSelection: botModel }),
                    admit: () => Effect.die("unused"),
                  }),
                  Layer.mock(ScheduledTaskService.ScheduledTaskService)({
                    list: () => Effect.succeed({ tasks: [storedRoutine] }),
                    upsert: (input) =>
                      Ref.update(saved, (inputs) => [...inputs, input]).pipe(
                        Effect.as({ task: storedRoutine }),
                      ),
                  }),
                ),
              ),
            ),
          ),
        );
        const routine = {
          projectId,
          prompt: "Prepare the next session.",
          schedule: { type: "once", runAt: "2026-11-12T18:00:00Z" },
          botId: BotId.make("campaign-companion"),
          sessionAt: "2026-11-13T18:00:00.000Z",
          allowChanges: true,
        } as const;
        const refused = yield* mcp.scheduleTask(client, routine).pipe(Effect.flip);
        assert.include(refused.message, "full access");
        const fullAccess = { ...client, client: { ...client.client!, access: "full-access" } };
        // A Bot's own Home runs that Bot's routines only.
        const otherHome = botHomeProjectId(BotId.make("other-companion"));
        for (const refusedInHome of [
          { ...routine, projectId: otherHome },
          {
            projectId: botHomeProjectId(routine.botId),
            prompt: routine.prompt,
            schedule: routine.schedule,
          },
        ]) {
          const inHome = yield* mcp
            .scheduleTask(fullAccess as McpInvocationScope, refusedInHome)
            .pipe(Effect.flip);
          assert.include(inHome.message, "runs only that Bot's routines");
        }
        yield* mcp.scheduleTask(fullAccess as McpInvocationScope, {
          ...routine,
          projectId: botHomeProjectId(routine.botId),
        });
        assert.equal((yield* Ref.get(saved))[0]?.projectId, botHomeProjectId(routine.botId));
        yield* Ref.set(saved, []);
        yield* mcp.scheduleTask(fullAccess as McpInvocationScope, routine);
        const [input] = yield* Ref.get(saved);
        assert.deepEqual(input?.modelSelection, botModel);
        assert.deepEqual(input?.bot, {
          botId: routine.botId,
          sessionAt: "2026-11-13T18:00:00.000Z",
          allowChanges: true,
          watch: false,
        });
        assert.isNull(input?.threadId);
        assert.equal(input?.threadMode, "new_thread");
        for (const mode of [{ freshSession: true }, { bindToCurrentThread: true }]) {
          const invalidCreate = yield* mcp
            .scheduleTask(fullAccess as McpInvocationScope, { ...routine, ...mode })
            .pipe(Effect.flip);
          assert.include(invalidCreate.message, "new thread");
          const invalidUpdate = yield* mcp
            .updateScheduledTask(fullAccess as McpInvocationScope, {
              scheduledTaskId: storedRoutine.id,
              ...mode,
            })
            .pipe(Effect.flip);
          assert.include(invalidUpdate.message, "new thread");
        }
        const rejectedUpdate = yield* mcp
          .updateScheduledTask(client, {
            scheduledTaskId: storedRoutine.id,
            allowChanges: true,
          })
          .pipe(Effect.flip);
        assert.include(rejectedUpdate.message, "runtime mode");
        const fullScope = fullAccess as McpInvocationScope;
        const summary = yield* mcp.updateScheduledTask(fullScope, {
          scheduledTaskId: storedRoutine.id,
          title: "Renamed routine",
        });
        assert.isTrue(summary.allowChanges);
        assert.isFalse(summary.freshSession);
        assert.equal((yield* Ref.get(saved)).at(-1)?.threadMode, "new_thread");
        assert.isTrue((yield* Ref.get(saved)).at(-1)?.bot?.allowChanges);
        yield* mcp.updateScheduledTask(fullScope, {
          scheduledTaskId: storedRoutine.id,
          allowChanges: false,
        });
        assert.isFalse((yield* Ref.get(saved)).at(-1)?.bot?.allowChanges);
        // A watch stays quiet unattended, so it is never also allowed to change things.
        const changingWatch = [
          mcp.scheduleTask(fullScope, { ...routine, watch: true }),
          mcp.updateScheduledTask(fullScope, { scheduledTaskId: storedRoutine.id, watch: true }),
        ];
        for (const attempt of changingWatch) {
          assert.include((yield* attempt.pipe(Effect.flip)).message, "cannot have allowChanges");
        }
        const savedBeforeOnceWatch = (yield* Ref.get(saved)).length;
        const onceWatch = [
          mcp.scheduleTask(fullScope, { ...routine, allowChanges: false, watch: true }),
          mcp.updateScheduledTask(fullScope, {
            scheduledTaskId: storedRoutine.id,
            allowChanges: false,
            watch: true,
            schedule: routine.schedule,
          }),
        ];
        for (const attempt of onceWatch) {
          assert.include(
            (yield* attempt.pipe(Effect.flip)).message,
            "A watch needs a recurring schedule",
          );
        }
        assert.lengthOf(yield* Ref.get(saved), savedBeforeOnceWatch);
        yield* mcp.updateScheduledTask(fullScope, {
          scheduledTaskId: storedRoutine.id,
          allowChanges: false,
          watch: true,
        });
        assert.deepInclude((yield* Ref.get(saved)).at(-1)?.bot, {
          allowChanges: false,
          watch: true,
        });
      }),
    );

    const ownBot = BotId.make("campaign-companion");

    const botWork = ThreadId.make("thread:companion-work");

    const botHome = ThreadId.make("thread:companion-home");

    const plainCaller = ThreadId.make("thread:plain-caller");

    const ownership = {
      own: { ...existing, id: ScheduledTaskId.make("routine:own"), bot: { botId: ownBot } },
      other: {
        ...existing,
        id: ScheduledTaskId.make("routine:other"),
        bot: { botId: BotId.make("mail-sorter") },
      },
      userMade: { ...existing, id: ScheduledTaskId.make("schedule:user-made") },
      botMade: { ...existing, id: ScheduledTaskId.make("schedule:bot-made") },
    } satisfies Record<string, ScheduledTask>;

    /** A full-access link's call with no thread here, for its machine's Bot when `bot` is set. */
    type LinkCaller = { readonly link: true; readonly bot?: OrchestrationV2BotOrigin };

    const link: LinkCaller = { link: true };

    const linkForBot: LinkCaller = {
      link: true,
      bot: {
        environmentId: EnvironmentId.make("environment-laptop"),
        botId: ownBot,
        botName: "Laptop Companion",
      },
    };

    const ownershipCall = (
      from: ThreadId | LinkCaller,
      call: (
        mcp: OrchestratorMcpService.OrchestratorMcpService["Service"],
        scope: McpInvocationScope,
      ) => Effect.Effect<unknown, OrchestratorMcpFailure>,
      scheduler?: ScheduledTaskService.ScheduledTaskService["Service"],
    ) =>
      Effect.gen(function* () {
        const writes = yield* Ref.make(0);
        const write = Ref.update(writes, (count) => count + 1);
        const callerThreadId = typeof from === "string" ? from : plainCaller;
        const caller = { ...liveThreadShell(callerThreadId), projectId };
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.provide(
            OrchestratorMcpService.layer.pipe(
              Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
              Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)(masterRepository)),
              Layer.provide(
                Layer.mergeAll(
                  NodeServices.layer,
                  NodeCrypto.layer,
                  Layer.mock(ThreadManagementService.ThreadManagementService)({
                    getThreadShell: () => Effect.succeed(caller),
                    getThreadRecords: () => Effect.succeed(idleThreadProjection(caller) as never),
                  }),
                  ServerSettings.layerTest(),
                  Layer.mock(ProviderRegistry.ProviderRegistry)({
                    getProviders: Effect.succeed([]),
                  }),
                  Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
                    list: () => Effect.succeed([]),
                  }),
                  Layer.mock(ProjectService.ProjectService)({
                    getById: () =>
                      Effect.succeedSome({
                        id: projectId,
                        workspaceRoot,
                        defaultModelSelection: existing.modelSelection,
                      } as never),
                  }),
                  Layer.mock(SecretRequests.SecretRequests)({}),
                  Layer.mock(RemoteDelegation.RemoteDelegation)({}),
                  Layer.succeed(BotRoutineTarget, {
                    requireRunnable: () =>
                      Effect.succeed({ modelSelection: existing.modelSelection }),
                    admit: () => Effect.die("unused"),
                  }),
                  Layer.mock(BotService.BotService)({
                    writeOwnerOfThread: (threadId) =>
                      Effect.succeed(
                        threadId === botWork || threadId === botHome ? ownBot : undefined,
                      ),
                  }),
                  scheduler === undefined
                    ? Layer.mock(ScheduledTaskService.ScheduledTaskService)({
                        list: () => Effect.succeed({ tasks: Object.values(ownership) }),
                        creatorOf: (id) =>
                          Effect.succeed(id === ownership.botMade.id ? botHome : null),
                        upsert: (input) =>
                          write.pipe(
                            Effect.as({
                              task: { ...existing, id: input.id ?? existing.id, bot: input.bot },
                            }),
                          ),
                        delete: (input) => write.pipe(Effect.as({ id: input.id })),
                      })
                    : Layer.succeed(ScheduledTaskService.ScheduledTaskService, scheduler),
                ),
              ),
            ),
          ),
        );
        const scope: McpInvocationScope = {
          environmentId: EnvironmentId.make("environment:scheduled-base"),
          requestNamespace: `provider:${callerThreadId}`,
          thread:
            typeof from === "string"
              ? {
                  threadId: callerThreadId,
                  providerSessionId: `provider:${callerThreadId}`,
                  providerInstanceId: ProviderInstanceId.make("codex"),
                }
              : undefined,
          client:
            typeof from === "string"
              ? undefined
              : {
                  sessionId: "session:laptop",
                  label: "T3 Code · Laptop",
                  access: "full-access",
                  linked: true,
                  ...(from.bot === undefined ? {} : { botOrigin: from.bot }),
                },
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
        };
        const result = yield* call(mcp, scope).pipe(
          Effect.match({ onFailure: (error) => error.code, onSuccess: () => "done" }),
        );
        return { result, writes: yield* Ref.get(writes) };
      });

    const createRoutine = (botId: BotId | undefined) => ({
      projectId,
      prompt: "Sort the inbox.",
      schedule: { type: "interval", everyMs: 3_600_000 } as const,
      ...(botId === undefined ? {} : { botId }),
    });

    const update = (task: ScheduledTask) => ({ scheduledTaskId: task.id, title: "Renamed" });

    it.effect.each([["create replay"], ["update"], ["delete"], ["update after deletion"]] as const)(
      "protects a client routine change from a Bot's %s",
      ([operation]) =>
        Effect.gen(function* () {
          const scheduler = yield* ScheduledTaskService.ScheduledTaskService;
          const input = {
            ...createRoutine(ownBot),
            clientRequestId: "routine-owner-change",
            title: "Original",
          };
          const created = yield* Ref.make<ScheduledTaskId | undefined>(undefined);
          yield* ownershipCall(
            botWork,
            (mcp, scope) =>
              mcp
                .scheduleTask(scope, input)
                .pipe(Effect.tap(({ scheduledTaskId }) => Ref.set(created, scheduledTaskId))),
            scheduler,
          );
          const id = yield* Ref.get(created);
          if (id === undefined) return yield* Effect.die("Could not create the original routine.");
          const newOwner = ownership.other.bot.botId;
          const reassign = scheduler.upsert({
            id,
            requireExisting: true,
            title: "Client edit",
            prompt: "Summarize today's work.",
            enabled: true,
            schedule: input.schedule,
            projectId,
            workspaceStrategy: { type: "root" },
            modelSelection: existing.modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            bot: { botId: newOwner },
          });
          if (operation === "create replay") yield* reassign;
          const result = yield* ownershipCall(
            botWork,
            (mcp, scope) => {
              switch (operation) {
                case "create replay":
                  return mcp.scheduleTask(scope, input);
                case "update":
                case "update after deletion":
                  return mcp.updateScheduledTask(scope, {
                    scheduledTaskId: id,
                    title: "Agent edit",
                  });
                case "delete":
                  return mcp.deleteScheduledTask(scope, { scheduledTaskId: id });
              }
            },
            operation === "create replay"
              ? scheduler
              : {
                  ...scheduler,
                  list: () =>
                    scheduler
                      .list()
                      .pipe(
                        Effect.tap(() =>
                          operation === "update after deletion"
                            ? scheduler.delete({ id }).pipe(Effect.asVoid)
                            : reassign.pipe(Effect.asVoid),
                        ),
                      ),
                },
          );
          const { tasks } = yield* scheduler.list();
          if (operation === "update after deletion") {
            assert.deepEqual(
              tasks.map((task) => task.title),
              [],
            );
            return;
          }
          assert.deepEqual(
            { result: result.result, tasks: tasks.map((task) => [task.title, task.bot?.botId]) },
            { result: "capability_denied", tasks: [["Client edit", newOwner]] },
          );
        }).pipe(
          Effect.provide(
            ScheduledTaskService.layer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  SqlitePersistence.layerMemory,
                  NodeCrypto.layer,
                  Scheduler.layer,
                  ManagedPolicy.layerTest(),
                  Layer.mock(ThreadLaunchService.ThreadLaunchService)({
                    isNonGitProject: () => Effect.succeed(false),
                  }),
                  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
                  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                    namedProjectsRoot: "/projects",
                    isScratchProject: () => Effect.succeed(false),
                  }),
                  Layer.mock(SecretRequests.SecretRequests)({}),
                  Layer.succeed(BotRoutineTarget, {
                    requireRunnable: () =>
                      Effect.succeed({ modelSelection: existing.modelSelection }),
                    admit: () => Effect.die("unused"),
                  }),
                ),
              ),
            ),
          ),
        ),
    );

    const outcome = (expected: "done" | "denied") =>
      expected === "done"
        ? { result: "done", writes: 1 }
        : { result: "capability_denied", writes: 0 };

    it.effect.each([
      ["creates its own Bot's routine", "done", botWork, createRoutine(ownBot)],
      ["creates a plain schedule", "done", botWork, createRoutine(undefined)],
      [
        "creates another Bot's routine",
        "denied",
        botWork,
        createRoutine(BotId.make("mail-sorter")),
      ],
      ["outside every Bot, creates any Bot's routine", "done", plainCaller, createRoutine(ownBot)],
      ["is a link, creates a plain schedule", "done", link, createRoutine(undefined)],
      [
        "is a link working for its machine's Bot, creates a plain schedule",
        "denied",
        linkForBot,
        createRoutine(undefined),
      ],
    ] as const)("a caller that %s: %s", ([, expected, callerThreadId, input]) =>
      ownershipCall(callerThreadId, (mcp, scope) => mcp.scheduleTask(scope, input)).pipe(
        Effect.map((result) => assert.deepEqual(result, outcome(expected))),
      ),
    );

    it.effect.each([
      ["its own Bot's routine", "done", botWork, ownership.own],
      ["a schedule its Bot made", "done", botWork, ownership.botMade],
      ["another Bot's routine", "denied", botWork, ownership.other],
      ["a schedule the user made", "denied", botWork, ownership.userMade],
      ["another Bot's routine, outside every Bot", "done", plainCaller, ownership.other],
      ["a schedule the user made, outside every Bot", "done", plainCaller, ownership.userMade],
      ["a schedule the user made, as a link", "done", link, ownership.userMade],
      [
        "a schedule the user made, as a link for its machine's Bot",
        "denied",
        linkForBot,
        ownership.userMade,
      ],
      [
        "a routine of a Bot with the same id, as a link for its machine's Bot",
        "denied",
        linkForBot,
        ownership.own,
      ],
    ] as const)("a caller updates and deletes %s: %s", ([, expected, callerThreadId, task]) =>
      Effect.gen(function* () {
        const updated = yield* ownershipCall(callerThreadId, (mcp, scope) =>
          mcp.updateScheduledTask(scope, update(task)),
        );
        const deleted = yield* ownershipCall(callerThreadId, (mcp, scope) =>
          mcp.deleteScheduledTask(scope, { scheduledTaskId: task.id }),
        );
        for (const result of [updated, deleted]) {
          assert.deepEqual(result, outcome(expected));
        }
      }),
    );

    it.effect("returns a live identical Bot routine instead of creating a second one", () =>
      Effect.gen(function* () {
        const runAt = "2026-11-20T09:00:00.000Z";
        const usedUp: ScheduledTask = {
          ...existing,
          id: ScheduledTaskId.make("scheduled-task:used-up"),
          prompt: "Remind me to descale the oven.",
          schedule: { type: "once", runAt },
          lastRunAt: runAt,
          lastRunStatus: "succeeded",
          runCount: 1,
          bot: {
            botId: BotId.make("home"),
            allowChanges: false,
            sessionAt: "2026-11-20T10:00:00.000Z",
          },
        };
        const tasks = yield* Ref.make<ReadonlyArray<ScheduledTask>>([usedUp]);
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.provide(
            OrchestratorMcpService.layer.pipe(
              Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
              Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)(masterRepository)),
              Layer.provide(layerNoBotOwners),
              Layer.provide(
                Layer.mergeAll(
                  NodeServices.layer,
                  NodeCrypto.layer,
                  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
                  ServerSettings.layerTest(),
                  Layer.mock(ProviderRegistry.ProviderRegistry)({
                    getProviders: Effect.succeed([]),
                  }),
                  Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
                    list: () => Effect.succeed([]),
                  }),
                  Layer.mock(ProjectService.ProjectService)({
                    getById: (id) =>
                      Effect.succeedSome({
                        id,
                        workspaceRoot,
                        defaultModelSelection: null,
                      } as never),
                  }),
                  Layer.mock(SecretRequests.SecretRequests)({}),
                  Layer.mock(RemoteDelegation.RemoteDelegation)({}),
                  Layer.succeed(BotRoutineTarget, {
                    requireRunnable: () =>
                      Effect.succeed({ modelSelection: existing.modelSelection }),
                    admit: () => Effect.die("unused"),
                  }),
                  Layer.mock(ScheduledTaskService.ScheduledTaskService)({
                    list: () => Ref.get(tasks).pipe(Effect.map((all) => ({ tasks: all }))),
                    upsert: (input) =>
                      Ref.modify(tasks, (all) => {
                        const task: ScheduledTask = {
                          ...existing,
                          id: ScheduledTaskId.make(`scheduled-task:${all.length}`),
                          title: input.title,
                          prompt: input.prompt,
                          projectId: input.projectId,
                          schedule: input.schedule as ScheduledTask["schedule"],
                          nextRunAt: runAt,
                          ...(input.bot === undefined ? {} : { bot: input.bot }),
                        };
                        return [{ task }, [...all, task]];
                      }),
                  }),
                ),
              ),
            ),
          ),
        );
        const fullAccess = {
          ...client,
          client: { ...client.client!, access: "full-access" },
        } as McpInvocationScope;
        const reminder = {
          projectId,
          title: "Descale oven reminder",
          prompt: "Remind me to descale the oven.",
          schedule: { type: "once", runAt },
          botId: BotId.make("home"),
          sessionAt: "2026-11-20T10:00:00.000Z",
        } as const;
        const first = yield* mcp.scheduleTask(fullAccess, reminder);
        assert.isUndefined(first.alreadyScheduled);
        const second = yield* mcp.scheduleTask(fullAccess, {
          ...reminder,
          title: "Descale oven",
          prompt: "  Remind me to descale\n the oven.",
          // The scheduler reads an offset-free time as UTC.
          schedule: { type: "once", runAt: "2026-11-20T09:00:00" },
          sessionAt: "2026-11-20T10:00:00",
          allowChanges: false,
        });
        assert.equal(second.scheduledTaskId, first.scheduledTaskId);
        assert.isTrue(second.alreadyScheduled);
        assert.lengthOf(yield* Ref.get(tasks), 2);

        for (const difference of [
          { prompt: "Remind me to descale the dishwasher." },
          { schedule: { type: "once", runAt: "2026-11-20T10:00:00.000Z" } },
          { botId: BotId.make("garden") },
          { projectId: ProjectId.make("project:other") },
          { allowChanges: true },
          { sessionAt: "2026-11-20T09:30:00.000Z" },
          { enabled: false },
        ] as const) {
          const before = (yield* Ref.get(tasks)).length;
          const created = yield* mcp.scheduleTask(fullAccess, { ...reminder, ...difference });
          assert.isUndefined(created.alreadyScheduled, JSON.stringify(difference));
          assert.lengthOf(yield* Ref.get(tasks), before + 1, JSON.stringify(difference));
        }
      }),
    );
  });
});
