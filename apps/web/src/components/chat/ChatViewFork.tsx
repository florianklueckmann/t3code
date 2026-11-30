// The fork's additions to ChatView.tsx live here, so that file keeps only small call sites and
// upstream syncs conflict less.
import {
  type BotId,
  type EnvironmentId,
  isBotHomeProjectId,
  mayBeBotHomeThreadId,
  mayBeBotWorkThreadId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import type { ComponentProps } from "react";

import { isBotConversationThread } from "../BotConversation.logic";
import { BotConversationDraftHeadline } from "./BotConversationDraftHeadline";
import { BotHomeCards } from "./BotHomeCards";
import { DraftHeroHeadline } from "./DraftHeroHeadline";

export { useConversationRecovery } from "./useConversationRecovery";

interface BotDraft {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly botId?: BotId | undefined;
}

/**
 * A Bot's own Home runs in its hidden project's folder, which holds none of the user's work, so
 * terminals, files, git, scripts and pull requests stay out.
 */
export const isBotOwnHomeProject = (project: { readonly id: ProjectId } | null) =>
  project !== null && isBotHomeProjectId(project.id);

/** Whether a thread may choose where it works; upstream's own rules still apply on top. */
export const botAllowsWorkspaceModes = (input: {
  readonly draftThread: BotDraft | null | undefined;
  readonly isServerThread: boolean;
  readonly activeThread: { readonly id: ThreadId; readonly botId?: BotId | undefined } | undefined;
}) =>
  // The server runs a Bot conversation in the project root, like its Home.
  input.draftThread?.botId === undefined &&
  // A task's work thread keeps its own worktree.
  (!input.isServerThread ||
    input.activeThread?.botId === undefined ||
    mayBeBotWorkThreadId(input.activeThread.id));

/** The draft hero's headline; a new Bot conversation shows its Bot and where it works. */
export function DraftHeadline({
  draftThread,
  ...heroProps
}: ComponentProps<typeof DraftHeroHeadline> & {
  readonly draftThread: BotDraft | null | undefined;
}) {
  return heroProps.draftId !== null && draftThread?.botId !== undefined ? (
    <BotConversationDraftHeadline
      draftId={heroProps.draftId}
      environmentId={draftThread.environmentId}
      botId={draftThread.botId}
      projectId={draftThread.projectId}
    />
  ) : (
    <DraftHeroHeadline {...heroProps} />
  );
}

/** A Bot Home's or Bot conversation's task and memory cards above the composer. */
export function BotHomeCardsSlot({
  isServerThread,
  thread,
  capabilities,
}: {
  readonly isServerThread: boolean;
  readonly thread:
    | (ComponentProps<typeof BotHomeCards>["thread"] & {
        readonly environmentId: EnvironmentId;
        readonly id: ThreadId;
      })
    | undefined;
  readonly capabilities:
    | { readonly botRoutines?: boolean; readonly botLearningNotices?: boolean }
    | undefined;
}) {
  if (
    !isServerThread ||
    !thread ||
    !(mayBeBotHomeThreadId(thread.id) || isBotConversationThread(thread)) ||
    (capabilities?.botRoutines !== true && capabilities?.botLearningNotices !== true)
  ) {
    return null;
  }
  return (
    <BotHomeCards
      environmentId={thread.environmentId}
      threadId={thread.id}
      thread={thread}
      tasks={capabilities.botRoutines === true}
      learningNotices={capabilities.botLearningNotices === true}
    />
  );
}
