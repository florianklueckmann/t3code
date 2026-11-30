import {
  type BotId,
  botHomeProjectId,
  type EnvironmentId,
  mayBeBotHomeThreadId,
  type ProjectId,
} from "@t3tools/contracts";

/** A Bot's hidden own-Home project as the thread list shows it: a folder named after the Bot. */
export interface BotHomeFolder {
  readonly key: string;
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

/**
 * Folders for the Bots whose own Home holds a conversation besides the Home itself. The Home
 * opens from the Bot row, so a Bot with only its Home gets none.
 */
export function botHomeFolders(input: {
  readonly threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: string;
    readonly projectId: string;
    readonly archivedAt: string | null;
  }>;
  readonly bots: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly bot: { readonly id: BotId; readonly name: string };
  }>;
  readonly environmentId: EnvironmentId | null;
}): ReadonlyArray<BotHomeFolder> {
  const occupied = new Set(
    input.threads.flatMap((thread) =>
      thread.archivedAt === null && !mayBeBotHomeThreadId(thread.id)
        ? [`${thread.environmentId}:${thread.projectId}`]
        : [],
    ),
  );
  return input.bots.flatMap(({ environmentId, bot }) => {
    if (input.environmentId !== null && environmentId !== input.environmentId) return [];
    const projectId = botHomeProjectId(bot.id);
    const scopedKey = `${environmentId}:${projectId}`;
    return occupied.has(scopedKey)
      ? [{ key: `bot-home-folder:${scopedKey}`, title: bot.name, environmentId, projectId }]
      : [];
  });
}
