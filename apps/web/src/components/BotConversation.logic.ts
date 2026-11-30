import { botConversationProjectIds, botOwnHome, isBotOwnHome } from "@t3tools/client-runtime/bots";
import {
  botHomeProjectId,
  type BotSummary,
  type EnvironmentId,
  isBotHomeProjectId,
  mayBeBotHomeThreadId,
  mayBeBotWorkThreadId,
  type ProjectId,
  type ScopedProjectRef,
} from "@t3tools/contracts";

type BotConversationTargets = Pick<BotSummary, "archivedAt" | "projects" | "home">;

/** Where a conversation opened from the Bot itself starts: its own Home if open, else its first project. */
export function botConversationDefaultProjectId(bot: BotConversationTargets): ProjectId | null {
  return botOwnHome(bot)?.projectId ?? botConversationProjectIds(bot)[0] ?? null;
}

export interface BotConversationProjectOption {
  readonly projectId: ProjectId;
  readonly label: string;
  readonly ownHome: boolean;
}

/** The projects a conversation draft can move between, "No project" (the own Home) first. */
export function botConversationProjectOptions(
  bot: BotConversationTargets,
  projectTitle: (projectId: ProjectId) => string | null,
): ReadonlyArray<BotConversationProjectOption> {
  const options = botConversationProjectIds(bot).map((projectId) =>
    isBotOwnHome({ projectId })
      ? { projectId, label: "No project", ownHome: true }
      : { projectId, label: projectTitle(projectId) ?? "Unknown project", ownHome: false },
  );
  return options.toSorted((left, right) => Number(right.ownHome) - Number(left.ownHome));
}

/** A thread the server linked to a Bot that is neither one of its Homes nor a task's work thread. */
export function isBotConversationThread(thread: {
  readonly id: string;
  readonly botId?: string | undefined;
}): boolean {
  return (
    thread.botId !== undefined &&
    !mayBeBotHomeThreadId(thread.id) &&
    !mayBeBotWorkThreadId(thread.id)
  );
}

/**
 * The Bots' hidden own-Home projects that hold an unarchived conversation in `threads`, first
 * seen first. The Homes themselves stay out: they live in the Bot bar.
 */
export function botOwnHomeConversationProjectRefs(
  threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: string;
    readonly projectId: ProjectId;
    readonly archivedAt: string | null;
  }>,
): ReadonlyArray<ScopedProjectRef> {
  const refs = new Map<string, ScopedProjectRef>();
  for (const thread of threads) {
    if (
      thread.archivedAt !== null ||
      !isBotHomeProjectId(thread.projectId) ||
      mayBeBotHomeThreadId(thread.id)
    ) {
      continue;
    }
    const key = `${thread.environmentId}:${thread.projectId}`;
    if (!refs.has(key)) {
      refs.set(key, { environmentId: thread.environmentId, projectId: thread.projectId });
    }
  }
  return [...refs.values()];
}

/** Names each own-Home folder after its Bot and links the Bot; a folder whose Bot is unknown keeps its title. */
export function nameBotOwnHomeFolders<
  TGroup extends {
    readonly id: ProjectId;
    readonly environmentId: EnvironmentId;
    readonly displayName: string;
  },
>(
  groups: ReadonlyArray<TGroup>,
  bots: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly bot: BotSummary }>,
): ReadonlyArray<
  TGroup & { readonly bot?: Pick<BotSummary, "id" | "modelSelection" | "appearance"> }
> {
  return groups.map((group) => {
    const bot = bots.find(
      (entry) =>
        entry.environmentId === group.environmentId && botHomeProjectId(entry.bot.id) === group.id,
    )?.bot;
    return bot === undefined
      ? group
      : {
          ...group,
          displayName: bot.name,
          bot: { id: bot.id, modelSelection: bot.modelSelection, appearance: bot.appearance },
        };
  });
}
