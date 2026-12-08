import { describe, expect, it } from "vite-plus/test";
import {
  resolveOutOfScopeDot,
  resolveBotThreadMood,
  resolveSidebarFolderDot,
  filterSidebarV2VisibleThreads,
} from "./Sidebar.logic";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE, type Thread } from "../types";
import { makeThreadFixture, type ThreadFixtureOverrides } from "../test-fixtures";

// Fork-only tests, kept out of Sidebar.logic.test.ts so upstream changes there don't conflict.
// The helpers they share are copies: importing a test file would register its tests again.
const localEnvironmentId = EnvironmentId.make("environment-local");

function makeLatestRun(overrides?: {
  completedAt?: string | null;
  startedAt?: string | null;
}): NonNullable<Thread["latestRun"]> {
  return {
    runId: "turn-1" as never,
    status: "completed",
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt:
      overrides?.startedAt !== undefined ? overrides.startedAt : "2026-03-09T10:00:00.000Z",
    completedAt:
      overrides?.completedAt !== undefined ? overrides.completedAt : "2026-03-09T10:05:00.000Z",
  };
}

describe("filterSidebarV2VisibleThreads", () => {
  it("leaves Bot home conversations to the Bot rail and keeps their work threads", () => {
    const threads = [
      makeThreadFixture({ id: ThreadId.make("bot-home:companion:project-test") }),
      makeThreadFixture({ id: ThreadId.make("bot-work:bot-task:1") }),
      makeThreadFixture({ id: ThreadId.make("thread-plain") }),
    ];
    expect(
      filterSidebarV2VisibleThreads(threads, null, new Set()).map((thread) => thread.id),
    ).toEqual(["bot-work:bot-task:1", "thread-plain"]);
  });
});

function makeThread(overrides: ThreadFixtureOverrides = {}): Thread {
  return makeThreadFixture({
    id: ThreadId.make("thread-1"),
    environmentId: localEnvironmentId,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      ...overrides?.modelSelection,
    },
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_INTERACTION_MODE,
    runtime: null,
    messages: [],
    proposedPlans: [],
    createdAt: "2026-03-09T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

describe("resolveBotThreadMood", () => {
  const idle = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    latestRun: makeLatestRun(),
    lastVisitedAt: "2026-03-09T10:06:00.000Z",
    runtime: null,
  };

  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };

  it("follows the rail's real signals", () => {
    expect(resolveBotThreadMood(idle)).toBe("idle");
    expect(resolveBotThreadMood({ ...idle, runtime })).toBe("working");
    expect(resolveBotThreadMood({ ...idle, hasPendingApprovals: true })).toBe("attention");
    expect(resolveBotThreadMood({ ...idle, hasPendingUserInput: true })).toBe("attention");
  });

  it("is done only while the completion is unseen", () => {
    expect(resolveBotThreadMood({ ...idle, lastVisitedAt: "2026-03-09T10:04:00.000Z" })).toBe(
      "done",
    );
    expect(resolveBotThreadMood(idle)).toBe("idle");
  });

  it("keeps a usage limit from looking like the Bot waits for an answer", () => {
    const limited = {
      ...idle,
      runtime: { ...runtime, status: "failed" as const, lastErrorClass: "usage_limit" as const },
    };
    expect(resolveSidebarFolderDot([limited])).toBe("attention");
    expect(resolveBotThreadMood(limited)).toBe("idle");
  });
});

describe("resolveOutOfScopeDot", () => {
  it("flags threads and Bot homes the area hides, but not settled, snoozed or working ones", () => {
    const inArea = ProjectId.make("project-in-area");
    const outside = ProjectId.make("project-outside");
    const unread = {
      projectId: outside,
      latestRun: makeLatestRun(),
      lastVisitedAt: "2026-03-09T10:04:00.000Z",
    };
    const resolve = (
      threads: Thread[],
      localLastVisitedAtById: Readonly<Record<string, string>> = {},
      railBotKeys: ReadonlySet<string> = new Set(),
    ) =>
      resolveOutOfScopeDot({
        threads,
        scopedProjectKeys: new Set([`${localEnvironmentId}:${inArea}`]),
        railBotKeys,
        delegatedUnderParent: new Set(),
        localLastVisitedAtById,
        now: "2026-03-09T11:00:00.000Z",
      });

    expect(resolve([makeThread({ ...unread, projectId: inArea })])).toBeNull();
    expect(resolve([makeThread(unread)])).toBe("unread");
    expect(resolve([makeThread({ ...unread, settledOverride: "settled" })])).toBeNull();
    expect(
      resolve([
        makeThread({
          ...unread,
          snoozedAt: "2026-03-09T10:30:00.000Z",
          snoozedUntil: "2026-03-10T09:00:00.000Z",
        }),
      ]),
    ).toBeNull();
    const outsideHome = makeThread({ ...unread, id: ThreadId.make("bot-home:bot-1:outside") });
    const inAreaHome = makeThread({ projectId: inArea, id: ThreadId.make("bot-home:bot-1:in") });
    expect(resolve([outsideHome])).toBe("unread");
    // A Bot with a home in the area stays in the rail, which badges its other homes.
    expect(resolve([outsideHome, inAreaHome])).toBeNull();
    // Also when that in-area Home was trimmed from the loaded threads.
    expect(resolve([outsideHome], {}, new Set([`${localEnvironmentId}:bot-1`]))).toBeNull();
    expect(
      resolve([
        makeThread({
          projectId: outside,
          runtime: {
            status: "running",
            activeRunId: null,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: "Codex",
            lastError: null,
            updatedAt: "2026-03-09T10:00:00.000Z",
          },
        }),
      ]),
    ).toBeNull();
    // Older servers keep no visit time, so a local visit marks the thread read.
    const { lastVisitedAt: _serverVisit, ...withoutServerVisit } = unread;
    expect(
      resolve([makeThread(withoutServerVisit)], {
        [scopedThreadKey(scopeThreadRef(localEnvironmentId, ThreadId.make("thread-1")))]:
          "2026-03-09T10:06:00.000Z",
      }),
    ).toBeNull();
  });
});
