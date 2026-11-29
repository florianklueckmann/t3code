import { describe, expect, it } from "vite-plus/test";
import {
  BotId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type BotDetail,
  type ModelSelection,
  type ServerConfig,
} from "@t3tools/contracts";

import { buildHiddenModelManagementGroups } from "../../lib/modelOptions";
import {
  attachBotProjectDraft,
  botDraftFromDetail,
  detachBotProjectDraft,
  emptyBotSourceDraft,
  botModelOptionFilter,
  hasBotDraftChanges,
  newBotDraft,
  planBotSave,
  updateBotProjectDraft,
  withoutRemovedBotDraftProjects,
} from "./botDraft";

const botId = BotId.make("bot-1");
const docs = ProjectId.make("docs");
const app = ProjectId.make("app");
const model: ModelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
const at = "2026-11-01T00:00:00.000Z";

function context(projectId: ProjectId, detached = false) {
  return {
    projectId,
    homeThreadId: ThreadId.make(`bot-home:${botId}:${projectId}`),
    attachedAt: at,
    detachedAt: detached ? at : null,
    guidance: "Answer briefly.",
    sources: [{ label: "Handbook", location: "docs/handbook.md" }],
    updatedAt: at,
  };
}

const detail: BotDetail = {
  id: botId,
  name: "Docs helper",
  instructions: "Be precise.",
  modelSelection: model,
  learningPolicy: "automatic",
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
  projects: [context(docs), context(app, true)],
  learning: [],
  pendingLearning: 0,
};

describe("planBotSave", () => {
  it("creates a new Bot before attaching its projects", () => {
    const draft = attachBotProjectDraft(
      { ...newBotDraft(botId, model), name: " Helper ", learningPolicy: "after_adoption" },
      docs,
    );
    expect(planBotSave(newBotDraft(botId, model), draft)).toEqual({
      steps: [
        {
          type: "create",
          input: {
            botId,
            name: "Helper",
            instructions: "",
            modelSelection: model,
            learningPolicy: "after_adoption",
          },
        },
        { type: "attach", input: { botId, projectId: docs, guidance: "", sources: [] } },
      ],
    });
  });

  it("requires an explicit learning policy", () => {
    const draft = { ...newBotDraft(botId, model), name: "Helper" };
    expect(planBotSave(newBotDraft(botId, model), draft)).toHaveProperty("error");
  });

  it("sends only the changed fields and contexts of an existing Bot", () => {
    const baseline = botDraftFromDetail(detail);
    const draft = updateBotProjectDraft({ ...baseline, name: "Docs bot" }, docs, {
      sources: [...baseline.projects[0]!.sources, emptyBotSourceDraft()],
    });
    expect(planBotSave(baseline, draft)).toEqual({
      steps: [{ type: "update", input: { botId, name: "Docs bot" } }],
    });
  });

  it("saves a changed task limit and refuses one out of bounds", () => {
    const baseline = botDraftFromDetail({ ...detail, taskLimit: 5 });
    expect(planBotSave(baseline, { ...baseline, taskLimit: " 2 " })).toEqual({
      steps: [{ type: "update", input: { botId, taskLimit: 2 } }],
    });
    for (const taskLimit of ["0", "21", "2.5", ""])
      expect(planBotSave(baseline, { ...baseline, taskLimit })).toHaveProperty("error");
  });

  it("saves a chosen look and resets it to the default", () => {
    const look = { color: "lime", face: "wink", topper: "bow" } as const;
    const plain = botDraftFromDetail(detail);
    expect(planBotSave(plain, { ...plain, appearance: look })).toEqual({
      steps: [{ type: "update", input: { botId, appearance: look } }],
    });
    const styled = botDraftFromDetail({ ...detail, appearance: look });
    expect(planBotSave(styled, { ...styled, appearance: { ...look } })).toEqual({ steps: [] });
    expect(planBotSave(styled, { ...styled, appearance: null })).toEqual({
      steps: [{ type: "update", input: { botId, appearance: null } }],
    });
  });

  it("detaches, reattaches with kept context, and updates guidance", () => {
    const baseline = botDraftFromDetail(detail);
    const draft = updateBotProjectDraft(
      attachBotProjectDraft(detachBotProjectDraft(baseline, baseline, docs), app),
      app,
      { guidance: "New guidance" },
    );
    expect(planBotSave(baseline, draft)).toEqual({
      steps: [
        { type: "detach", input: { botId, projectId: docs } },
        {
          type: "attach",
          input: {
            botId,
            projectId: app,
            guidance: "New guidance",
            sources: [{ label: "Handbook", location: "docs/handbook.md" }],
          },
        },
      ],
    });
  });

  it("leaves out projects removed elsewhere and keeps the other edits", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const removedAttach = ProjectId.make("removed");
    const opened = botDraftFromDetail(detail);
    const edited = updateBotProjectDraft(
      updateBotProjectDraft(
        attachBotProjectDraft(
          attachBotProjectDraft({ ...opened, name: "Docs bot" }, app),
          removedAttach,
        ),
        docs,
        { guidance: "Edited before the removal" },
      ),
      app,
      { guidance: "New guidance" },
    );
    // Another client removed `docs` and `removed`; a project of another environment keeps its id.
    const projects = [
      { environmentId, id: app },
      { environmentId: EnvironmentId.make("environment-2"), id: docs },
    ];
    const baseline = withoutRemovedBotDraftProjects(environmentId, opened, projects);
    const draft = withoutRemovedBotDraftProjects(environmentId, edited, projects);
    expect(draft.projects.map((project) => project.projectId)).toEqual([app]);
    // No project list yet (the shell is not live): nothing counts as removed.
    expect(withoutRemovedBotDraftProjects(environmentId, edited, null)).toBe(edited);
    expect(planBotSave(baseline, draft)).toEqual({
      steps: [
        { type: "update", input: { botId, name: "Docs bot" } },
        {
          type: "attach",
          input: {
            botId,
            projectId: app,
            guidance: "New guidance",
            sources: [{ label: "Handbook", location: "docs/handbook.md" }],
          },
        },
      ],
    });
  });

  it("rejects a preferred source missing its location", () => {
    const baseline = botDraftFromDetail(detail);
    const draft = updateBotProjectDraft(baseline, docs, {
      sources: [{ id: "x", label: "Wiki", location: " " }],
    });
    expect(planBotSave(baseline, draft)).toHaveProperty("error");
  });
});

describe("hasBotDraftChanges", () => {
  it("matches a draft read twice from the same detail", () => {
    expect(hasBotDraftChanges(botDraftFromDetail(detail), botDraftFromDetail(detail))).toBe(false);
  });

  it("drops a never-saved project instead of leaving a change behind", () => {
    const baseline = botDraftFromDetail(detail);
    const added = attachBotProjectDraft(baseline, ProjectId.make("new"));
    expect(hasBotDraftChanges(baseline, added)).toBe(true);
    expect(
      hasBotDraftChanges(baseline, detachBotProjectDraft(added, baseline, ProjectId.make("new"))),
    ).toBe(false);
  });
});

describe("Bot model picker", () => {
  // regression: T3B-7 managing hidden models offered providers Bots cannot run on
  it.each([
    ["an older server", undefined, ["codex_work", "codex_personal"]],
    [
      "a server that runs Bots on Codex and Claude",
      ["codex", "claudeAgent"],
      ["codex_work", "codex_personal", "claudeAgent"],
    ],
  ] as const)("reveals hidden models only on providers %s accepts", (_, botProviders, offered) => {
    const instances = [
      ["codex_work", "codex"],
      ["codex_personal", "codex"],
      ["claudeAgent", "claudeAgent"],
      ["opencode", "opencode"],
    ] as const;
    const config = {
      environment: {
        capabilities: botProviders === undefined ? {} : { botProviders: [...botProviders] },
      },
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: Object.fromEntries(
          instances.map(([instanceId, driver]) => [instanceId, { driver, enabled: true }]),
        ),
        providerModelPreferences: {
          codex_work: { hiddenModels: ["gpt-old"], modelOrder: [] },
        },
      },
      providers: instances.map(([instanceId, driver]) => ({
        instanceId,
        driver,
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        models: [
          { slug: "gpt-5", name: "GPT-5", capabilities: null },
          { slug: "gpt-old", name: "GPT Old", capabilities: null },
        ],
      })),
    } as unknown as ServerConfig;
    const managedGroups = (isEligible: ReturnType<typeof botModelOptionFilter> | undefined) =>
      buildHiddenModelManagementGroups({
        config,
        selectedModel: null,
        lockedProviderInstanceId: undefined,
        projectId: null,
        isEligible,
      }).map((group) => [group.providerKey, group.models.map((option) => option.selection.model)]);

    expect(managedGroups(botModelOptionFilter(config))).toEqual(
      offered.map((providerKey) => [providerKey, ["gpt-5", "gpt-old"]]),
    );
    expect(managedGroups(undefined).map(([providerKey]) => providerKey)).toEqual([
      "codex_work",
      "codex_personal",
      "claudeAgent",
      "opencode",
    ]);
  });
});
