import {
  botConversationForThread,
  type BotConversationThread,
  botHomeTaskCardsFirst,
  botHomeTaskListInput,
  HiddenBotTaskCards,
  homeBotLearningNoticeGroups,
  homeBotTaskCards,
} from "@t3tools/client-runtime/bots";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { BotLearningNotices } from "./BotLearningNotices";
import { BotTaskCards, HIDDEN_BOT_TASK_CARDS_STORAGE_KEY } from "./BotTaskCards";

/** A Bot Home's task and memory cards in time order; nothing for other threads. */
export function BotHomeCards({
  environmentId,
  threadId,
  thread,
  tasks,
  learningNotices,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly thread: BotConversationThread;
  readonly tasks: boolean;
  readonly learningNotices: boolean;
}) {
  const botsQuery = useEnvironmentQuery(serverEnvironment.botsLive({ environmentId, input: {} }));
  const conversation =
    botsQuery.data === null
      ? null
      : botConversationForThread(botsQuery.data.bots, threadId, thread);
  const tasksQuery = useEnvironmentQuery(
    tasks && conversation !== null
      ? serverEnvironment.botTasksLive({ environmentId, input: botHomeTaskListInput(conversation) })
      : null,
  );
  const scope =
    conversation === null
      ? null
      : { environmentId, botId: conversation.bot.id, projectId: conversation.context.projectId };
  const noticesQuery = useEnvironmentQuery(
    learningNotices && scope !== null
      ? serverEnvironment.botLearningNoticesLive({
          environmentId,
          input: { botId: scope.botId, projectId: scope.projectId },
        })
      : null,
  );
  const [hidden] = useLocalStorage(HIDDEN_BOT_TASK_CARDS_STORAGE_KEY, [], HiddenBotTaskCards);
  if (scope === null) return null;
  const taskStack = tasks ? (
    <BotTaskCards key="tasks" environmentId={environmentId} threadId={threadId} thread={thread} />
  ) : null;
  const noticeStack = learningNotices ? (
    <BotLearningNotices
      key="notices"
      environmentId={environmentId}
      threadId={threadId}
      thread={thread}
    />
  ) : null;
  const tasksFirst = botHomeTaskCardsFirst(
    homeBotTaskCards(environmentId, tasksQuery.data?.tasks ?? [], threadId, hidden).visible,
    homeBotLearningNoticeGroups(scope, noticesQuery.data?.notices ?? [], hidden).visible,
  );
  return tasksFirst ? [taskStack, noticeStack] : [noticeStack, taskStack];
}
