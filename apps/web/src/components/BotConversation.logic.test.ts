import {
  BotId,
  botHomeProjectId,
  type BotSummary,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  botConversationDefaultProjectId,
  botConversationProjectOptions,
  botOwnHomeConversationProjectRefs,
  isBotConversationThread,
  nameBotOwnHomeFolders,
} from "./BotConversation.logic";

const environmentId = EnvironmentId.make("env-1");
const botId = BotId.make("ada");
const ownHomeProjectId = botHomeProjectId(botId);
const attached = ProjectId.make("project-attached");
const detached = ProjectId.make("project-detached");
const context = (projectId: ProjectId, detachedAt: string | null = null) => ({
  projectId,
  homeThreadId: ThreadId.make(`bot-home:${botId}:${projectId}`),
  attachedAt: "2026-01-01T00:00:00.000Z",
  detachedAt,
});
const bot: BotSummary = {
  id: botId,
  name: "Ada",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  learningPolicy: "after_adoption",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  pendingLearning: 0,
  projects: [context(attached), context(detached, "2026-02-01T00:00:00.000Z")],
  home: { ...context(ownHomeProjectId), access: "read" },
};
const withoutOwnHome: BotSummary = { ...bot, home: null };

describe("Bot conversation targets", () => {
  it("starts on the open own Home, else on the first attached project", () => {
    expect(botConversationDefaultProjectId(bot)).toBe(ownHomeProjectId);
    expect(botConversationDefaultProjectId(withoutOwnHome)).toBe(attached);
    expect(
      botConversationDefaultProjectId({ ...withoutOwnHome, projects: [context(detached, "x")] }),
    ).toBeNull();
    expect(
      botConversationDefaultProjectId({ ...bot, archivedAt: "2026-03-01T00:00:00.000Z" }),
    ).toBeNull();
  });

  it("offers No project first, then attached projects, never a detached one", () => {
    const titles = new Map([[attached, "Widgets"]]);
    expect(botConversationProjectOptions(bot, (id) => titles.get(id) ?? null)).toEqual([
      { projectId: ownHomeProjectId, label: "No project", ownHome: true },
      { projectId: attached, label: "Widgets", ownHome: false },
    ]);
    expect(botConversationProjectOptions(withoutOwnHome, () => null)).toEqual([
      { projectId: attached, label: "Unknown project", ownHome: false },
    ]);
  });

  it("tells a conversation from a Home, a work thread and an ordinary thread", () => {
    expect(isBotConversationThread({ id: "thread-1", botId })).toBe(true);
    expect(isBotConversationThread({ id: `bot-home:${botId}:${attached}`, botId })).toBe(false);
    expect(isBotConversationThread({ id: "bot-work:task-1", botId })).toBe(false);
    expect(isBotConversationThread({ id: "thread-2" })).toBe(false);
  });
});

describe("Bot own-Home sidebar folders", () => {
  const thread = (id: string, projectId: ProjectId, archivedAt: string | null = null) => ({
    environmentId,
    id,
    projectId,
    archivedAt,
  });

  it("lists an own-Home project once it holds an unarchived thread besides the Home", () => {
    expect(
      botOwnHomeConversationProjectRefs([
        thread(`bot-home:${botId}:${ownHomeProjectId}`, ownHomeProjectId),
        thread("thread-archived", ownHomeProjectId, "2026-03-01T00:00:00.000Z"),
        thread("thread-in-project", attached),
      ]),
    ).toEqual([]);
    expect(
      botOwnHomeConversationProjectRefs([
        thread("thread-1", ownHomeProjectId),
        thread("thread-2", ownHomeProjectId),
      ]),
    ).toEqual([{ environmentId, projectId: ownHomeProjectId }]);
  });

  it("names a folder after its Bot and keeps the title while the Bot is unknown", () => {
    const folder = { id: ownHomeProjectId, environmentId, displayName: "bot-home-ada" };
    expect(nameBotOwnHomeFolders([folder], [{ environmentId, bot }])).toEqual([
      {
        ...folder,
        displayName: "Ada",
        bot: {
          id: botId,
          modelSelection: bot.modelSelection,
          appearance: bot.appearance,
        },
      },
    ]);
    expect(
      nameBotOwnHomeFolders([folder], [{ environmentId: EnvironmentId.make("env-2"), bot }]),
    ).toEqual([folder]);
  });
});
