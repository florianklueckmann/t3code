import { MessageId } from "@t3tools/contracts";
import {
  botContinuationDraft,
  parseBotContinuationDraft,
  botContinuationWriterLabel,
  botContinuationRefCaption,
  botMaintenanceRunLabel,
  botMaintenanceStatusLabel,
  canToggleBotMaintenance,
  botFocusThreadsFirst,
  botFocusBlocksFirst,
  isBotFocusHomeProject,
} from "./bots.ts";
import {
  BotId,
  EnvironmentId,
  botHomeProjectId,
  type BotLearningEntry,
  BotLearningEntryId,
  type BotLearningNotice,
  type BotLearningRevision,
  type BotSummary,
  BotTaskId,
  type BotTaskStatus,
  ProjectId,
  ProviderInstanceId,
  type ScheduledTask,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type BotLearningNoticeGroup,
  botLearningNoticeGroupSummary,
  botHomeTaskCardsFirst,
  hideBotHomeCard,
  homeBotLearningNoticeGroups,
  botLearningRevisionInput,
  botLearningScopeChange,
  botLearningViews,
  botConversationForThread,
  botConversationProjectIds,
  botHomeTaskListInput,
  botModelCapabilities,
  botOfHomeThread,
  botOwnHomeReadUnavailableLabel,
  botRailConversations,
  botProjectContextChanges,
  botProjectContextDraft,
  botProviderDrivers,
  botRoutineDraft,
  botRoutineNoChanges,
  botRoutineUpsertInput,
  botRoutineWatchUnavailableLabel,
  emptyBotRoutineDraft,
  botSourceDrafts,
  botTaskCardKey,
  botTaskProjectTitle,
  botTaskResultMatchesThread,
  botTurnLearningView,
  emptyBotSourceDraft,
  isBotOwnHomeThreadId,
  type HiddenBotTaskCards,
  hideBotTaskCard,
  homeBotTaskCards,
  parseBotAlertDailyLimit,
  parseBotSourceDrafts,
  rankBotConversations,
  showBotTaskCards,
} from "./bots.ts";

const draft = (label: string, location: string) => ({ ...emptyBotSourceDraft(), label, location });

it("reads a typed daily alert limit as a whole number the server stores", () => {
  expect(["0", " 12 ", "250", "007"].map(parseBotAlertDailyLimit)).toEqual([0, 12, 250, 7]);
  expect(
    ["", "-1", "1.5", "1e3", "0x10", "abc", "99999999999999999999"].map(parseBotAlertDailyLimit),
  ).toEqual([null, null, null, null, null, null, null]);
});

describe("parseBotSourceDrafts", () => {
  it("trims rows and drops blank ones", () => {
    expect(
      parseBotSourceDrafts([
        draft("  Docs ", " https://docs.example.com "),
        draft("", "  "),
        draft("Runbook", "docs/runbook.md"),
      ]),
    ).toEqual({
      sources: [
        { label: "Docs", location: "https://docs.example.com" },
        { label: "Runbook", location: "docs/runbook.md" },
      ],
    });
  });

  it.each([
    ["label only", draft("Docs", " ")],
    ["location only", draft("", "https://docs.example.com")],
  ])("rejects a row with %s", (_case, row) => {
    expect(parseBotSourceDrafts([row])).toHaveProperty("error");
  });
});

describe("botProjectContextChanges", () => {
  const saved = {
    guidance: "Answer in English.",
    sources: [{ label: "Docs", location: "https://docs.example.com" }],
  };

  it("reports nothing for an untouched or whitespace-only edit", () => {
    expect(botProjectContextChanges(botProjectContextDraft(saved), saved)).toBeNull();
    expect(
      botProjectContextChanges(
        {
          guidance: " Answer in English.\n",
          sources: [...botSourceDrafts(saved.sources), emptyBotSourceDraft()],
        },
        saved,
      ),
    ).toBeNull();
  });

  it("sends only the fields that changed", () => {
    expect(
      botProjectContextChanges({ ...botProjectContextDraft(saved), guidance: "Be brief." }, saved),
    ).toEqual({ guidance: "Be brief." });
    expect(botProjectContextChanges({ guidance: saved.guidance, sources: [] }, saved)).toEqual({
      sources: [],
    });
  });
});

describe("botOfHomeThread", () => {
  const home = { id: "bot-home:companion:campaign-a", projectId: "campaign-a" };
  const bot = (overrides: { archivedAt?: string; detachedAt?: string } = {}): BotSummary => ({
    id: BotId.make("companion"),
    name: "Companion",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    learningPolicy: "after_adoption",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: overrides.archivedAt ?? null,
    pendingLearning: 0,
    projects: [
      {
        projectId: ProjectId.make(home.projectId),
        homeThreadId: ThreadId.make(home.id),
        attachedAt: "2026-01-01T00:00:00.000Z",
        detachedAt: overrides.detachedAt ?? null,
      },
    ],
  });

  it.each([
    ["an active home conversation", [bot()], home, "Companion"],
    ["a thread in another project", [bot()], { ...home, projectId: "campaign-b" }, null],
    ["an id that only looks like a home thread", [bot()], { ...home, id: "bot-home:x:y" }, null],
    ["a detached project", [bot({ detachedAt: "2026-01-02T00:00:00.000Z" })], home, null],
    ["an archived Bot", [bot({ archivedAt: "2026-01-02T00:00:00.000Z" })], home, null],
  ])("resolves %s", (_case, bots, thread, name) => {
    expect(botOfHomeThread(bots, thread)?.name ?? null).toBe(name);
  });
});

describe("rankBotConversations", () => {
  const context = (project: string, detachedAt: string | null = null) => ({
    projectId: ProjectId.make(project),
    homeThreadId: ThreadId.make(`bot-home:companion:${project}`),
    attachedAt: "2026-01-01T00:00:00.000Z",
    detachedAt,
  });
  const bot = (projects: BotSummary["projects"], archivedAt: string | null = null): BotSummary => ({
    id: BotId.make("companion"),
    name: "Companion",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    learningPolicy: "after_adoption",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt,
    pendingLearning: 0,
    projects,
  });
  const threads: Record<string, { updatedAt: string; urgency: number }> = {
    "bot-home:companion:old": { updatedAt: "2026-01-01T00:00:00.000Z", urgency: 0 },
    "bot-home:companion:new": { updatedAt: "2026-01-03T00:00:00.000Z", urgency: 0 },
    "bot-home:companion:asks": { updatedAt: "2026-01-02T00:00:00.000Z", urgency: 2 },
  };
  const rank = (summary: BotSummary) =>
    rankBotConversations(
      summary,
      (threadId) => threads[threadId] ?? null,
      (thread) => thread.urgency,
    ).map(({ context }) => context.projectId);

  it.each([
    ["the most recently updated first", [context("old"), context("new")], ["new", "old"]],
    [
      "one that needs the user before a newer one",
      [context("new"), context("asks")],
      ["asks", "new"],
    ],
    ["unloaded conversations last", [context("unloaded"), context("old")], ["old", "unloaded"]],
    ["no detached project", [context("new", "2026-01-04T00:00:00.000Z"), context("old")], ["old"]],
    ["nothing for a Bot without projects", [], []],
  ])("orders %s", (_case, projects, expected) => {
    expect(rank(bot(projects))).toEqual(expected);
  });

  it("offers nothing for an archived Bot", () => {
    expect(rank(bot([context("new")], "2026-01-04T00:00:00.000Z"))).toEqual([]);
  });

  describe("with the Bot's own Home", () => {
    const ownHome = (detachedAt: string | null = null) => ({
      ...context("bot-home-companion"),
      detachedAt,
      access: "read" as const,
    });
    const rail = (summary: BotSummary, urgency: Record<string, number> = {}) => {
      const entry = botRailConversations(
        summary,
        (threadId) => {
          const thread = threads[threadId] ?? (urgency[threadId] === undefined ? null : {});
          return thread === null
            ? null
            : { updatedAt: "2026-01-01T00:00:00.000Z", urgency: 0, ...thread, id: threadId };
        },
        (thread) => urgency[thread.id] ?? thread.urgency,
      );
      return {
        target: entry.target?.context.projectId ?? null,
        menu: entry.projects.map(({ context }) => context.projectId),
        dot: entry.mostUrgent?.id ?? null,
      };
    };
    const own = "bot-home:companion:bot-home-companion";

    it.each([
      [
        "opens the own Home and keeps the project Homes in the menu",
        bot([context("asks"), context("new")]),
        { home: ownHome() },
        {},
        { target: "bot-home-companion", menu: ["asks", "new"], dot: "bot-home:companion:asks" },
      ],
      [
        "shows the own Home's dot when it is the most urgent",
        bot([context("asks")]),
        { home: ownHome() },
        { [own]: 4 },
        { target: "bot-home-companion", menu: ["asks"], dot: own },
      ],
      [
        "opens the most urgent project Home while the own Home is removed",
        bot([context("new"), context("asks")]),
        { home: ownHome("2026-01-04T00:00:00.000Z") },
        { [own]: 4 },
        { target: "asks", menu: ["asks", "new"], dot: "bot-home:companion:asks" },
      ],
      [
        "opens the own Home of a Bot without projects",
        bot([]),
        { home: ownHome() },
        { [own]: 0 },
        { target: "bot-home-companion", menu: [], dot: own },
      ],
      [
        "opens nothing for a Bot without any Home",
        bot([]),
        { home: null },
        {},
        { target: null, menu: [], dot: null },
      ],
    ])("%s", (_case, summary, home, urgency, expected) => {
      expect(rail({ ...summary, ...home }, urgency)).toEqual(expected);
    });
  });
});

describe("the Bot's own Home", () => {
  const ownHomeContext = {
    projectId: ProjectId.make("bot-home-companion"),
    homeThreadId: ThreadId.make("bot-home:companion:bot-home-companion"),
    attachedAt: "2026-01-01T00:00:00.000Z",
    detachedAt: null,
    access: "read" as const,
  };
  const projectContext = {
    projectId: ProjectId.make("campaign-a"),
    homeThreadId: ThreadId.make("bot-home:companion:campaign-a"),
    attachedAt: "2026-01-01T00:00:00.000Z",
    detachedAt: null,
  };
  const bot: BotSummary = {
    id: BotId.make("companion"),
    name: "Companion",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    learningPolicy: "after_adoption",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
    pendingLearning: 0,
    projects: [projectContext],
    home: ownHomeContext,
  };

  it.each([
    [ownHomeContext.homeThreadId, true],
    [projectContext.homeThreadId, false],
    ["bot-home:companion", false],
    ["thread:bot-home-companion", false],
  ])("tells the own Home's thread %s from its id alone", (threadId, expected) => {
    expect(isBotOwnHomeThreadId(threadId)).toBe(expected);
  });

  it("holds a conversation's own task cards and its Home's learning, never a work thread's", () => {
    const inputOf = (threadId: string, projectId: ProjectId, botId = bot.id) => {
      const conversation = botConversationForThread([bot], ThreadId.make(threadId), {
        botId,
        projectId,
      });
      return conversation === null ? null : botHomeTaskListInput(conversation);
    };
    expect(inputOf("chat-a", projectContext.projectId)).toEqual({
      botId: bot.id,
      homeThreadId: "chat-a",
    });
    expect(inputOf("chat-own", ownHomeContext.projectId)).toEqual({
      botId: bot.id,
      homeThreadId: "chat-own",
    });
    expect(inputOf("bot-work:task-1", projectContext.projectId)).toBeNull();
    expect(inputOf("chat-b", ProjectId.make("unattached"))).toBeNull();
    expect(inputOf("chat-c", projectContext.projectId, BotId.make("other"))).toBeNull();
  });

  it("starts more conversations in the own Home and attached projects, never for an archived Bot", () => {
    const detached = { ...projectContext, projectId: ProjectId.make("old"), detachedAt: "later" };
    expect(botConversationProjectIds({ ...bot, projects: [projectContext, detached] })).toEqual([
      projectContext.projectId,
      ownHomeContext.projectId,
    ]);
    expect(botConversationProjectIds({ ...bot, home: null })).toEqual([projectContext.projectId]);
    expect(botConversationProjectIds({ ...bot, archivedAt: "later" })).toEqual([]);
  });

  it("loads every Home's cards by the Home that started them", () => {
    const inputOf = (threadId: string) => {
      const conversation = botConversationForThread([bot], ThreadId.make(threadId));
      return conversation === null ? null : botHomeTaskListInput(conversation);
    };
    expect(inputOf(projectContext.homeThreadId)).toEqual({
      botId: bot.id,
      homeThreadId: projectContext.homeThreadId,
    });
    expect(inputOf(ownHomeContext.homeThreadId)).toEqual({
      botId: bot.id,
      homeThreadId: ownHomeContext.homeThreadId,
    });
  });

  it.each<[string, BotSummary, string | null]>([
    ["the open own Home", bot, "Companion"],
    [
      "a removed own Home",
      { ...bot, home: { ...ownHomeContext, detachedAt: "2026-01-02T00:00:00.000Z" } },
      null,
    ],
    ["an own Home that was never opened", { ...bot, home: null }, null],
  ])("names the Bot of %s", (_case, summary, name) => {
    expect(
      botOfHomeThread([summary], {
        id: ownHomeContext.homeThreadId,
        projectId: ownHomeContext.projectId,
      })?.name ?? null,
    ).toBe(name);
  });

  it.each([
    ["Codex on a Mac", { home: null }, "darwin", null],
    ["Codex on a server whose platform is not reported", { home: null }, undefined, null],
    ["a server that is not a Mac", { home: null }, "linux", "Read access runs only"],
    ["Pi", { home: "pi_unsupported" }, "darwin", "Read access isn't available on Pi"],
    ["a reason a newer server added", { home: "future" }, "darwin", "Not available on this Bot's"],
  ])("explains when read access is unavailable on %s", (_case, home, platformOs, expected) => {
    const capabilities = {
      mcpGrants: null,
      ownMcpServers: null,
      noChangesRoutines: null,
      maintenance: null,
      homeCheck: null,
      failureDiagnosis: null,
      ...home,
    };
    const label = botOwnHomeReadUnavailableLabel({ capabilities, platformOs });
    if (expected === null) expect(label).toBeNull();
    else expect(label).toContain(expected);
  });
});

describe("home Bot task cards", () => {
  const environmentId = "env-a";
  const homeThreadId = ThreadId.make("bot-home:companion:campaign");
  const task = (
    id: string,
    overrides: Partial<{
      status: BotTaskStatus;
      completedAt: string | null;
      botId: string;
      projectId: string;
      homeThreadId: ThreadId;
    }> = {},
  ) => ({
    id: BotTaskId.make(id),
    botId: BotId.make(overrides.botId ?? "companion"),
    projectId: ProjectId.make(overrides.projectId ?? "campaign"),
    homeThreadId: overrides.homeThreadId ?? homeThreadId,
    status: overrides.status ?? "completed",
    completedAt:
      overrides.completedAt === undefined ? "2026-11-06T06:00:00.000Z" : overrides.completedAt,
  });
  const ids = (cards: { readonly visible: ReadonlyArray<{ readonly id: string }> }) =>
    cards.visible.map((card) => card.id);
  const tasks = [task("t1"), task("t2", { status: "failed" }), task("t3"), task("t4")];

  it("hides a finished card, keeps it hidden after a reload and shows it again", () => {
    const hidden = hideBotTaskCard([], environmentId, tasks[0]!);
    const reloadedHidden = JSON.parse(JSON.stringify(hidden)) as HiddenBotTaskCards;
    const reloadedTasks = tasks.map((entry) => ({ ...entry }));

    const cards = homeBotTaskCards(environmentId, reloadedTasks, homeThreadId, reloadedHidden);
    expect(ids(cards)).toEqual(["t2", "t3"]);
    expect(cards.hiddenKeys).toHaveLength(1);

    const shown = showBotTaskCards(reloadedHidden, cards.hiddenKeys);
    expect(ids(homeBotTaskCards(environmentId, reloadedTasks, homeThreadId, shown))).toEqual([
      "t1",
      "t2",
      "t3",
    ]);
  });

  it("counts only the newest Home cards, so hiding never pulls older tasks in", () => {
    const otherHome = task("t0", { homeThreadId: ThreadId.make("bot-home:companion:old") });
    const hidden = tasks
      .slice(0, 3)
      .reduce<HiddenBotTaskCards>((next, entry) => hideBotTaskCard(next, environmentId, entry), []);
    const cards = homeBotTaskCards(environmentId, [otherHome, ...tasks], homeThreadId, hidden);
    expect(ids(cards)).toEqual([]);
    expect(cards.hiddenKeys).toHaveLength(3);
  });

  it("never hides open work and shows a card again once its task runs or finishes anew", () => {
    const hidden = hideBotTaskCard([], environmentId, tasks[0]!);
    for (const status of ["accepted", "running", "waiting"] as const) {
      const open = task("t1", { status, completedAt: null });
      expect(hideBotTaskCard([], environmentId, open)).toEqual([]);
      expect(ids(homeBotTaskCards(environmentId, [open], homeThreadId, hidden))).toEqual(["t1"]);
    }
    const finishedAgain = task("t1", { completedAt: "2026-11-06T07:00:00.000Z" });
    expect(ids(homeBotTaskCards(environmentId, [finishedAgain], homeThreadId, hidden))).toEqual([
      "t1",
    ]);
  });

  it("names a card's project by its live title, else the kept one, else as removed", () => {
    const projects = [{ environmentId: "env-b", id: "campaign", title: "Elsewhere" }];
    const live = [...projects, { environmentId, id: "campaign", title: "Campaign" }];
    const kept = { projectId: ProjectId.make("campaign"), projectTitle: "Campaign (old)" };
    expect(botTaskProjectTitle(environmentId, kept, live)).toBe("Campaign");
    expect(botTaskProjectTitle(environmentId, kept, projects)).toBe("Campaign (old)");
    expect(botTaskProjectTitle(environmentId, { projectId: kept.projectId }, projects)).toBe(
      "Removed project",
    );
    const ownHomeRoutine = { projectId: botHomeProjectId(BotId.make("companion")) };
    expect(botTaskProjectTitle(environmentId, ownHomeRoutine, projects)).toBe("Own Home");
  });

  it("keeps hidden cards apart per environment, Bot and project", () => {
    const hidden = hideBotTaskCard([], environmentId, tasks[0]!);
    expect(ids(homeBotTaskCards("env-b", [tasks[0]!], homeThreadId, hidden))).toEqual(["t1"]);
    for (const other of [task("t1", { botId: "scout" }), task("t1", { projectId: "launch" })]) {
      expect(ids(homeBotTaskCards(environmentId, [other], homeThreadId, hidden))).toEqual(["t1"]);
    }
  });

  it("keeps other saved hides while deduplicating and bounding stored keys", () => {
    const otherBot = task("x1", { botId: "scout" });
    const kept = hideBotTaskCard([], environmentId, otherBot);
    const stale = hideBotTaskCard(kept, environmentId, task("gone"));
    const next = hideBotTaskCard(stale, environmentId, tasks[0]!);
    expect(next).toEqual([
      kept[0],
      botTaskCardKey(environmentId, task("gone")),
      botTaskCardKey(environmentId, tasks[0]!),
    ]);
    const repeated = hideBotTaskCard(next, environmentId, tasks[0]!);
    expect(repeated).toEqual(next);
    const bounded = Array.from({ length: 201 }, (_, index) =>
      task(`bounded-${index}`),
    ).reduce<HiddenBotTaskCards>((keys, entry) => hideBotTaskCard(keys, environmentId, entry), []);
    expect(bounded).toHaveLength(200);
    expect(bounded[0]).toBe(botTaskCardKey(environmentId, task("bounded-1")));
    expect(bounded.at(-1)).toBe(botTaskCardKey(environmentId, task("bounded-200")));
  });
});

describe("home Bot learning notices", () => {
  const scope = {
    environmentId: "env-a",
    botId: BotId.make("companion"),
    projectId: ProjectId.make("campaign"),
  };
  const notice = (
    entry: string,
    at: string,
    overrides: Partial<Pick<BotLearningNotice, "change" | "status">> = {},
  ): BotLearningNotice => ({
    entryId: BotLearningEntryId.make(entry),
    revision: 1,
    change: "added",
    at,
    kind: "preference",
    projectId: scope.projectId,
    text: `Lesson ${entry}`,
    origin: "correction",
    source: { kind: "agent", label: "Bot maintenance" },
    status: "active",
    proposed: false,
    currentRevision: 1,
    ...overrides,
  });
  const entriesOf = (groups: ReadonlyArray<BotLearningNoticeGroup>) =>
    groups.map((group) => group.notices.map((each) => each.entryId).join(","));
  // Newest first, as the server sends them: one maintenance pass, then older single changes.
  const notices = [
    notice("p3", "2026-11-17T10:00:00.040Z", { status: "pending" }),
    notice("p2", "2026-11-17T10:00:00.020Z"),
    notice("p1", "2026-11-17T10:00:00.000Z", { change: "retired", status: "retired" }),
    notice("d", "2026-11-17T09:00:00.000Z"),
    notice("c", "2026-11-17T08:00:00.000Z"),
    notice("b", "2026-11-17T07:00:00.000Z"),
    notice("a", "2026-11-16T07:00:00.000Z", { status: "pending" }),
  ];

  it("reads one maintenance pass as one group and keeps waiting proposals past the limit", () => {
    const { visible, hiddenKeys, folded, showGroupSummaries } = homeBotLearningNoticeGroups(
      scope,
      notices,
      [],
    );
    expect(entriesOf(visible)).toEqual(["p3,p2,p1", "d", "c", "a"]);
    expect(hiddenKeys).toEqual([]);
    expect(folded).toBe("5 new, 1 retired · 2 waiting for you");
    expect(showGroupSummaries).toBe(true);
    expect(homeBotLearningNoticeGroups(scope, notices.slice(0, 3), []).showGroupSummaries).toBe(
      false,
    );
    expect(visible.map(botLearningNoticeGroupSummary)).toEqual([
      "2 new, 1 retired · 1 waiting for you",
      "1 new",
      "1 new",
      "1 new · 1 waiting for you",
    ]);
  });

  it("hides a settled group until a newer change joins it", () => {
    const before = homeBotLearningNoticeGroups(scope, notices.slice(3, 5), []);
    // Two notices still show as they are; a third folds them into one row.
    expect(before.folded).toBeNull();
    expect(before.showGroupSummaries).toBe(true);
    const groups = before.visible;
    const hidden = hideBotHomeCard([], groups[0]!.key);
    const after = homeBotLearningNoticeGroups(scope, notices.slice(3, 5), hidden);
    expect(entriesOf(after.visible)).toEqual(["c"]);
    expect(after.hiddenKeys).toEqual([groups[0]!.key]);

    const joined = [notice("e", "2026-11-17T09:00:30.000Z"), ...notices.slice(3, 5)];
    expect(entriesOf(homeBotLearningNoticeGroups(scope, joined, hidden).visible)).toEqual([
      "e,d",
      "c",
    ]);
    // Another Home of the same Bot keeps its own hidden groups.
    const other = { ...scope, projectId: ProjectId.make("launch") };
    expect(
      entriesOf(homeBotLearningNoticeGroups(other, notices.slice(3, 5), hidden).visible),
    ).toEqual(["d", "c"]);
  });

  it("puts the stack with the newer card nearer the composer", () => {
    const groups = homeBotLearningNoticeGroups(scope, notices.slice(3, 5), []).visible;
    const at = (createdAt: string, completedAt: string | null = null) => ({
      createdAt,
      completedAt,
    });
    // A routine that finished after the memory change sits below it.
    expect(botHomeTaskCardsFirst([at("2026-11-17T09:30:00.000Z")], groups)).toBe(false);
    expect(
      botHomeTaskCardsFirst([at("2026-11-17T07:30:00.000Z", "2026-11-17T09:30:00.000Z")], groups),
    ).toBe(false);
    expect(botHomeTaskCardsFirst([at("2026-11-17T08:30:00.000Z")], groups)).toBe(true);
    expect(botHomeTaskCardsFirst([], groups)).toBe(true);
    expect(botHomeTaskCardsFirst([at("2026-11-17T08:30:00.000Z")], [])).toBe(false);
  });
});

describe("Bot model support", () => {
  it.each([
    ["an older server", {}, ["codex"]],
    [
      "a server that names its Bot providers",
      { botProviders: ["codex", "claudeAgent"] },
      ["codex", "claudeAgent"],
    ],
  ] as const)("offers the providers %s accepts", (_, capabilities, expected) => {
    expect(botProviderDrivers(capabilities)).toEqual(expected);
  });

  it.each([
    [
      "codex",
      ["reasoningEffort", "serviceTier", "cyberAccessProgram"],
      ["reasoningEffort", "serviceTier"],
    ],
    [
      "claudeAgent",
      ["effort", "thinking", "fastMode", "contextWindow", "ultracode"],
      ["effort", "thinking", "fastMode", "contextWindow"],
    ],
  ] as const)(
    "offers a %s Bot only the model options every Bot run honors",
    (driver, ids, kept) => {
      const descriptors = ids.map((id) => ({ id, label: id, type: "boolean" as const }));
      expect(
        botModelCapabilities(driver, { optionDescriptors: descriptors })?.optionDescriptors?.map(
          (descriptor) => descriptor.id,
        ),
      ).toEqual(kept);
    },
  );

  const capabilities = (noChangesRoutines: string | null) => ({
    mcpGrants: null,
    ownMcpServers: null,
    noChangesRoutines,
    maintenance: null,
    homeCheck: null,
    failureDiagnosis: null,
  });
  const saved = (allowChanges: boolean) =>
    ({
      bot: { botId: BotId.make("b"), allowChanges },
      schedule: { type: "fixed_time", timeOfDay: "09:00" },
    }) as ScheduledTask;
  const CLAUDE_NO_CHANGES =
    "No changes isn't available on Claude yet, because Claude can't enforce it. Switch the Bot to a Codex model for No changes routines.";

  it.each([
    ["an older server, new routine", undefined, null, false, true, null],
    ["a Codex Bot, new routine", capabilities(null), null, false, true, null],
    [
      "a Claude Bot, new routine",
      capabilities("claude_unsupported"),
      null,
      true,
      false,
      CLAUDE_NO_CHANGES,
    ],
    [
      "a Claude Bot, routine saved with changes allowed",
      capabilities("claude_unsupported"),
      saved(true),
      true,
      false,
      CLAUDE_NO_CHANGES,
    ],
    // Its access is never flipped silently; the server keeps it paused.
    [
      "a Claude Bot, routine saved as No changes",
      capabilities("claude_unsupported"),
      saved(false),
      false,
      true,
      CLAUDE_NO_CHANGES,
    ],
  ] as const)(
    "starts the routine form for %s on a choice the server accepts",
    (_, caps, task, allowChanges, offered, unavailableLabel) => {
      const draft = (task === null ? null : botRoutineDraft(task)) ?? emptyBotRoutineDraft(caps);
      expect(draft.allowChanges).toBe(allowChanges);
      expect(botRoutineNoChanges(caps, task)).toEqual({ offered, unavailableLabel });
    },
  );
});

describe("botRoutineUpsertInput", () => {
  const target = {
    botId: BotId.make("campaign-companion"),
    projectId: ProjectId.make("project-campaign"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  };
  const sessionAtMs = Date.parse("2026-11-06T19:00:00.000Z");
  const now = Date.parse("2026-11-02T12:00:00.000Z");

  it("edits a plain one-time Bot routine at its scheduled instant", () => {
    const runAt = "2026-11-06T17:30:45.000Z";
    const task = {
      title: "Reminder",
      prompt: "Prepare.",
      bot: { botId: target.botId, allowChanges: true },
      schedule: { type: "once", runAt },
    } as ScheduledTask;
    const draft = botRoutineDraft(task);
    expect(draft).toMatchObject({ timing: "once", runAtMs: Date.parse(runAt), allowChanges: true });
    if (draft?.timing !== "once") throw new Error("Expected a one-time routine");
    expect(botRoutineUpsertInput({ ...draft, watch: true }, target, now)).toMatchObject({
      input: {
        schedule: task.schedule,
        bot: { botId: target.botId, allowChanges: true, sessionAt: null, watch: false },
      },
    });
    expect(botRoutineUpsertInput(draft, target, Date.parse(runAt))).toHaveProperty("error");
    expect(botRoutineUpsertInput({ ...draft, runAtMs: null }, target, now)).toHaveProperty("error");
  });

  it("runs a session routine once, the lead time before the session", () => {
    const result = botRoutineUpsertInput(
      {
        title: " Session 12 ",
        prompt: "Prepare session 12.",
        allowChanges: false,
        // A watch repeats; a single dated run is never saved as one.
        watch: true,
        timing: "session",
        sessionAtMs,
        leadMinutes: 90,
      },
      target,
      now,
    );
    if (!("input" in result)) throw new Error(result.error);
    expect(result.input.title).toBe("Session 12");
    expect(result.input.schedule).toEqual({ type: "once", runAt: "2026-11-06T17:30:00.000Z" });
    expect(result.input.bot).toEqual({
      botId: target.botId,
      sessionAt: "2026-11-06T19:00:00.000Z",
      allowChanges: false,
      watch: false,
    });
    expect(result.input.runtimeMode).toBe("full-access");
    // Editing the saved routine starts from the same session and lead time.
    expect(
      botRoutineDraft({ ...result.input, bot: result.input.bot } as ScheduledTask),
    ).toMatchObject({
      timing: "session",
      sessionAtMs,
      leadMinutes: 90,
      allowChanges: false,
      watch: false,
    });
  });

  it("refuses a preparation time that has already passed", () => {
    const result = botRoutineUpsertInput(
      {
        title: "Prep",
        prompt: "Prepare.",
        allowChanges: true,
        watch: false,
        timing: "session",
        sessionAtMs,
        leadMinutes: 7 * 24 * 60,
      },
      target,
      now,
    );
    expect(result).toHaveProperty("error");
  });

  it("keeps a recurring routine on its time of day and weekdays", () => {
    const result = botRoutineUpsertInput(
      {
        title: "Weekly",
        prompt: "Prepare.",
        allowChanges: true,
        watch: false,
        timing: "recurring",
        timeOfDay: "18:00",
        weekdays: [5],
      },
      target,
      now,
    );
    expect(result).toMatchObject({
      input: {
        schedule: { type: "fixed_time", timeOfDay: "18:00", weekdays: [5] },
        bot: { botId: target.botId, sessionAt: null, allowChanges: true, watch: false },
      },
    });
  });

  it.each([
    ["a recurring No changes routine", false, true, null],
    ["a routine that allows changes", true, false, "A watch only reads, so it needs No changes."],
  ] as const)("saves a watch only on %s", (_, allowChanges, watch, unavailableLabel) => {
    const draft = {
      title: "Session watch",
      prompt: "Watch for upcoming sessions.",
      allowChanges,
      watch: true,
      timing: "recurring",
      timeOfDay: "08:00",
      weekdays: [],
    } as const;
    expect(botRoutineWatchUnavailableLabel(draft)).toBe(unavailableLabel);
    const result = botRoutineUpsertInput(draft, target, now);
    if (!("input" in result)) throw new Error(result.error);
    expect(result.input.bot?.watch).toBe(watch);
    // Editing it shows what the server runs: a flag kept with changes allowed is no watch.
    expect(
      botRoutineDraft({
        ...result.input,
        bot: { ...result.input.bot, watch: true },
      } as ScheduledTask)?.watch,
    ).toBe(watch);
  });
});

it("keeps working-note lines separate and rejects oversized drafts without truncation", () => {
  const note = {
    requests: [{ text: "Draft launch checklist", refs: [{ kind: "user" as const, revision: 1 }] }],
    waiting: [{ text: "Proposal: blue packaging", refs: [] }],
    decided: [],
    context: [],
  };
  const draft = botContinuationDraft(note);
  expect(draft.waiting).toBe("Proposal: blue packaging");
  expect(parseBotContinuationDraft(draft)).toEqual({
    note: {
      requests: [{ text: "Draft launch checklist" }],
      waiting: [{ text: "Proposal: blue packaging" }],
      decided: [],
      context: [],
    },
  });
  expect(parseBotContinuationDraft({ ...draft, requests: "a".repeat(401) })).toHaveProperty(
    "error",
  );
  expect(botContinuationWriterLabel({ kind: "user" })).toBe("Updated by you");
  expect(
    botContinuationRefCaption({
      kind: "message",
      messageId: MessageId.make("source"),
      ordinal: 1,
      digest: "digest",
      quote: "original",
      directUser: true,
      availability: "historical_unverified",
    }),
  ).toContain("historical/unverified");
});

it("shows a persisted enabled maintenance setting as stopped when the server cannot run it", () => {
  const view = {
    botId: BotId.make("bot"),
    projectId: ProjectId.make("project"),
    homeThreadId: ThreadId.make("home"),
    revision: 1,
    enabled: true,
    startedAt: "2026-11-01T00:00:00.000Z",
    unavailableReason: null,
    writable: true,
  };
  expect(botMaintenanceStatusLabel(view)).toBe("On");
  for (const [unavailableReason, explanation] of [
    ["no_tool_profile_unavailable", "needs a tool-free model profile"],
    ["codex_required", "Needs a Codex or Claude model"],
    ["claude_unsupported", "Not available on Claude on this server yet"],
    ["instance_unavailable", "provider is off or missing"],
    ["provider_signed_out", "Sign in to this Bot's provider"],
    ["codex_version_unsupported", "Update Codex"],
    ["claude_version_unsupported", "Update Claude Code"],
    ["platform_unsupported", "only when this server is a Mac"],
    ["claude_settings_unsupported", "can't use this Bot's Claude settings"],
    ["selected_model_unavailable", "model isn't available on its account"],
    ["option_unsupported", "model options isn't supported"],
    ["reason_from_a_newer_server", "Not available on this server."],
    ["constructor", "Not available on this server."],
  ] as const) {
    const unavailable = { ...view, unavailableReason };
    expect(botMaintenanceStatusLabel(unavailable)).toMatch(/^On · stopped · /);
    expect(botMaintenanceStatusLabel(unavailable)).toContain(explanation);
    expect(canToggleBotMaintenance(unavailable, false)).toBe(true);
  }
});

it("sums up a manual maintenance run, keeping steps and reasons from a newer server readable", () => {
  expect(
    botMaintenanceRunLabel({
      learning: { status: "partial", reason: null, active: 1, pending: 2 },
      note: { status: "deferred", reason: "home_active" },
      compaction: { status: "error", reason: "Bot maintenance is off for this project." },
    }),
  ).toBe(
    "Learned 1 lesson, 2 proposals waiting for you, more next run · Notes waited: the conversation was busy · Compaction didn't run: Bot maintenance is off for this project.",
  );
  expect(
    botMaintenanceRunLabel({
      learning: { status: "deferred", reason: "reason_from_newer_server", active: 0, pending: 0 },
      note: { status: "status_from_newer_server", reason: null },
      compaction: { status: "not_needed", reason: "below_threshold" },
    }),
  ).toBe(
    "Learning waited: reason from newer server · Notes status from newer server · No compaction needed",
  );
  // A revision was saved, just not from a read that showed the newest messages.
  expect(
    botMaintenanceRunLabel({
      learning: { status: "idle", reason: null, active: 0, pending: 0 },
      note: { status: "not_refreshed", reason: "not_shown" },
      compaction: { status: "not_needed", reason: "below_threshold" },
    }),
  ).toBe("Nothing new to learn · Notes saved, newest messages next run · No compaction needed");
});

it("keeps pausing maintenance reachable while the Bot form is locked", () => {
  const view = {
    botId: BotId.make("bot"),
    projectId: ProjectId.make("project"),
    homeThreadId: ThreadId.make("home"),
    revision: 1,
    enabled: true,
    startedAt: "2026-11-01T00:00:00.000Z",
    unavailableReason: null,
    writable: false,
  };
  expect(canToggleBotMaintenance(view, true)).toBe(true);
  const paused = { ...view, enabled: false, writable: true };
  expect(canToggleBotMaintenance(paused, false)).toBe(true);
  expect(canToggleBotMaintenance(paused, true)).toBe(false);
  expect(canToggleBotMaintenance({ ...paused, writable: false }, false)).toBe(false);
});

describe("bot learning", () => {
  const projectA = ProjectId.make("project-a");
  const projectB = ProjectId.make("project-b");
  const lesson = (
    id: string,
    minute: number,
    options: {
      readonly projectId?: ProjectId | null;
      readonly origin?: BotLearningRevision["origin"];
      readonly status?: BotLearningRevision["status"];
      readonly text?: string;
      readonly learnedInProjectId?: ProjectId;
    } = {},
  ): BotLearningEntry => {
    const projectId = options.projectId === undefined ? projectA : options.projectId;
    return {
      id: BotLearningEntryId.make(id),
      projectId,
      kind: "preference",
      revisions: [
        {
          revision: 1,
          projectId,
          text: options.text ?? `Lesson ${id}.`,
          rationale: `Why ${id}.`,
          evidence: `Quote ${id}.`,
          origin: options.origin ?? "correction",
          source: { kind: "user" },
          learnedInProjectId: options.learnedInProjectId ?? projectA,
          status: options.status ?? "active",
          baseRevision: null,
          conflictsWithInstruction: false,
          createdAt: `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`,
          decidedAt: null,
        },
      ],
    };
  };
  it("shows the server's selection for one project and nothing of another", () => {
    const entries = [
      lesson("in", 1),
      lesson("out", 2),
      lesson("retired", 3, { status: "retired" }),
      lesson("shared-in", 4, { projectId: null }),
      lesson("shared-out", 5, { projectId: null }),
      lesson("other", 6, { projectId: projectB }),
    ];
    const context = {
      projectId: projectA,
      homeThreadId: ThreadId.make("home"),
      attachedAt: "2026-01-01T00:00:00.000Z",
      detachedAt: null,
      guidance: "",
      sources: [],
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const turnLearning = {
      selected: [BotLearningEntryId.make("in"), BotLearningEntryId.make("shared-in")],
      eligible: 4,
      chars: 1_234,
    };
    const view = botTurnLearningView(
      { projects: [{ ...context, turnLearning }], learning: entries },
      projectA,
    );
    expect(view?.summary).toBe(
      "Next turn here: 2 of 4 entries in context · 1,234 of 16,000 characters",
    );
    expect(entries.map((entry) => view?.markerOf(entry))).toEqual([
      "In context",
      "On demand",
      null,
      "In context",
      "On demand",
      null,
    ]);
    expect(view?.shared.map(({ entry, marker }) => [entry.id, marker])).toEqual([
      ["shared-in", "In context"],
      ["shared-out", "On demand"],
    ]);
    // A server that does not report the selection shows nothing rather than a guess.
    expect(botTurnLearningView({ projects: [context], learning: entries }, projectA)).toBeNull();
  });

  it("shows a suggestion on its lesson while the other project's copy is in use", () => {
    const entries = [
      lesson("here", 1, { text: "Use metric units." }),
      lesson("same", 2, { projectId: projectB, text: "Use metric units." }),
      lesson("reworded", 3, { projectId: projectB, text: "Metric only." }),
      lesson("gone", 4, { projectId: projectB, status: "retired" }),
    ];
    const pairWith = (matched: string) => ({
      entryId: BotLearningEntryId.make("here"),
      revision: 1,
      matchedEntryId: BotLearningEntryId.make(matched),
      matchedRevision: 1,
    });
    const suggestionOf = (matched: string, dismissedAt: string | null = null) =>
      botLearningViews(entries, projectA, [{ ...pairWith(matched), dismissedAt }])[0]?.suggestion;
    expect(suggestionOf("same")).toEqual({
      pair: pairWith("same"),
      projectId: projectB,
      text: null,
      dismissed: false,
    });
    expect(suggestionOf("reworded", "2026-01-02T00:00:00.000Z")).toEqual({
      pair: pairWith("reworded"),
      projectId: projectB,
      text: "Metric only.",
      dismissed: true,
    });
    expect(suggestionOf("gone")).toBeUndefined();
    expect(botLearningViews(entries, projectA)[0]?.suggestion).toBeUndefined();
  });

  const bot = {
    id: BotId.make("bot"),
    projects: [
      { projectId: projectB, detachedAt: null },
      { projectId: ProjectId.make("project-c"), detachedAt: "2026-11-01T00:00:00.000Z" },
    ],
  };
  it.each([
    {
      name: "rewords a project lesson in its project",
      entry: lesson("local", 0, { projectId: projectB }),
      change: { text: "  New wording.  " },
      expected: { projectId: projectB, text: "New wording." },
    },
    {
      name: "moves a project lesson to all projects with its rationale and evidence",
      entry: lesson("local", 0, { projectId: projectB }),
      change: { scope: "bot" as const },
      expected: {
        projectId: projectB,
        text: "Lesson local.",
        rationale: "Why local.",
        evidence: "Quote local.",
        scope: "bot",
      },
    },
    {
      name: "rewords a shared lesson from an attached project once its own was detached",
      entry: lesson("shared", 0, {
        projectId: null,
        learnedInProjectId: ProjectId.make("project-c"),
      }),
      change: { text: "Shared wording." },
      expected: { projectId: projectB, text: "Shared wording." },
    },
  ])("$name", ({ entry, change, expected }) => {
    expect(botLearningRevisionInput(bot, entry, change)).toEqual({
      botId: bot.id,
      kind: "preference",
      replaces: { entryId: entry.id, revision: 1 },
      ...expected,
    });
  });

  it("cannot revise a lesson without an attached project to record it from", () => {
    const detached = { ...bot, projects: bot.projects.slice(1) };
    expect(
      botLearningRevisionInput(detached, lesson("shared", 0, { projectId: null }), { text: "x" }),
    ).toBeNull();
  });

  it("labels the revisions that change which projects a lesson applies to", () => {
    const [first] = lesson("moving", 0).revisions;
    const revision = (
      number: number,
      projectId: ProjectId | null,
      baseRevision: number | null,
      status: BotLearningRevision["status"],
    ): BotLearningRevision => ({
      ...(first ?? expect.unreachable()),
      revision: number,
      projectId,
      baseRevision,
      status,
    });
    const entry: BotLearningEntry = {
      ...lesson("moving", 0),
      revisions: [
        revision(1, projectA, null, "superseded"),
        revision(2, null, 1, "superseded"),
        revision(3, null, 2, "superseded"),
        revision(4, projectA, 3, "active"),
        revision(5, projectA, 4, "pending"),
        revision(6, null, 4, "pending"),
      ],
    };
    expect(entry.revisions.map((each) => botLearningScopeChange(entry, each))).toEqual([
      null,
      "moves to all projects",
      null,
      "moves to one project",
      null,
      "moves to all projects",
    ]);
  });
});

it("keeps notification results scoped to their task, project and work thread", () => {
  const task = {
    id: BotTaskId.make("task"),
    projectId: ProjectId.make("project"),
    workThreadId: ThreadId.make("work"),
  };
  const thread = { taskId: task.id, projectId: task.projectId, threadId: task.workThreadId };
  expect(botTaskResultMatchesThread(task, thread)).toBe(true);
  expect(botTaskResultMatchesThread(task, { ...thread, taskId: "other" })).toBe(false);
  expect(botTaskResultMatchesThread(task, { ...thread, projectId: ProjectId.make("other") })).toBe(
    false,
  );
  expect(botTaskResultMatchesThread(task, { ...thread, threadId: ThreadId.make("other") })).toBe(
    false,
  );
});

describe("Bot focus", () => {
  const focus = { environmentId: EnvironmentId.make("env-a"), botId: BotId.make("bot-1") };
  const thread = (id: string, environmentId: string, botId?: string) => ({
    id,
    environmentId,
    ...(botId === undefined ? {} : { botId }),
  });

  it("moves the focused Bot's threads first and keeps both parts in order", () => {
    const threads = [
      thread("a", "env-a"),
      thread("b", "env-a", "bot-1"),
      thread("c", "env-a", "bot-2"),
      thread("d", "env-b", "bot-1"),
      thread("e", "env-a", "bot-1"),
    ];

    expect(botFocusThreadsFirst(threads, focus).map((entry) => entry.id)).toEqual([
      "b",
      "e",
      "a",
      "c",
      "d",
    ]);
  });

  it("keeps a group the focus would split as one block, at its first member's place", () => {
    const grouped = (id: string, botId?: string) => ({
      ...thread(id, "env-a", botId),
      group: { id: "G", name: "G" },
    });
    // A thread dropped into Active from Pinned joins G and is the focused Bot's.
    const threads = [thread("a", "env-a"), grouped("g1"), grouped("dropped", "bot-1")];

    expect(botFocusThreadsFirst(threads, focus).map((entry) => entry.id)).toEqual([
      "dropped",
      "a",
      "g1",
    ]);
    expect(botFocusBlocksFirst(threads, focus).map((entry) => entry.id)).toEqual([
      "dropped",
      "g1",
      "a",
    ]);
  });

  it("keeps the list itself when no thread moves", () => {
    const unfocused = [thread("a", "env-a"), thread("b", "env-a", "bot-1")];
    const alreadyFirst = [thread("a", "env-a", "bot-1"), thread("b", "env-a")];

    expect(botFocusThreadsFirst(unfocused, null)).toBe(unfocused);
    expect(botFocusThreadsFirst(alreadyFirst, focus)).toEqual(alreadyFirst);
    expect(botFocusThreadsFirst([thread("a", "env-a")], focus)).toEqual([thread("a", "env-a")]);
  });

  it("recognizes only the focused Bot's own Home in its environment", () => {
    const projectId = botHomeProjectId(focus.botId);

    expect(isBotFocusHomeProject(focus, { environmentId: "env-a", projectId })).toBe(true);
    expect(isBotFocusHomeProject(focus, { environmentId: "env-b", projectId })).toBe(false);
    expect(
      isBotFocusHomeProject(focus, {
        environmentId: "env-a",
        projectId: botHomeProjectId(BotId.make("bot-2")),
      }),
    ).toBe(false);
  });
});
