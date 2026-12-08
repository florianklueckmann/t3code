import * as NodeSqlite from "node:sqlite";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it, vi } from "@effect/vitest";
import { ProjectId, ProviderInstanceId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as BotRoutineStore from "../bots/persistence/BotRoutineStore.ts";
import * as Exit from "effect/Exit";

// Fork-only tests, kept out of ScheduledTaskService.test.ts so upstream changes there don't conflict.
// The helpers they share are copies: importing a test file would register its tests again.
const threadShell = (
  projectId: ProjectId,
  state: { archivedAt?: string | null; deletedAt?: string | null } = {},
) => ({ projectId, archivedAt: null, deletedAt: null, ...state }) as never;

it.effect("a bound run follows its thread when promotion moves it mid-send", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const routines = yield* BotRoutineStore.BotRoutineStore;
    const scratch = ProjectId.make("project:scratch");
    const promoted = ProjectId.make("project:promoted");
    const sends = yield* Ref.make<Array<{ projectId: ProjectId; commandId: string }>>([]);
    // Saving reads it first. Then the rebind lands, and the promotion commits between the shell
    // read and the retry.
    const shellProjects = yield* Ref.make([promoted, scratch, promoted]);
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ManagedPolicy.layerTest(),
          Layer.succeed(BotRoutineStore.BotRoutineStore, {
            ...routines,
            get: (id) =>
              Effect.gen(function* () {
                assert.isTrue(
                  Option.isNone(yield* Effect.serviceOption(sql.transactionService)),
                  "routine metadata must be read before acquiring the main writer",
                );
                return yield* routines.get(id);
              }),
          }),
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            sendToThread: (input) =>
              Ref.updateAndGet(sends, (all) => [
                ...all,
                { projectId: input.projectId, commandId: input.commandId },
              ]).pipe(
                Effect.flatMap((all) =>
                  all.length < 3
                    ? Effect.fail(
                        new ThreadManagementService.ThreadManagementThreadNotFoundError({
                          projectId: input.projectId,
                          threadId: input.threadId,
                        }),
                      )
                    : Effect.succeed({} as never),
                ),
              ),
            getThreadShell: () =>
              Ref.modify(shellProjects, ([next, ...rest]) => [threadShell(next ?? promoted), rest]),
          }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const threadId = ThreadId.make("thread:promoted-during-run");
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:promoted-during-run"),
        title: "Check in",
        prompt: "Check progress",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: promoted,
        threadId,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });

      const result = yield* service.runNow({ id: task.id });

      assert.equal(result.threadId, threadId);
      const attempts = yield* Ref.get(sends);
      assert.deepEqual(
        attempts.map((attempt) => attempt.projectId),
        [promoted, scratch, promoted],
      );
      assert.equal(new Set(attempts.map((attempt) => attempt.commandId)).size, 1);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a task read sees a change that commits while its routine read waits", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const routines = yield* BotRoutineStore.BotRoutineStore;
    // The read after the save stands in for the run's last check before dispatch.
    const changed = yield* Ref.make(false);
    const inTaskRead = Effect.currentSpan.pipe(
      Effect.map((span) => {
        let current: Option.Option<{ readonly name?: string; readonly parent?: unknown }> =
          Option.some(span);
        while (Option.isSome(current)) {
          if (current.value.name === "ScheduledTaskService.findStoredTask") return true;
          current = (current.value.parent ?? Option.none()) as typeof current;
        }
        return false;
      }),
      Effect.orElseSucceed(() => false),
    );
    const layer = ScheduledTaskService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ManagedPolicy.layerTest(),
          Layer.succeed(BotRoutineStore.BotRoutineStore, {
            ...routines,
            // A read that waited for a change in flight returns after that change committed.
            get: (id) =>
              Effect.gen(function* () {
                const saved = yield* sql`SELECT 1 FROM scheduled_tasks WHERE task_id = ${id}`;
                if (
                  (yield* inTaskRead) &&
                  saved.length > 0 &&
                  !(yield* Ref.getAndSet(changed, true))
                )
                  yield* sql`UPDATE scheduled_tasks SET enabled = 0 WHERE task_id = ${id}`;
                return yield* routines.get(id);
              }),
          }),
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ThreadManagementService.ThreadManagementService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            isScratchProject: () => Effect.succeed(false),
          }),
          NodeCrypto.layer,
          Scheduler.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        id: ScheduledTaskId.make("task:paused-during-read"),
        title: "Check in",
        prompt: "Check progress",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: ProjectId.make("project:test"),
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      assert.isTrue(yield* Ref.get(changed));
      assert.isFalse(task.enabled);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  ["client Run now", false],
  ["MCP Run now", true],
] as const)(
  "clears the running mark when %s is interrupted immediately after the write",
  ([, authorize]) =>
    Effect.gen(function* () {
      const layer = ScheduledTaskService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ManagedPolicy.layerTest(),
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
            Layer.mock(ThreadManagementService.ThreadManagementService)({}),
            Layer.mock(SecretRequests.SecretRequests)({}),
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: "/projects",
              isScratchProject: () => Effect.succeed(false),
            }),
            NodeCrypto.layer,
            Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.upsert({
          id: ScheduledTaskId.make("task:interrupted-after-mark"),
          title: "Check in",
          prompt: "Check progress",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId: ProjectId.make("project:test"),
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        const all = NodeSqlite.StatementSync.prototype.all;
        let interrupted = false;
        using _mark = vi
          .spyOn(NodeSqlite.StatementSync.prototype, "all")
          .mockImplementation(function (
            this: NodeSqlite.StatementSync,
            ...params: Parameters<typeof all>
          ) {
            const rows = all.apply(this, params);
            if (this.sourceSQL.includes("last_run_status = 'running',")) {
              interrupted = true;
              Fiber.getCurrent()?.interruptUnsafe();
            }
            return rows;
          });
        const exit = yield* service
          .runNow(
            { id: task.id },
            authorize ? { requestedIn: null, authorize: () => Effect.void } : undefined,
          )
          .pipe(Effect.forkChild, Effect.flatMap(Fiber.await));
        assert.isTrue(interrupted);
        assert.isTrue(Exit.hasInterrupts(exit));
        assert.equal((yield* service.list()).tasks[0]?.lastRunStatus, "failed");
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
