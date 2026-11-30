import { botConversationProjectIds } from "@t3tools/client-runtime/bots";
import { type BotSummary, isBotHomeProjectId, type ProjectId } from "@t3tools/contracts";

type ConversationBot = Pick<BotSummary, "archivedAt" | "projects" | "home">;

/** Where "New conversation" starts: the Bot's own Home while it is open, else its first project. */
export function botConversationDefaultProjectId(bot: ConversationBot): ProjectId | null {
  const projectIds = botConversationProjectIds(bot);
  return projectIds.find((projectId) => isBotHomeProjectId(projectId)) ?? projectIds[0] ?? null;
}

/**
 * The projects a Bot conversation draft offers. Until the Bot loads (offline, or still
 * connecting), only the draft's own project, so the draft opens as it was left.
 */
export function botConversationDraftProjectIds(
  bot: ConversationBot | null,
  stampedProjectId: ProjectId,
): ReadonlyArray<ProjectId> {
  return bot === null ? [stampedProjectId] : botConversationProjectIds(bot);
}
