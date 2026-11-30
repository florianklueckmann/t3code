import { assert, it } from "@effect/vitest";
import {
  BotId,
  BotTaskId,
  EnvironmentId,
  MAC_CALENDAR_CONNECTION_ID,
  McpConnectionId,
  type OrchestrationV2AppThread,
  type OrchestrationV2RunRestriction,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as RuntimePolicy from "../orchestration-v2/RuntimePolicy.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotExecutionConstraint from "./BotExecutionConstraint.ts";
import * as BotRuntimePolicy from "./BotRuntimePolicy.ts";
import * as BotStore from "./BotStore.ts";
import * as BotTurnContext from "./BotTurnContext.ts";

const botThread = ThreadId.make("bot-home:companion:campaign");
const workThread = ThreadId.make("bot-work:bot-task:1");
const archivedBotThread = ThreadId.make("bot-home:archived:campaign");
const brokenThread = ThreadId.make("bot-home:broken:campaign");
const noChangesThread = ThreadId.make("bot-work:bot-task:no-changes");
const archivedNoChangesThread = ThreadId.make("bot-work:bot-task:archived-no-changes");
const unreadableTaskThread = ThreadId.make("bot-work:bot-task:unreadable");
// Forks and subagents are not Bot conversations, but their MCP access follows their Bot.
const botForkThread = ThreadId.make("fork-of-bot-home");
const ungrantedBotThread = ThreadId.make("bot-home:ungranted:campaign");
const foreignBotThread = ThreadId.make("mcp:foreign-bot");
const ungrantedBotForkThread = ThreadId.make("fork-of-ungranted-bot-home");
const botSubagentThread = ThreadId.make("subagent-of-codex-bot-home");
const ungrantedBotSubagentThread = ThreadId.make("subagent-of-ungranted-codex-bot-home");
const orphanThread = ThreadId.make("subagent-of-lost-parent");
const ownServersBotThread = ThreadId.make("bot-home:own-servers:campaign");
const ownServersOnlyBotThread = ThreadId.make("subagent-of-own-servers-codex-bot");
const readHomeThread = ThreadId.make("bot-home:companion:bot-home-companion");
const fullHomeThread = ThreadId.make("bot-home:full:bot-home-full");
const privateMail = McpConnectionId.make("2a2a2a2a-0000-4000-8000-00000000002a");
const calendarChoices = {
  "bot-home:calendar-all:campaign": undefined,
  "bot-home:calendar-family:campaign": ["family"],
  "bot-home:calendar-none:campaign": [],
} as const;

const mcpAccessOf = (id: ThreadId): BotTurnContext.BotMcpAccess => {
  if (Object.hasOwn(calendarChoices, id)) {
    const choice = calendarChoices[id as keyof typeof calendarChoices];
    return {
      _tag: "bot",
      botId: BotId.make("companion"),
      botName: "Calendar Bot",
      connectionIds: [MAC_CALENDAR_CONNECTION_ID],
      levels: { [MAC_CALENDAR_CONNECTION_ID]: "read-write" },
      ...(choice === undefined ? {} : { calendarIds: choice }),
      direct: "home",
      ownCodexMcpServers: false,
    };
  }
  const bot = (connectionIds: ReadonlyArray<McpConnectionId>, ownCodexMcpServers = false) =>
    ({
      _tag: "bot",
      botId: BotId.make("companion"),
      botName: "Mail Bot",
      connectionIds,
      ownCodexMcpServers,
    }) as const;
  if (
    [
      botThread,
      workThread,
      noChangesThread,
      botForkThread,
      botSubagentThread,
      readHomeThread,
      fullHomeThread,
    ].includes(id)
  )
    return bot([privateMail]);
  if (id === ownServersBotThread) return bot([privateMail], true);
  if (id === ownServersOnlyBotThread) return bot([], true);
  if (id === foreignBotThread) return { ...bot([]), environmentId: EnvironmentId.make("peer") };
  if ([ungrantedBotThread, ungrantedBotForkThread, ungrantedBotSubagentThread].includes(id))
    return bot([]);
  if (id === archivedBotThread || id === archivedNoChangesThread || id === orphanThread)
    return { _tag: "refused", message: "parent lost" };
  return { _tag: "none" };
};

const activeScope = (id: ThreadId) =>
  ({
    _tag: "active",
    instructions: "",
    instructionParts: { lasting: "", turn: "" },
    scope: {
      botId: BotId.make("companion"),
      projectId: ProjectId.make("campaign"),
      homeThreadId: botThread,
      taskId: id === workThread || id === noChangesThread ? BotTaskId.make("bot-task:1") : null,
    },
  }) as const;

interface PolicyOptions {
  readonly instanceId?: string;
  readonly platform?: NodeJS.Platform;
  readonly restriction?: OrchestrationV2RunRestriction;
}

const usePolicy = <A, E>(
  threadId: ThreadId,
  options: PolicyOptions,
  use: (
    policy: RuntimePolicy.RuntimePolicyV2Shape,
    input: RuntimePolicy.RuntimePolicyV2Input,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    return yield* use(policy, {
      thread: {
        id: threadId,
        projectId: ProjectId.make("campaign"),
        runtimeMode: "full-access",
        interactionMode: "default",
        worktreePath: "/campaign",
      } as OrchestrationV2AppThread,
      modelSelection: {
        instanceId: ProviderInstanceId.make(options.instanceId ?? "codex_work"),
        model: "gpt-5",
      },
      ...(options.restriction === undefined ? {} : { restriction: options.restriction }),
    });
  }).pipe(
    Effect.provideService(HostProcess.Platform, options.platform ?? "darwin"),
    Effect.provide(
      BotRuntimePolicy.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(RuntimePolicy.RuntimePolicyV2)({
              resolve: (input) =>
                Effect.succeed({
                  runtimeMode: input.thread.runtimeMode,
                  interactionMode: input.thread.interactionMode,
                  cwd: input.thread.worktreePath,
                }),
            }),
            ServerSettings.layerTest({
              macCalendar: {
                enabled: true,
                revision: 1,
                calendars: [
                  { id: "work", title: "Work", allowWrite: true },
                  { id: "family", title: "Family" },
                ],
              },
            }),
            // Instance ids are not driver kinds: the registry decides which driver runs one.
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              getInstance: (id) =>
                Effect.succeed(
                  id === "codex_work"
                    ? ({ driverKind: ProviderDriverKind.make("codex") } as ProviderInstance)
                    : id === "codex"
                      ? ({ driverKind: ProviderDriverKind.make("claudeAgent") } as ProviderInstance)
                      : id === "pi" || id === "cursor"
                        ? ({ driverKind: ProviderDriverKind.make(id) } as ProviderInstance)
                        : undefined,
                ),
            }),
            Layer.mock(BotTurnContext.BotTurnContext)({
              mcpAccessForThread: (thread) => Effect.succeed(mcpAccessOf(thread.id)),
              forThread: (id) =>
                id === botThread ||
                id === workThread ||
                id === noChangesThread ||
                id === ungrantedBotThread ||
                id === readHomeThread ||
                id === fullHomeThread
                  ? Effect.succeed(activeScope(id))
                  : id === archivedBotThread || id === archivedNoChangesThread
                    ? Effect.succeed({ _tag: "inactive", message: "archived" } as const)
                    : id === brokenThread
                      ? Effect.fail(new BotStore.BotStoreError({ operation: "read", cause: "x" }))
                      : Effect.succeed({ _tag: "none" } as const),
            }),
            // The task row decides, whatever the Bot's state: it is never edited after admission.
            Layer.mock(BotExecutionConstraint.BotExecutionConstraint)({
              forThread: (id) =>
                id === noChangesThread || id === archivedNoChangesThread
                  ? Effect.succeed("no-changes")
                  : id === readHomeThread
                    ? Effect.succeed("home-read")
                    : id === unreadableTaskThread
                      ? Effect.fail(
                          new BotStore.BotStoreError({ operation: "read-task", cause: "x" }),
                        )
                      : Effect.succeed("standard"),
            }),
          ),
        ),
      ),
    ),
  );

const resolveFor = (threadId: ThreadId, options: PolicyOptions = {}) =>
  usePolicy(threadId, options, (policy, input) => policy.resolve(input));

it.effect("turns provider memory off for Bot conversations only", () =>
  Effect.gen(function* () {
    assert.equal((yield* resolveFor(botThread)).nativeMemory, "disabled");
    assert.equal((yield* resolveFor(workThread)).nativeMemory, "disabled");
    assert.equal((yield* resolveFor(archivedBotThread)).nativeMemory, "disabled");
    const plain = yield* resolveFor(ThreadId.make("plain"));
    assert.isUndefined(plain.nativeMemory);
    assert.equal(plain.cwd, "/campaign");
    // An unreadable Bot record must not start the turn with memory on.
    const broken = yield* resolveFor(brokenThread).pipe(Effect.flip);
    assert.equal(broken._tag, "RuntimePolicyResolveError");
  }),
);

it.effect("never resolves a No changes task to a policy that can change things", () =>
  Effect.gen(function* () {
    for (const threadId of [noChangesThread, archivedNoChangesThread]) {
      // In this suite the instance id "codex" runs the Claude driver.
      for (const instanceId of ["codex_work", "codex"]) {
        const restricted = yield* resolveFor(threadId, { instanceId });
        assert.equal(restricted.nativeTools, "readOnly", instanceId);
        assert.equal(restricted.nativeMemory, "disabled");
      }
      for (const [options, reason] of [
        [{ instanceId: "missing" }, "provider"],
        [{ instanceId: "pi" }, "provider"],
        [{ platform: "linux" }, "platform"],
        [{ instanceId: "codex", platform: "linux" }, "platform"],
      ] as const) {
        const refused = yield* resolveFor(threadId, options).pipe(Effect.flip);
        assert.equal(refused._tag, "RuntimePolicyUnsupportedError");
        assert.equal(refused._tag === "RuntimePolicyUnsupportedError" && refused.reason, reason);
      }
    }
    const unreadable = yield* resolveFor(unreadableTaskThread).pipe(Effect.flip);
    assert.equal(unreadable._tag, "RuntimePolicyResolveError");
    // Changes allowed, direct tasks (also stored with allow_changes = 0) and Home are unchanged.
    for (const threadId of [workThread, botThread, ThreadId.make("plain")]) {
      assert.isUndefined((yield* resolveFor(threadId)).nativeTools);
    }
  }),
);

it.effect(
  "loads only the Bot's granted MCP connections in every thread its work derives from",
  () =>
    Effect.gen(function* () {
      for (const threadId of [botThread, workThread, botForkThread]) {
        for (const platform of ["darwin", "linux"] as const) {
          const policy = yield* resolveFor(threadId, { platform });
          assert.deepEqual(policy.mcpConnections, [privateMail], `${threadId} on ${platform}`);
          assert.equal(policy.nativeMemory, "disabled");
          assert.isUndefined(policy.nativeTools);
          assert.isUndefined(policy.userMcpServers);
        }
      }
      // The Bot's switch adds the user's own Codex MCP servers to its granted connections.
      const ownServers = yield* resolveFor(ownServersBotThread);
      assert.deepEqual(ownServers.mcpConnections, [privateMail]);
      assert.equal(ownServers.userMcpServers, "enabled");
      assert.deepEqual((yield* resolveFor(ungrantedBotThread)).mcpConnections, []);
      assert.deepEqual(
        (yield* resolveFor(ungrantedBotThread, { platform: "linux" })).mcpConnections,
        [],
      );
      // No changes keeps the grants under its seal; the scoped Home turn needs no external account.
      const noChanges = yield* resolveFor(noChangesThread);
      assert.equal(noChanges.nativeTools, "readOnly");
      assert.deepEqual(noChanges.mcpConnections, [privateMail]);
      assert.deepEqual(
        (yield* resolveFor(botThread, { restriction: "botNote" })).mcpConnections,
        [],
      );
      assert.isUndefined((yield* resolveFor(ThreadId.make("plain"))).mcpConnections);

      const orphan = yield* resolveFor(orphanThread).pipe(Effect.flip);
      assert.equal(orphan._tag, "RuntimePolicyMcpUnsupportedError");
      assert.equal(orphan.message, "parent lost");
    }),
);

// In this suite the instance id "codex" runs the Claude driver.
it.effect.each([
  ["Claude Bot", botThread, ungrantedBotThread, "codex", "Claude"],
  ["Claude fork", botForkThread, ungrantedBotForkThread, "codex", "Claude"],
  [
    "Codex Bot delegating to Claude",
    botSubagentThread,
    ungrantedBotSubagentThread,
    "codex",
    "Claude",
  ],
  ["Pi Bot", botThread, ungrantedBotThread, "pi", "Pi"],
  ["Codex Bot delegating to Pi", botSubagentThread, ungrantedBotSubagentThread, "pi", "Pi"],
] as const)(
  "keeps a %s to T3 Code's server and its grants, which load only on macOS",
  ([_, grantedThreadId, ungrantedThreadId, instanceId, provider]) =>
    Effect.gen(function* () {
      const granted = yield* resolveFor(grantedThreadId, { instanceId });
      assert.deepEqual(granted.mcpConnections, [privateMail]);
      assert.isUndefined(granted.userMcpServers);
      assert.equal(granted.nativeMemory, "disabled");
      for (const platform of ["linux", "win32"] as const) {
        const refused = yield* resolveFor(grantedThreadId, { instanceId, platform }).pipe(
          Effect.flip,
        );
        assert.equal(refused._tag, "RuntimePolicyMcpUnsupportedError");
        assert.include(refused.message, `on ${provider} is only verified on macOS`, platform);
      }

      for (const platform of ["darwin", "linux", "win32"] as const) {
        const policy = yield* resolveFor(ungrantedThreadId, { instanceId, platform });
        assert.deepEqual(policy.mcpConnections, [], platform);
        assert.isUndefined(policy.userMcpServers);
        assert.equal(policy.nativeMemory, "disabled");
        assert.isUndefined(policy.nativeTools);
      }
    }),
);

it.effect("loads Calendar (this Mac) with the Bot's own calendars", () =>
  Effect.gen(function* () {
    const all = yield* resolveFor(ThreadId.make("bot-home:calendar-all:campaign"));
    assert.deepEqual(all.mcpConnections, [MAC_CALENDAR_CONNECTION_ID]);
    assert.equal(all.macCalendarWrite, true);
    // Only Work allows changes, and this Bot chose Family alone.
    const family = yield* resolveFor(ThreadId.make("bot-home:calendar-family:campaign"));
    assert.deepEqual(family.mcpConnections, [MAC_CALENDAR_CONNECTION_ID]);
    assert.isUndefined(family.macCalendarWrite);
    const none = yield* resolveFor(ThreadId.make("bot-home:calendar-none:campaign"));
    assert.deepEqual(none.mcpConnections, []);
    assert.isUndefined(none.macCalendarWrite);
  }),
);

it.effect("never gives a Claude thread the user's own Codex MCP servers", () =>
  Effect.gen(function* () {
    // The switch is refused for a Claude Bot; a Codex Bot's descendant on Claude keeps only grants.
    const policy = yield* resolveFor(ownServersOnlyBotThread, { instanceId: "codex" });
    assert.deepEqual(policy.mcpConnections, []);
    assert.isUndefined(policy.userMcpServers);
    const granted = yield* resolveFor(ownServersBotThread, { instanceId: "codex" });
    assert.deepEqual(granted.mcpConnections, [privateMail]);
    assert.isUndefined(granted.userMcpServers);
    const onCodex = yield* resolveFor(ownServersOnlyBotThread);
    assert.equal(onCodex.userMcpServers, "enabled");
  }),
);

it.effect.each([
  ["Cursor Bot", botThread, ungrantedBotThread, { instanceId: "cursor" }],
  ["missing instance", botForkThread, ungrantedBotForkThread, { instanceId: "missing" }],
  [
    "Codex Bot delegating to Cursor",
    botSubagentThread,
    ungrantedBotSubagentThread,
    { instanceId: "cursor" },
  ],
] as const)(
  "refuses a %s, with or without grants, where Bot isolation cannot be enforced",
  ([_, grantedThreadId, ungrantedThreadId, options]) =>
    Effect.gen(function* () {
      for (const threadId of [grantedThreadId, ungrantedThreadId]) {
        const refused = yield* resolveFor(threadId, options).pipe(Effect.flip);
        assert.equal(refused._tag, "RuntimePolicyMcpUnsupportedError");
        assert.include(refused.message, "Mail Bot's threads run only on Codex, Claude or Pi");
      }
    }),
);

it.effect("keeps a local Codex Bot's Windows fallback but requires isolation for a peer Bot", () =>
  Effect.gen(function* () {
    const refused = yield* resolveFor(botThread, { platform: "win32" }).pipe(Effect.flip);
    assert.include(refused.message, "only verified on macOS and Linux");
    const policy = yield* resolveFor(ungrantedBotThread, { platform: "win32" });
    assert.isFalse(Object.hasOwn(policy, "mcpConnections"));
    assert.equal(policy.nativeMemory, "disabled");
    assert.equal(policy.nativeMcpServersOnly, true);
    const foreign = yield* resolveFor(foreignBotThread, { platform: "win32" }).pipe(Effect.result);
    if (foreign._tag === "Failure") {
      assert.equal(foreign.failure._tag, "RuntimePolicyMcpUnsupportedError");
    } else {
      assert.deepEqual(foreign.success.mcpConnections, []);
      assert.isUndefined(foreign.success.userMcpServers);
    }
  }),
);

it.effect(
  "seals the Bot-level Home with read access, and gives full access the ordinary policy",
  () =>
    Effect.gen(function* () {
      // In this suite the instance id "codex" runs the Claude driver.
      for (const instanceId of ["codex_work", "codex"]) {
        const read = yield* resolveFor(readHomeThread, { instanceId });
        assert.equal(read.nativeTools, "readOnlyT3Bot", instanceId);
        assert.equal(read.nativeMemory, "disabled");
        assert.deepEqual(read.mcpConnections, [privateMail]);
      }
      for (const [options, reason] of [
        [{ instanceId: "pi" }, "provider"],
        [{ instanceId: "missing" }, "provider"],
        [{ platform: "linux" }, "platform"],
        [{ instanceId: "codex", platform: "linux" }, "platform"],
      ] as const) {
        const refused = yield* resolveFor(readHomeThread, options).pipe(Effect.flip);
        assert.equal(refused._tag, "RuntimePolicyUnsupportedError");
        assert.equal(refused._tag === "RuntimePolicyUnsupportedError" && refused.reason, reason);
        assert.include(refused.message, "This Bot's Home has read access");
      }
      for (const instanceId of ["codex_work", "codex", "pi"]) {
        const full = yield* resolveFor(fullHomeThread, { instanceId });
        assert.isUndefined(full.nativeTools, instanceId);
        assert.deepEqual(full.mcpConnections, [privateMail]);
      }
    }),
);

it.effect("seals a restricted run only in an active Bot Home on Codex or Claude and macOS", () =>
  Effect.gen(function* () {
    // In this suite the instance id "codex" runs the Claude driver.
    for (const instanceId of ["codex_work", "codex"]) {
      const sealed = yield* resolveFor(botThread, { instanceId, restriction: "botNote" });
      assert.equal(sealed.nativeTools, "t3BotOnly", instanceId);
      assert.equal(sealed.nativeMemory, "disabled");
      assert.deepEqual(sealed.mcpConnections, []);
    }
    assert.isUndefined((yield* resolveFor(botThread)).nativeTools);
    for (const [threadId, options, reason] of [
      [workThread, {}, "home"],
      [noChangesThread, {}, "home"],
      [archivedBotThread, {}, "home"],
      [ThreadId.make("plain"), {}, "home"],
      [botThread, { instanceId: "pi" }, "provider"],
      [botThread, { instanceId: "missing" }, "provider"],
      [botThread, { platform: "linux" }, "platform"],
      [botThread, { instanceId: "codex", platform: "linux" }, "platform"],
    ] as const) {
      const refused = yield* resolveFor(threadId, { ...options, restriction: "botWaiting" }).pipe(
        Effect.flip,
      );
      assert.equal(refused._tag, "RuntimePolicyUnsupportedError");
      assert.equal(refused._tag === "RuntimePolicyUnsupportedError" && refused.reason, reason);
    }
  }),
);
