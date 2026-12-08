import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  EventId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  type ModelSelection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

// Fork-only tests, kept out of SteeringCompletion.integration.test.ts so upstream changes there don't conflict.
// The helpers they share are copies: importing a test file would register its tests again.
const instanceId = ProviderInstanceId.make("codex");

const runSelection = {
  instanceId,
  model: "test-model",
  options: [{ id: "effort", value: "xhigh" }],
};

const nextTurnSelectionHarness = Effect.fn("nextTurnSelectionHarness")(function* (
  name: string,
  canRestart = false,
  canSteer = true,
  interruptTurn: Effect.Effect<void> = Effect.void,
  steeringAcceptsAttachments = true,
  nativeGoals?: boolean,
  onSteer: (
    turn: ProviderAdapter.ProviderAdapterV2SteerInput,
  ) => Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error> = () => Effect.void,
  extraAdapters: ReadonlyArray<ProviderAdapter.ProviderAdapterV2["Service"]> = [],
  needsOwnTurn?: ProviderAdapter.ProviderAdapterV2["Service"]["needsOwnTurn"],
  wrapProjectionStore?: NonNullable<
    Parameters<typeof ProviderReplayHarness.layerWithRegistry>[2]
  >["wrapProjectionStore"],
) {
  const driver = ProviderDriverKind.make(nativeGoals === undefined ? "codex" : "opencode");
  const cwd = yield* checkpointWorkspace(name);
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
  const steered: string[] = [];
  const steeredSelections: Array<ModelSelection | undefined> = [];
  const interrupted: ProviderTurnId[] = [];
  const capabilities = {
    ...CodexProviderCapabilitiesV2,
    turns: {
      ...CodexProviderCapabilitiesV2.turns,
      supportsActiveSteering: canSteer,
      supportsSteeringByInterruptRestart: canRestart,
      activeSteeringAcceptsAttachments: steeringAcceptsAttachments,
      ...(nativeGoals === undefined ? {} : { supportsNativeGoals: nativeGoals }),
    },
  };
  const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    ...(needsOwnTurn === undefined ? {} : { needsOwnTurn }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const turnUpdated = (
          turn: ProviderAdapter.ProviderAdapterV2TurnInput,
          status: "running" | "interrupted",
        ) =>
          Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: {
              id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
              providerThreadId: turn.providerThread.id,
              nodeId: turn.rootNodeId,
              runAttemptId: turn.attemptId,
              nativeTurnRef: {
                driver,
                nativeId: `native:${turn.attemptId}`,
                strength: "strong",
              },
              ordinal: turn.providerTurnOrdinal,
              status,
              startedAt: now,
              completedAt: status === "running" ? null : now,
            },
          });
        const startTurn = (turn: ProviderAdapter.ProviderAdapterV2TurnInput) =>
          Effect.gen(function* () {
            started.push(turn);
            yield* turnUpdated(turn, "running");
          });
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: runSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn,
          compactThread: startTurn,
          steerTurn: (turn) =>
            Effect.sync(() => {
              steered.push(turn.message.text);
              steeredSelections.push(turn.modelSelection);
            }).pipe(Effect.andThen(onSteer(turn))),
          interruptTurn: ({ providerTurnId }) =>
            Effect.sync(() => {
              interrupted.push(providerTurnId);
            }).pipe(
              Effect.andThen(interruptTurn),
              Effect.andThen(
                Effect.forEach(
                  started.filter(
                    (turn) =>
                      ProviderTurnId.make(`provider-turn:${turn.attemptId}`) === providerTurnId,
                  ),
                  (turn) =>
                    turnUpdated(turn, "interrupted").pipe(
                      Effect.andThen(
                        Queue.offer(events, {
                          type: "turn.terminal",
                          driver,
                          providerThreadId: turn.providerThread.id,
                          providerTurnId,
                          runOrdinal: turn.runOrdinal,
                          status: "interrupted",
                          failure: null,
                          threadDisposition: "reusable",
                        }),
                      ),
                    ),
                  { discard: true },
                ),
              ),
            ),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerFromAdapters([adapter, ...extraAdapters]),
    {
      runEffectWorker: false,
      ...(wrapProjectionStore === undefined ? {} : { wrapProjectionStore }),
    },
  );
  const startFirstTurn = Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId: ProjectId.make(`project:${name}`),
      title: "Steer with changed options",
      modelSelection: runSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    const running = yield* orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("first"),
      threadId,
      messageId: MessageId.make("message:first"),
      text: "first",
      attachments: [],
      modelSelection: runSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* worker.drain();
    yield* Fiber.join(running);
    // Ingestion checks turn ownership under this lock after committing the running turn.
    yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(threadId, Effect.void);
    return threadId;
  });
  return { cwd, events, started, steered, steeredSelections, interrupted, layer, startFirstTurn };
});

it.effect.each(
  (["thread.stop", "run.interrupt"] as const).flatMap((type) =>
    (["alive", "lost before stop", "lost after stop"] as const).map((session) => ({
      type,
      session,
    })),
  ),
)(
  "$type during a steering restart returns the provider thread to idle once the superseded turn stops (session $session)",
  ({ type, session }) =>
    Effect.gen(function* () {
      const { started, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        `stop-during-restart-${type}-${session.replaceAll(" ", "-")}`,
        true,
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        // The process exits before the superseded turn reports an end, so no terminal follows.
        const loseSession = providerSessions.release({
          providerSessionId: first.providerThread.providerSessionId!,
          reason: "runtime_error",
          detail: "Provider process exited.",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("restart"),
          threadId,
          messageId: MessageId.make("message:restart"),
          text: "restart",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "restart_active", targetRunId: first.runId },
          createdBy: "user",
          creationSource: "web",
        });
        const idle = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) => event.type === "provider-thread.updated" && event.payload.status === "idle",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        if (session === "lost before stop") yield* loseSession;
        // Stop lands before the worker runs the restart, while the superseded turn still runs.
        const stop = { commandId: CommandId.make("stop"), threadId };
        yield* orchestrator.dispatch(
          type === "run.interrupt" ? { ...stop, type, runId: first.runId } : { ...stop, type },
        );
        if (session !== "lost before stop") {
          assert.deepEqual(
            (yield* orchestrator.getThreadProjection(threadId)).providerThreads.map(
              (providerThread) => providerThread.status,
            ),
            ["active"],
          );
        }
        if (session === "lost after stop") yield* loseSession;
        yield* worker.drain();
        yield* Fiber.join(idle);

        const stopped = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(
          started.map((turn) => turn.message.text),
          ["first"],
        );
        assert.deepEqual(
          stopped.runs.map((run) => run.status),
          ["interrupted"],
        );
        // A turn its lost session never ended is repaired by the thread's next start.
        assert.deepEqual(
          stopped.providerTurns.map((turn) => turn.status),
          [session === "lost after stop" ? "running" : "interrupted"],
        );
        assert.deepEqual(
          stopped.providerThreads.map((providerThread) => providerThread.status),
          ["idle"],
        );
      }).pipe(Effect.provide(layer));
    }),
);

const claudeSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-test",
};

const claudeAdapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
  instanceId: claudeSelection.instanceId,
  driver: ProviderDriverKind.make("claudeAgent"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("the Claude instance never starts a turn here"),
};

it.effect.each([{ check: "terminal selection", session: "alive" }] as const)(
  "cross-provider restart Stop: $check (original session $session)",
  ({ check }) =>
    Effect.gen(function* () {
      const settlementRead = yield* Deferred.make<void>();
      const { started, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        `handoff-stop-${check.replaceAll(" ", "-")}`,
        true,
        true,
        Effect.void,
        true,
        undefined,
        undefined,
        [claudeAdapter],
        undefined,
        (store) => ({
          ...store,
          getThreadRecords: (threadId, records, scope) =>
            store
              .getThreadRecords(threadId, records, scope)
              .pipe(
                Effect.tap(() =>
                  scope?.providerTurnThreadIds === undefined
                    ? Effect.void
                    : Deferred.succeed(settlementRead, undefined),
                ),
              ),
        }),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        const oldThread = first.providerThread;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("restart-to-claude"),
          threadId,
          messageId: MessageId.make("message:restart-to-claude"),
          text: "restart on Claude",
          attachments: [],
          modelSelection: claudeSelection,
          dispatchMode: { type: "restart_active", targetRunId: first.runId },
          createdBy: "user",
          creationSource: "web",
        });
        const handedOff = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(handedOff.runs[0]?.status, "starting");
        assert.notEqual(handedOff.runs[0]?.providerThreadId, oldThread.id);
        assert.equal(handedOff.thread.activeProviderThreadId, handedOff.runs[0]?.providerThreadId);

        yield* orchestrator.dispatch({
          type: "thread.stop",
          commandId: CommandId.make("stop"),
          threadId,
        });
        yield* worker.drain();
        yield* Deferred.await(settlementRead);
        yield* (yield* ThreadCommandExecutor.ThreadCommandExecutor).withLock(threadId, Effect.void);
        const stopped = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(stopped.runs[0]?.status, "interrupted");
        assert.equal(
          stopped.thread.activeProviderThreadId,
          handedOff.thread.activeProviderThreadId,
        );
        assert.equal(started.length, 1);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("Stop terminal settlement preserves a provider selected after its guard read", () =>
  Effect.gen(function* () {
    const competingWriteCommitted = yield* Deferred.make<void>();
    let writeCompetingSnapshot: Effect.Effect<void> | undefined;
    const { started, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
      "stop-terminal-settlement-selection-race",
      true,
      true,
      Effect.void,
      true,
      undefined,
      undefined,
      [],
      undefined,
      (store) => ({
        ...store,
        getThreadRecords: (threadId, records, scope) =>
          store.getThreadRecords(threadId, records, scope).pipe(
            Effect.tap(() => {
              if (
                scope?.providerTurnThreadIds === undefined ||
                writeCompetingSnapshot === undefined
              ) {
                return Effect.void;
              }
              const write = writeCompetingSnapshot;
              writeCompetingSnapshot = undefined;
              return write.pipe(
                Effect.andThen(Deferred.succeed(competingWriteCommitted, undefined)),
              );
            }),
          ),
      }),
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const sink = yield* EventSink.EventSinkV2;
      const commands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const threadId = yield* startFirstTurn;
      const first = started[0]!;
      const otherThreadId = ProviderThreadId.make("provider-thread:competing-snapshot");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("restart"),
        threadId,
        messageId: MessageId.make("message:restart"),
        text: "restart",
        attachments: [],
        modelSelection: runSelection,
        dispatchMode: { type: "restart_active", targetRunId: first.runId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stop"),
        threadId,
      });
      const stopped = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(stopped.runs[0]?.status, "interrupted");
      assert.equal(stopped.thread.activeProviderThreadId, first.providerThread.id);
      assert.equal(stopped.providerThreads[0]?.status, "active");

      writeCompetingSnapshot = Effect.gen(function* () {
        const now = yield* DateTime.now;
        yield* sink.write({
          events: [
            {
              id: EventId.make("competing-provider-thread-update"),
              type: "provider-thread.updated",
              threadId,
              occurredAt: now,
              payload: {
                ...first.providerThread,
                id: otherThreadId,
                status: "idle",
                updatedAt: now,
              },
            },
          ],
        });
        assert.equal(
          (yield* orchestrator.getThreadProjection(threadId)).thread.activeProviderThreadId,
          otherThreadId,
        );
      }).pipe(Effect.orDie);

      yield* worker.drain();
      yield* Deferred.await(competingWriteCommitted);
      yield* commands.withLock(threadId, Effect.void);
      const settled = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(settled.thread.activeProviderThreadId, otherThreadId);
    }).pipe(Effect.provide(layer));
  }),
);

const goalHarness = Effect.fn("goalHarness")(function* (
  name: string,
  nativeGoals?: boolean,
  needsOwnTurn?: ProviderAdapter.ProviderAdapterV2["Service"]["needsOwnTurn"],
) {
  const harness = yield* nextTurnSelectionHarness(
    name,
    false,
    true,
    Effect.void,
    true,
    nativeGoals,
    undefined,
    [],
    needsOwnTurn,
  );
  const send = (id: string, text: string, delivery: "queue" | "auto", freshContext = false) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(id),
        threadId: ThreadId.make(`thread:${name}`),
        messageId: MessageId.make(`message:${id}`),
        text,
        attachments: [],
        modelSelection: runSelection,
        ...(freshContext ? { freshContext } : {}),
        ...(delivery === "queue"
          ? { dispatchMode: { type: "queue_after_active" } }
          : { dispatchMode: { type: "start_immediately" }, deliveryIntent: "auto" }),
        createdBy: "user",
        creationSource: "web",
      });
    });
  const read = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const projection = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(threadId);
      const textOf = (run: (typeof projection.runs)[number]) =>
        projection.messages.find((message) => message.id === run.userMessageId)?.text;
      return {
        queue: projection.runs
          .filter((run) => run.status === "queued")
          .toSorted((left, right) => (left.queuePosition ?? 0) - (right.queuePosition ?? 0))
          .map(textOf),
        started: harness.started.map((turn) => turn.message.text),
        stopRequested: projection.turnItems.some(
          (item) =>
            item.type === "run_interrupt_request" && item.runId === harness.started[0]?.runId,
        ),
      };
    });
  return { ...harness, send, read };
});

it.effect("shows a steer that could not be delivered as not sent, next to the message", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { layer, started, startFirstTurn } =
        yield* nextTurnSelectionHarness("steering-delivery-fail");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = yield* startFirstTurn;
        const messageId = MessageId.make("message:undelivered-steer");
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("steer"),
          threadId,
          messageId,
          text: "late steer",
          attachments: [],
          dispatchMode: { type: "steer_active", targetRunId: started[0]!.runId },
          createdBy: "user",
          creationSource: "web",
        });
        const failure = {
          class: "validation_error",
          message: "codex is turned off for this project, so this message was not sent.",
          code: "provider_instance_disabled",
          retryable: false,
        } as const;
        yield* orchestrator.dispatch({
          type: "message.delivery.fail",
          commandId: CommandId.make("steer-failed"),
          threadId,
          messageId,
          failure,
        });

        const projection = yield* orchestrator.getThreadProjection(threadId);
        const steer = projection.turnItems.find(
          (item) => item.type === "user_message" && item.messageId === messageId,
        );
        const notSent = projection.turnItems.find((item) => item.type === "error");
        assert.equal(steer?.type === "user_message" ? steer.text : undefined, "late steer");
        assert.deepEqual(
          notSent?.type === "error"
            ? { runId: notSent.runId, title: notSent.title, failure: notSent.failure }
            : undefined,
          { runId: steer?.runId ?? null, title: "Message not sent", failure },
        );
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect("a Bot maintenance compaction still starting gives way to a message, which runs", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { cwd, layer, send, started } = yield* goalHarness("compact-during-start");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make("thread:compact-during-start");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("project:compact-during-start"),
          title: "Compaction during start",
          modelSelection: runSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        const messageStarting = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.payload.status === "starting" &&
              event.payload.userMessageId === "message:after",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped({ startImmediately: true }),
        );
        const compactionId = `bot-maintenance:compact:${threadId}:1`;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(compactionId),
          threadId,
          messageId: MessageId.make(compactionId),
          text: "/compact",
          attachments: [],
          modelSelection: runSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "system",
          creationSource: "server",
        });
        yield* send("after", "Plan tomorrow.", "auto");
        yield* worker.drain();
        yield* Fiber.join(messageStarting);
        yield* worker.drain();

        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(
          projection.runs.find((run) => run.userMessageId === compactionId)?.status,
          "interrupted",
        );
        // The provider never compacted; its one turn is the message, after the usual history.
        assert.lengthOf(started, 1);
        assert.isTrue(started[0]!.message.text.endsWith("User message:\nPlan tomorrow."));
      }).pipe(Effect.provide(layer));
    }),
  ),
);
