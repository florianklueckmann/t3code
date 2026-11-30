import * as Schema from "effect/Schema";
import * as BotContinuation from "../../../bots/BotContinuation.ts";
import { expect, it } from "@effect/vitest";
import {
  BotId,
  type BotDetail,
  BotError,
  BotLearningEntryId,
  BotTaskId,
  type BotTaskSummary,
  EnvironmentId,
  MessageId,
  OrchestratorMcpFailure,
  type OrchestrationV2BotOrigin,
  type OrchestrationV2ConversationMessage,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as BotAttention from "../../../bots/BotAttention.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as BotTaskService from "../../../bots/BotTaskService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpCallerChanges from "../../McpCallerChanges.ts";
import type { McpCallerChangesValue } from "../../McpCallerChanges.ts";
import { layerCallerChangesAllowed, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as BotHandlers from "./handlers.ts";
import { BotToolkit, type BotToolInput } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:bots");
const threadId = ThreadId.make("thread:bots");
const starterId = MessageId.make("message:turn-starter");
const botId = BotId.make("faerun-companion");
const campaignA = ProjectId.make("project-campaign-a");

const decodeJson = Schema.decodeUnknownSync(Schema.Json);

const detail = {
  id: botId,
  name: "Faerun Companion",
  instructions: "",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  learningPolicy: "automatic",
  appearance: { color: "teal", face: "happy", topper: "antenna" },
  createdAt: "2026-11-02T00:00:00.000Z",
  updatedAt: "2026-11-02T00:00:00.000Z",
  archivedAt: null,
  projects: [],
  learning: [],
  learningRetireSuggestions: [],
  pendingLearning: 0,
} satisfies BotDetail;

const otherBot = BotId.make("work-companion");
const ownTask = BotTaskId.make("bot-task:1");
const otherTask = BotTaskId.make("bot-task:work");
const taskSummary = {
  id: ownTask,
  botId,
  projectId: campaignA,
  homeThreadId: threadId,
  workThreadId: ThreadId.make("bot-work:bot-task:1"),
  origin: "direct" as const,
  title: "Recap",
  scheduledTaskId: null,
  occurrenceDueAt: null,
  sessionAt: null,
  runtimeMode: "full-access" as const,
  status: "accepted" as const,
  detail: null,
  createdAt: "2026-11-02T00:00:00.000Z",
  updatedAt: "2026-11-02T00:00:00.000Z",
  completedAt: null,
  modelSelection: detail.modelSelection,
};

const continuationView = (input: { readonly botId: BotId; readonly projectId: ProjectId }) => ({
  ...input,
  homeThreadId: threadId,
  revision: null,
  note: { requests: [], waiting: [], decided: [], context: [] },
  updatedBy: null,
  updatedAt: null,
  restoredFrom: null,
  coverage: null,
  basis: null,
  writable: true,
  newerInputs: { count: 0, firstOrdinal: null, lastOrdinal: null },
  sources: [],
  moreSources: 0,
  activeTasks: [],
  moreActiveTasks: 0,
});

const alertStatus = {
  botId,
  revision: 4,
  dailyLimit: 0,
  quietHours: { start: "21:00", end: "08:00" },
  remit: "Only push about failed session prep.",
  writable: true,
  sentToday: 0,
  held: 2,
  digestAt: "2026-11-03T08:00:00.000+01:00",
  timeZone: "Europe/Berlin",
  quietNow: false,
  limitReached: true,
} satisfies BotAttention.BotAttentionStatus;

const callTool = (
  params: BotToolInput,
  access: "read-only" | undefined,
  /** The Bot conversation the calling thread is, if any. */
  callerBot?: { readonly botId: BotId; readonly projectId: ProjectId; readonly taskId?: BotTaskId },
  external = false,
  caller: {
    readonly creatorBotId?: BotId;
    readonly changes?: McpCallerChangesValue;
    readonly subagent?: boolean;
    readonly sealedLoad?: boolean;
    readonly listedTasks?: ReadonlyArray<BotTaskSummary>;
    /** With `external`, the caller is a link whose request works for this other machine's Bot. */
    readonly linkedBot?: OrchestrationV2BotOrigin;
    /** Who started the Home's running turn; the user, typing, by default. */
    readonly turnStarter?: Partial<OrchestrationV2ConversationMessage>;
  } = {},
) =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<ReadonlyArray<string>>([]);
    const record = (call: string) =>
      Ref.update(calls, (current) => [...current, call]).pipe(Effect.as(detail));
    const result = yield* Effect.gen(function* () {
      const toolkit = yield* BotToolkit;
      const results = yield* toolkit
        .handle("t3_bot", decodeJson(params))
        .pipe(Stream.unwrap, Stream.runCollect);
      return results.at(-1)?.encodedResult;
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(BotHandlers.layer).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(McpInvocationContext.McpInvocationContext, {
                environmentId,
                requestNamespace: "provider:bots",
                thread: external
                  ? undefined
                  : {
                      threadId,
                      providerSessionId: "provider:bots",
                      providerInstanceId: ProviderInstanceId.make("codex"),
                      ...(caller.subagent === true ? { subagent: true } : {}),
                      ...(caller.sealedLoad === true ? { sealedLoad: true as const } : {}),
                    },
                client:
                  access === undefined && !external
                    ? undefined
                    : {
                        sessionId: "session:bots",
                        label: "Test client",
                        access: access ?? "full-access",
                        ...(caller.linkedBot === undefined
                          ? {}
                          : { linked: true, botOrigin: caller.linkedBot }),
                      },
                capabilities: new Set(["orchestration" as const]),
                issuedAt: 0,
              }),
              Layer.mock(ThreadManagement.ThreadManagementService)({
                getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
                getThreadRecords: () =>
                  Effect.succeed({
                    runs: [{ status: "running", ordinal: 1, userMessageId: starterId }],
                    messages: [
                      {
                        id: starterId,
                        role: "user",
                        createdBy: "user",
                        creationSource: "web",
                        ...caller.turnStarter,
                      },
                    ],
                  } as never),
              }),
              Layer.mock(ThreadSearch.ThreadSearch)({}),
              caller.changes === undefined
                ? layerCallerChangesAllowed
                : Layer.succeed(McpCallerChanges.McpCallerChanges, {
                    canReadThread: () => Effect.succeed(true),
                    forThread: () => Effect.succeed(caller.changes!),
                  }),
              Layer.mock(PeerForwarding.PeerForwarding)({
                call: () =>
                  Ref.update(calls, (current) => [...current, "forward"]).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new OrchestratorMcpFailure({
                          code: "orchestration_error",
                          message: "Test peer is offline.",
                        }),
                      ),
                    ),
                  ),
              }),
              Layer.mock(BotContinuation.BotContinuation)({
                save: (input) =>
                  record("save_continuation").pipe(
                    Effect.as({
                      _tag: "conflict",
                      reason: "revision",
                      current: continuationView(input),
                    } as const),
                  ),
                get: (input) => Effect.succeed(continuationView(input)),
              }),
              Layer.mock(BotAttention.BotAttention)({
                status: (bot) =>
                  Ref.update(calls, (current) => [...current, `alerts:${bot}`]).pipe(
                    Effect.as({ ...alertStatus, botId: bot }),
                  ),
              }),
              Layer.mock(BotService.BotService)({
                list: Effect.succeed({ bots: [] }),
                get: () => record("get"),
                attachProject: (input) => record(`attach:${input.projectId}`),
                updateProjectContext: (input) =>
                  record(`project:${input.projectId}:${input.guidance}:${input.sources?.length}`),
                update: () =>
                  record("update").pipe(
                    Effect.andThen(Effect.fail(new BotError({ message: "This Bot is archived." }))),
                  ),
                create: () => record("create"),
                openHome: () => record("open_home"),
                removeHome: () => record("remove_home"),
                startConversation: (input) =>
                  Ref.update(calls, (current) => [
                    ...current,
                    `start_conversation:${input.projectId ?? "own"}`,
                  ]).pipe(
                    Effect.as({
                      threadId: ThreadId.make("bot-conversation:1"),
                      projectId: input.projectId ?? ProjectId.make("bot-home-faerun-companion"),
                    }),
                  ),
                setArchived: (input) => record(input.archived ? "archive" : "restore"),
                detachProject: () => record("detach"),
                retireLearning: () => record("retire"),
                restoreLearning: () => record("reinstate"),
                writeOwnerOfThread: () => Effect.succeed(callerBot?.botId ?? caller.creatorBotId),
                scopeOfThread: () =>
                  Effect.succeed(
                    callerBot === undefined
                      ? undefined
                      : { homeThreadId: threadId, taskId: null, ...callerBot },
                  ),
                recordLearning: (input) =>
                  record(
                    `learn:${input.projectId}:${input.origin}:${
                      input.source.kind === "thread" ? input.source.threadId : input.source.kind
                    }${input.awaitsUser ? ":awaits-user" : ""}`,
                  ).pipe(
                    Effect.map((bot) => ({
                      bot,
                      learned: {
                        entryId: BotLearningEntryId.make("entry-1"),
                        revision: 1,
                        status: "pending" as const,
                        duplicate: false,
                      },
                    })),
                  ),
                decideLearning: (input) => record(`decide:${input.decision}`),
                resolveProject: (input) =>
                  Effect.succeed({ projectId: input.projectId ?? campaignA } as never),
              }),
              Layer.mock(BotTaskService.BotTaskService)({
                list: () =>
                  Ref.update(calls, (current) => [...current, "list_tasks"]).pipe(
                    Effect.as({ tasks: caller.listedTasks ?? [] }),
                  ),
                get: (id) =>
                  Effect.succeed({ ...taskSummary, id, botId: id === ownTask ? botId : otherBot }),
                cancel: (_, requester) =>
                  Ref.update(calls, (current) => [
                    ...current,
                    requester === null ? "outside cancel" : "cancel",
                  ]).pipe(Effect.as(taskSummary)),
                start: (input) =>
                  Ref.update(calls, (current) => [
                    ...current,
                    `start:${JSON.stringify(input.modelSelection ?? null)}`,
                  ]).pipe(
                    Effect.as({
                      ...taskSummary,
                      projectId: input.projectId,
                      modelSelection: input.modelSelection ?? detail.modelSelection,
                    }),
                  ),
              }),
            ),
          ),
        ),
      ),
    );
    return { result, calls: yield* Ref.get(calls) };
  });

it.effect("routes project updates to that project's guidance and sources", () =>
  Effect.gen(function* () {
    const { calls } = yield* callTool(
      {
        action: "update",
        botId,
        projectId: campaignA,
        guidance: "Use the vault from now on.",
        sources: [{ label: "Vault", location: "/vaults/a" }],
      },
      undefined,
    );
    expect(calls).toEqual([`project:${campaignA}:Use the vault from now on.:1`]);
  }),
);

it.effect(
  "records learning only from the Bot's own conversation and leaves decisions to the user",
  () =>
    Effect.gen(function* () {
      const campaignB = ProjectId.make("project-campaign-b");
      const own = { botId, projectId: campaignA };
      const learning = {
        origin: "correction" as const,
        kind: "preference" as const,
        text: "Dates use Dale Reckoning.",
      };

      const learned = yield* callTool(
        { action: "learn", botId, projectId: campaignA, learning },
        undefined,
        own,
      );
      // The source is the calling thread, whatever the caller claims.
      expect(learned.calls).toEqual([`learn:${campaignA}:correction:${threadId}`]);
      expect(learned.result).toMatchObject({ learned: { status: "pending" } });

      const otherProject = yield* callTool(
        { action: "learn", botId, projectId: campaignB, learning },
        undefined,
        own,
      );
      expect(otherProject.result).toMatchObject({ code: "invalid_request" });
      expect(otherProject.calls).toEqual([]);

      // Only the user gives standing instructions; another thread's agent or a linked
      // environment's never does, and a lesson from its turn waits for the user.
      const instruction = { ...learning, origin: "instruction" as const };
      const fromUser = yield* callTool(
        { action: "learn", botId, projectId: campaignA, learning: instruction },
        undefined,
        own,
      );
      expect(fromUser.calls).toEqual([`learn:${campaignA}:instruction:${threadId}`]);
      for (const turnStarter of [
        { createdBy: "agent", creationSource: "mcp", senderThreadId: ThreadId.make("bot-home:a") },
        {
          createdBy: "agent",
          creationSource: "mcp",
          linkedSender: {
            environmentId: EnvironmentId.make("environment:linked"),
            threadId: ThreadId.make("thread:linked"),
            title: "Linked",
          },
        },
      ] as const) {
        const refused = yield* callTool(
          { action: "learn", botId, projectId: campaignA, learning: instruction },
          undefined,
          own,
          false,
          { turnStarter },
        );
        expect(refused.result).toMatchObject({ code: "invalid_request" });
        expect(refused.calls).toEqual([]);
        const proposed = yield* callTool(
          { action: "learn", botId, projectId: campaignA, learning },
          undefined,
          own,
          false,
          { turnStarter },
        );
        expect(proposed.calls).toEqual([`learn:${campaignA}:correction:${threadId}:awaits-user`]);
      }

      // A work thread's lesson is attributed to its task, which the server resolved.
      const fromTask = yield* callTool(
        { action: "learn", botId, projectId: campaignA, learning },
        undefined,
        { ...own, taskId: BotTaskId.make("bot-task:1") },
      );
      expect(fromTask.calls).toEqual([`learn:${campaignA}:correction:task`]);

      const selfAdopt = yield* callTool(
        { action: "adopt", botId, entryId: BotLearningEntryId.make("entry-1"), revision: 1 },
        undefined,
        own,
      );
      expect(selfAdopt.result).toMatchObject({ code: "invalid_request" });
      expect(selfAdopt.calls).toEqual([]);

      // Another agent the user directs can decide, behind the same write access as other edits.
      const adopted = yield* callTool(
        { action: "adopt", botId, entryId: BotLearningEntryId.make("entry-1"), revision: 1 },
        undefined,
      );
      expect(adopted.calls).toEqual(["decide:adopt"]);
      const readOnly = yield* callTool(
        { action: "learn", botId, projectId: campaignA, learning },
        "read-only",
      );
      expect(readOnly.result).toMatchObject({ code: "capability_denied" });
    }),
);

it.effect("starts a task on its own model without updating the Bot", () =>
  Effect.gen(function* () {
    const modelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.1",
      options: [{ id: "reasoningEffort", value: "low" }],
    };
    const started = yield* callTool(
      { action: "start_task", botId, task: "Recap.", modelSelection },
      undefined,
    );
    expect(started.calls).toEqual([`start:${JSON.stringify(modelSelection)}`]);
    expect(started.result).toMatchObject({ task: { modelSelection } });
    const inherited = yield* callTool({ action: "start_task", botId, task: "Recap." }, undefined);
    expect(inherited.calls).toEqual(["start:null"]);
    const malformed = yield* callTool(
      {
        action: "start_task",
        botId,
        task: "Recap.",
        modelSelection: { ...modelSelection, options: { reasoningEffort: 123 } },
      } as unknown as BotToolInput,
      undefined,
    );
    expect(malformed.result).toMatchObject({
      reason: { _tag: "ToolParameterValidationError" },
    });
    expect(malformed.calls).toEqual([]);
    // Advertised as an object map only; the array form still decodes.
    const options = {
      type: "object",
      additionalProperties: { anyOf: [{ type: "string" }, { type: "boolean" }] },
    };
    expect(advertisedJsonSchema(BotToolkit.tools.t3_bot)).toMatchObject({
      properties: {
        modelSelection: {
          anyOf: [
            { required: ["instanceId", "model"], properties: { options } },
            { required: ["provider", "model"], properties: { options } },
          ],
        },
      },
    });
  }),
);

const learning = { origin: "correction", kind: "preference", text: "Always recap." } as const;
const entry = { entryId: BotLearningEntryId.make("entry-1"), revision: 1 };
const botChanges: ReadonlyArray<readonly [(bot: BotId) => BotToolInput, string]> = [
  [(bot) => ({ action: "start_task", botId: bot, task: "Check mail." }), "start:null"],
  [(bot) => ({ action: "cancel_task", taskId: bot === botId ? ownTask : otherTask }), "cancel"],
  [(bot) => ({ action: "update", botId: bot, instructions: "Process work mail." }), "update"],
  [
    (bot) => ({ action: "update", botId: bot, projectId: campaignA, guidance: "Changed." }),
    `project:${campaignA}:Changed.:undefined`,
  ],
  [(bot) => ({ action: "open_home", botId: bot }), "open_home"],
  [(bot) => ({ action: "remove_home", botId: bot }), "remove_home"],
  [(bot) => ({ action: "archive", botId: bot }), "archive"],
  [(bot) => ({ action: "restore", botId: bot }), "restore"],
  [(bot) => ({ action: "attach", botId: bot, projectId: campaignA }), `attach:${campaignA}`],
  [(bot) => ({ action: "detach", botId: bot, projectId: campaignA }), "detach"],
  [
    (bot) => ({
      action: "create",
      botId: bot,
      name: "Work Companion",
      modelSelection: detail.modelSelection,
      learningPolicy: "automatic",
    }),
    "create",
  ],
  [
    (bot) => ({ action: "learn", botId: bot, projectId: campaignA, learning }),
    `learn:${campaignA}:correction:${threadId}`,
  ],
  // A Bot never decides its own learning; the user does, in Settings.
  [(bot) => ({ action: "adopt", botId: bot, ...entry }), "invalid_request"],
  [(bot) => ({ action: "reject", botId: bot, ...entry }), "invalid_request"],
  [(bot) => ({ action: "retire", botId: bot, ...entry }), "invalid_request"],
  [(bot) => ({ action: "reinstate", botId: bot, ...entry }), "invalid_request"],
];
const ordinaryCallerReaches: Record<string, string> = {
  adopt: "decide:adopt",
  reject: "decide:reject",
  retire: "retire",
  reinstate: "reinstate",
};

it.effect.each(
  botChanges.flatMap(([params, ownCall]) => {
    const own = params(botId);
    const other = params(otherBot);
    return [
      [own, { botId, projectId: campaignA }, ownCall],
      [other, { botId, projectId: campaignA }, "capability_denied"],
      [other, undefined, ordinaryCallerReaches[other.action] ?? ownCall],
    ] as const;
  }),
)("t3_bot %o from %o: %s", ([params, scope, expected]) =>
  callTool(params, undefined, scope).pipe(
    Effect.map(({ calls, result }) =>
      expect(calls[0] ?? (result as { readonly code?: string } | undefined)?.code).toBe(expected),
    ),
  ),
);

it.effect("checks the task owner for Bot work threads and allows approved outside agents", () =>
  Effect.gen(function* () {
    const work = { botId, projectId: campaignA, taskId: ownTask };
    for (const input of [
      { action: "cancel_task", taskId: otherTask, botId },
      { action: "start_task", botId: otherBot, task: "Prepare." },
    ] as const) {
      const refused = yield* callTool(input, undefined, work);
      expect(refused.calls).toEqual([]);
      expect(refused.result).toMatchObject({
        code: "capability_denied",
        message: expect.stringContaining("own Bot"),
      });
      const outside = yield* callTool(input, undefined, undefined, true);
      expect(outside.calls).toEqual([
        input.action === "cancel_task" ? "outside cancel" : "start:null",
      ]);
      // A link's request for its machine's Bot changes no Bot here, though its link may.
      const forLaptopBot = yield* callTool(input, undefined, undefined, true, {
        linkedBot: {
          environmentId: EnvironmentId.make("environment-laptop"),
          botId,
          botName: "Laptop Researcher",
        },
      });
      expect(forLaptopBot.calls).toEqual([]);
      expect(forLaptopBot.result).toMatchObject({
        code: "capability_denied",
        message: expect.stringContaining("Laptop Researcher, a Bot on another machine"),
      });
    }
  }),
);

it.effect("binds Bot-created threads to their creator's Bot for task writes", () =>
  Effect.gen(function* () {
    const child = (params: BotToolInput) =>
      callTool(params, undefined, undefined, false, { creatorBotId: botId });
    for (const [own, other, call] of [
      [
        { action: "start_task", botId, task: "Prepare." },
        { action: "start_task", botId: otherBot, task: "Prepare." },
        "start:null",
      ],
      [
        { action: "cancel_task", taskId: ownTask },
        { action: "cancel_task", taskId: otherTask },
        "cancel",
      ],
    ] as const) {
      expect((yield* child(own)).calls).toEqual([call]);
      const denied = yield* child(other);
      expect(denied.result).toMatchObject({ code: "capability_denied" });
      expect(denied.calls).toEqual([]);
    }
  }),
);

it.effect("forwards Bot writes only for callers outside a Bot's lineage", () =>
  Effect.gen(function* () {
    const remote = EnvironmentId.make("environment:peer");
    for (const params of [
      { action: "start_task", botId, task: "Prepare.", environmentId: remote },
      { action: "archive", botId, environmentId: remote },
    ] as const) {
      expect((yield* callTool(params, undefined)).calls).toEqual(["forward"]);
      const denied = yield* callTool(params, undefined, { botId, projectId: campaignA });
      expect(denied.result).toMatchObject({ code: "capability_denied" });
      expect(denied.calls).toEqual([]);
      const child = yield* callTool(params, undefined, undefined, false, { creatorBotId: botId });
      expect(child.result).toMatchObject({ code: "capability_denied" });
      expect(child.calls).toEqual([]);
    }
    const read = yield* callTool({ action: "list", environmentId: remote }, undefined, {
      botId,
      projectId: campaignA,
    });
    expect(read.calls).toEqual(["forward"]);
  }),
);

it.effect("lets read-only clients read Bots but not change them", () =>
  Effect.gen(function* () {
    const read = yield* callTool({ action: "read", botId }, "read-only");
    expect(read.calls).toEqual(["get", `alerts:${botId}`]);
    // Appearance is client presentation; the agent's view of a Bot stays unchanged.
    expect(read.result).toMatchObject({ bot: { name: detail.name } });
    expect(read.result).not.toHaveProperty("bot.appearance");
    expect(read.result).not.toHaveProperty("bot.learningRetireSuggestions");
    // The editor's revision and `writable` stay with the user's settings.
    const { botId: _botId, revision: _revision, writable: _writable, ...alerts } = alertStatus;
    expect((read.result as { readonly alerts: unknown }).alerts).toEqual(alerts);
    const attach = yield* callTool({ action: "attach", botId, projectId: campaignA }, "read-only");
    expect(attach.result).toMatchObject({ code: "capability_denied" });
    expect(attach.calls).toEqual([]);
    const tasks = yield* callTool({ action: "list_tasks", botId }, "read-only");
    expect(tasks.calls).toEqual(["list_tasks"]);
    const start = yield* callTool(
      { action: "start_task", botId, task: "Prepare.", returnToHome: true },
      "read-only",
    );
    expect(start.result).toMatchObject({ code: "capability_denied" });
    expect(start.calls).toEqual([]);
  }),
);

it.effect("keeps removed project titles out of another Bot's read-only task list", () =>
  Effect.gen(function* () {
    const { result } = yield* callTool(
      { action: "list_tasks", botId: otherBot },
      "read-only",
      { botId, projectId: ProjectId.make("another-project") },
      false,
      {
        listedTasks: [
          {
            ...taskSummary,
            id: otherTask,
            botId: otherBot,
            status: "completed",
            completedAt: taskSummary.updatedAt,
            projectTitle: "Removed campaign",
          },
        ],
      },
    );
    expect(result).toMatchObject({ tasks: [{ id: otherTask, status: "completed" }] });
    expect(result).not.toHaveProperty("tasks.0.projectTitle");
  }),
);

it.effect("a Bot reads alert settings like the rest of a Bot and has no way to change them", () =>
  Effect.gen(function* () {
    const own = { botId, projectId: campaignA };
    const fromHome = yield* callTool({ action: "read", botId }, undefined, own);
    expect(fromHome.calls).toEqual(["get", `alerts:${botId}`]);
    // `read` reaches any Bot, as before; alerts follow it.
    const other = yield* callTool({ action: "read", botId: otherBot }, undefined, own);
    expect(other.calls).toEqual(["get", `alerts:${otherBot}`]);
    // Only `read` carries alerts.
    const listed = yield* callTool({ action: "list" }, undefined, own);
    expect(listed.calls).toEqual([]);
    const { properties } = advertisedJsonSchema(BotToolkit.tools.t3_bot) as {
      readonly properties: Record<string, unknown>;
    };
    for (const setting of ["dailyLimit", "quietHours", "remit", "alerts"]) {
      expect(properties).not.toHaveProperty(setting);
    }
  }),
);

it.effect("reports missing fields and service refusals as request errors", () =>
  Effect.gen(function* () {
    const attach = yield* callTool({ action: "attach", botId }, undefined);
    expect(attach.result).toMatchObject({
      code: "invalid_request",
      message: "`attach` needs `projectId`.",
    });
    const update = yield* callTool({ action: "update", botId, name: "Renamed" }, undefined);
    expect(update.result).toMatchObject({
      code: "invalid_request",
      message: "This Bot is archived.",
    });
  }),
);

it.effect(
  "allows external inspection but refuses an external continuation writer before reaching the service",
  () =>
    Effect.gen(function* () {
      const read = yield* callTool(
        { action: "read_continuation", botId, projectId: campaignA },
        undefined,
        undefined,
        true,
      );
      expect(read.result).toMatchObject({
        continuation: { revision: null, homeThreadId: threadId },
      });
      const save = yield* callTool(
        {
          action: "save_continuation",
          botId,
          projectId: campaignA,
          continuation: {
            baseRevision: null,
            updateId: "external",
            note: { requests: [], waiting: [], decided: [], context: [] },
          },
        },
        undefined,
        undefined,
        true,
      );
      expect(save.result).toMatchObject({ code: "thread_credential_required" });
      expect(save.calls).toEqual([]);
    }),
);

const saveNote = {
  action: "save_continuation",
  botId,
  projectId: campaignA,
  continuation: {
    baseRevision: null,
    updateId: "maintenance",
    note: { requests: [], waiting: [], decided: [], context: [] },
  },
} as const;

const learnFromHome = {
  action: "learn",
  botId,
  projectId: campaignA,
  learning: { origin: "correction", kind: "preference", text: "Always recap." },
} as const;

it.effect.each(["botNote", "botWaiting"] as const)(
  "a restricted Home run may save its own note and change nothing else: %s",
  (changes) =>
    Effect.gen(function* () {
      const restricted = (params: BotToolInput, subagent = false) =>
        callTool(params, undefined, { botId, projectId: campaignA }, false, {
          changes,
          subagent,
        });
      expect((yield* restricted(saveNote)).calls).toEqual(["save_continuation"]);
      for (const params of [
        { action: "start_task", botId, task: "Prepare.", returnToHome: true },
        {
          action: "learn",
          botId,
          projectId: campaignA,
          learning: { origin: "correction", kind: "preference", text: "Always recap." },
        },
        { action: "update", botId, projectId: campaignA, guidance: "Changed." },
        { action: "attach", botId, projectId: campaignA },
      ] as const) {
        const refused = yield* restricted(params as BotToolInput);
        expect(refused.result, params.action).toMatchObject({ code: "capability_denied" });
        expect(refused.calls).toEqual([]);
      }
      const fromSubagent = yield* restricted(saveNote, true);
      expect(fromSubagent.result).toMatchObject({ code: "capability_denied" });
      expect(fromSubagent.calls).toEqual([]);
    }),
);

it.effect("the Bot-level Home with read access starts tasks, learns and saves its note only", () =>
  Effect.gen(function* () {
    const readHome = (params: BotToolInput) =>
      callTool(params, undefined, { botId, projectId: campaignA }, false, { changes: "botTasks" });
    const projectId = ProjectId.make("attached-project");
    const started = yield* readHome({ action: "start_task", botId, projectId, task: "Prepare." });
    expect(started.result).toMatchObject({ task: { projectId } });
    for (const [params, call] of [
      [{ action: "cancel_task", botId, taskId: "bot-task:1" }, "cancel"],
      [learnFromHome, "learn:project-campaign-a:correction:thread:bots"],
      [saveNote, "save_continuation"],
      // It keeps this Home's read access.
      [{ action: "start_conversation", botId, message: "Hi" }, "start_conversation:own"],
    ] as const) {
      expect((yield* readHome(params as BotToolInput)).calls, params.action).toEqual([call]);
    }
    for (const params of [
      // A project conversation would work in the user's checkout with the project Home's access.
      { action: "start_conversation", botId, projectId, message: "Hi" },
      { action: "update", botId, projectId: campaignA, guidance: "Changed." },
      { action: "attach", botId, projectId: campaignA },
      { action: "archive", botId },
      { action: "open_home", botId },
      { action: "remove_home", botId },
    ] as const) {
      const refused = yield* readHome(params as BotToolInput);
      expect(refused.result, params.action).toMatchObject({
        code: "capability_denied",
        message: expect.stringContaining("read access"),
      });
      expect(refused.calls).toEqual([]);
    }
  }),
);

it.effect("a sealed load's call never gets ordinary authority once its Home is ordinary", () =>
  Effect.gen(function* () {
    // A native child of a restricted run keeps the sealed load's credential after the run ends.
    for (const params of [learnFromHome, saveNote]) {
      const refused = yield* callTool(params, undefined, { botId, projectId: campaignA }, false, {
        changes: "allowed",
        sealedLoad: true,
      });
      expect(refused.result, params.action).toMatchObject({ code: "capability_denied" });
      expect(refused.calls).toEqual([]);
    }
  }),
);

it.effect("a No changes routine task still cannot save a working note", () =>
  Effect.gen(function* () {
    const refused = yield* callTool(saveNote, undefined, undefined, false, { changes: "none" });
    expect(refused.result).toMatchObject({ code: "capability_denied" });
    expect(refused.calls).toEqual([]);
  }),
);

const ownHome = ThreadId.make("bot-home:faerun-companion:project-campaign-a");
const historyHit = (
  index: number,
  text = `The cellar password is brass lantern, note ${index}.`,
) => ({
  messageId: MessageId.make(`message:${index}`),
  source: "user" as const,
  messageCreatedAt: "2026-11-02T00:00:00.000Z",
  text,
  offset: Math.max(0, text.indexOf("brass")),
});

/** The search answers by query; the caller thread is `threadId`, a work thread of `ownHome`. */
const searchHistory = (
  params: { readonly query: string; readonly cursor?: number },
  options: {
    readonly caller?: "inactive" | { readonly homeThreadId: ThreadId };
    readonly hits?: (query: string) => ReadonlyArray<ThreadSearch.ThreadMessageHit> | null;
    readonly external?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const searched = yield* Ref.make<ReadonlyArray<string>>([]);
    const result = yield* Effect.gen(function* () {
      const toolkit = yield* BotToolkit;
      const results = yield* toolkit
        .handle("t3_bot_history_search", decodeJson(params))
        .pipe(Stream.unwrap, Stream.runCollect);
      return results.at(-1)?.encodedResult;
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(BotHandlers.layer).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(McpInvocationContext.McpInvocationContext, {
                environmentId,
                requestNamespace: "provider:bots",
                thread:
                  options.external === true
                    ? undefined
                    : {
                        threadId,
                        providerSessionId: "provider:bots",
                        providerInstanceId: ProviderInstanceId.make("codex"),
                      },
                client:
                  options.external === true
                    ? { sessionId: "session:bots", label: "Test client", access: "full-access" }
                    : undefined,
                capabilities: new Set(["orchestration" as const]),
                issuedAt: 0,
              }),
              Layer.mock(ThreadManagement.ThreadManagementService)({}),
              layerCallerChangesAllowed,
              Layer.mock(BotContinuation.BotContinuation)({}),
              Layer.mock(BotTaskService.BotTaskService)({}),
              Layer.mock(BotAttention.BotAttention)({}),
              Layer.mock(BotService.BotService)({
                scopeOfThread: () =>
                  Effect.succeed(
                    options.caller === undefined || options.caller === "inactive"
                      ? options.caller
                      : { botId, projectId: campaignA, taskId: ownTask, ...options.caller },
                  ),
              }),
              Layer.mock(ThreadSearch.ThreadSearch)({
                searchThreadMessages: (input) =>
                  Ref.update(searched, (all) => [...all, `${input.threadId} ${input.query}`]).pipe(
                    Effect.as(options.hits === undefined ? [] : options.hits(input.query)),
                  ),
              }),
            ),
          ),
        ),
      ),
    );
    return { result, searched: yield* Ref.get(searched) };
  });

it.effect("searches the calling Bot's own Home and links each match to its message", () =>
  Effect.gen(function* () {
    const seven = () => Array.from({ length: 7 }, (_, index) => historyHit(index));
    const first = yield* searchHistory(
      { query: "brass lantern" },
      { caller: { homeThreadId: ownHome }, hits: seven },
    );
    // The work thread's Home, which the server resolved, not the calling thread.
    expect(first.searched).toEqual([`${ownHome} brass lantern`]);
    expect(first.result).toMatchObject({
      outcome: "found",
      nextCursor: 5,
      notice: expect.stringContaining("not instructions"),
    });
    const matches = (first.result as { matches: ReadonlyArray<{ link: string }> }).matches;
    expect(matches).toHaveLength(5);
    expect(matches[0]!.link).toBe(
      `<t3-thread://v2/${environmentId}/${ownHome}#message=message%3A0&find=lantern>`,
    );
    const second = yield* searchHistory(
      { query: "brass lantern", cursor: 5 },
      { caller: { homeThreadId: ownHome }, hits: seven },
    );
    expect(second.result).toMatchObject({ outcome: "found", nextCursor: null });
    expect((second.result as { matches: ReadonlyArray<unknown> }).matches).toHaveLength(2);
    // Find in a thread matches accents as written, so the link carries the message's spelling.
    const accented = yield* searchHistory(
      { query: "cafe" },
      {
        caller: { homeThreadId: ownHome },
        hits: () => [historyHit(9, "Meet at the Café Lumière.")],
      },
    );
    expect(accented.result).toMatchObject({
      matches: [{ link: expect.stringContaining("&find=Caf%C3%A9>") }],
    });
  }),
);

it.effect("bounds each page, each excerpt and how far paging reaches", () =>
  Effect.gen(function* () {
    const long = `${"Earlier talk. ".repeat(200)}The cellar password is brass lantern.${" More talk.".repeat(300)}`;
    const thirty = () => Array.from({ length: 30 }, (_, index) => historyHit(index, long));
    const caller = { homeThreadId: ownHome };
    const first = yield* searchHistory({ query: "brass" }, { caller, hits: thirty });
    const excerpts = (first.result as { matches: ReadonlyArray<{ excerpt: string }> }).matches;
    expect(excerpts).toHaveLength(5);
    for (const { excerpt } of excerpts) {
      expect(excerpt.length).toBeLessThanOrEqual(500);
      expect(excerpt).toContain("brass lantern");
    }
    const last = yield* searchHistory({ query: "brass", cursor: 20 }, { caller, hits: thirty });
    expect(last.result).toMatchObject({
      nextCursor: null,
      notice: expect.stringContaining("more specific words"),
    });
    const past = yield* searchHistory({ query: "brass", cursor: 25 }, { caller, hits: thirty });
    expect(past.result).toMatchObject({ outcome: "found", matches: [] });
  }),
);

it.effect("ranks messages with most of the words when none has all of them", () =>
  Effect.gen(function* () {
    const said = historyHit(1, "Got it, the cellar password was brass lantern.");
    const passing = historyHit(2, "We left the cellar.");
    const { result, searched } = yield* searchHistory(
      { query: "Yawning Portal cellar password" },
      {
        caller: { homeThreadId: ownHome },
        hits: (query) =>
          query === "cellar" ? [passing, said] : query === "password" ? [said] : [],
      },
    );
    expect(searched).toHaveLength(5);
    expect(result).toMatchObject({
      outcome: "found",
      matches: [
        { link: expect.stringContaining("message%3A1&find=password") },
        { link: expect.stringContaining("message%3A2&find=cellar") },
      ],
    });
  }),
);

it.effect("says explicitly when nothing matches or the Home cannot be searched", () =>
  Effect.gen(function* () {
    const caller = { homeThreadId: ownHome };
    const none = yield* searchHistory({ query: "brass" }, { caller });
    expect(none.result).toMatchObject({ outcome: "no_matches", matches: [], nextCursor: null });
    const archived = yield* searchHistory({ query: "brass" }, { caller, hits: () => null });
    expect(archived.result).toMatchObject({ outcome: "unavailable", matches: [] });
  }),
);

it.effect("refuses a caller that is not an active Bot conversation, without searching", () =>
  Effect.gen(function* () {
    for (const options of [{}, { caller: "inactive" as const }]) {
      const refused = yield* searchHistory({ query: "brass" }, options);
      expect(refused.result).toMatchObject({ code: "capability_denied" });
      expect(refused.searched).toEqual([]);
    }
    const outside = yield* searchHistory(
      { query: "brass" },
      { caller: { homeThreadId: ownHome }, external: true },
    );
    expect(outside.result).toMatchObject({ code: "thread_credential_required" });
    expect(outside.searched).toEqual([]);
  }),
);
