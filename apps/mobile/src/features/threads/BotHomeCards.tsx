import { useAtomValue } from "@effect/atom-react";
import {
  botConversationForThread,
  type BotConversationThread,
  botHomeTaskCardsFirst,
  botHomeTaskListInput,
  homeBotLearningNoticeGroups,
  homeBotTaskCards,
  isBotOwnHome,
} from "@t3tools/client-runtime/bots";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { mobilePreferencesAtom } from "../../state/preferences";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { HomeLearningNotices } from "./BotHomeLearningNotices";
import { HomeTaskCards } from "./BotHomeTaskCards";

/** A Bot Home's task and memory cards in time order; nothing for other threads. */
export function BotHomeCards(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly thread: BotConversationThread;
  readonly tasks: boolean;
  readonly learningNotices: boolean;
}) {
  const { environmentId, threadId } = props;
  const bots = useEnvironmentQuery(serverEnvironment.botsLive({ environmentId, input: {} }));
  const conversation = botConversationForThread(bots.data?.bots ?? [], threadId, props.thread);
  const scope =
    conversation === null
      ? null
      : { environmentId, botId: conversation.bot.id, projectId: conversation.context.projectId };
  const tasks = useEnvironmentQuery(
    props.tasks && conversation !== null
      ? serverEnvironment.botTasksLive({ environmentId, input: botHomeTaskListInput(conversation) })
      : null,
  );
  const notices = useEnvironmentQuery(
    props.learningNotices && scope !== null
      ? serverEnvironment.botLearningNoticesLive({
          environmentId,
          input: { botId: scope.botId, projectId: scope.projectId },
        })
      : null,
  );
  const preferences = useAtomValue(mobilePreferencesAtom);
  if (conversation === null || scope === null) return null;
  const taskStack = props.tasks ? (
    <HomeTaskCards
      key="tasks"
      environmentId={environmentId}
      threadId={threadId}
      input={botHomeTaskListInput(conversation)}
      ownHome={isBotOwnHome(conversation.context)}
    />
  ) : null;
  const noticeStack = props.learningNotices ? (
    <HomeLearningNotices key={`notices:${scope.botId}:${scope.projectId}`} {...scope} />
  ) : null;
  const hidden = AsyncResult.isSuccess(preferences)
    ? (preferences.value.hiddenBotTaskCards ?? [])
    : [];
  const tasksFirst = botHomeTaskCardsFirst(
    homeBotTaskCards(environmentId, tasks.data?.tasks ?? [], threadId, hidden).visible,
    homeBotLearningNoticeGroups(scope, notices.data?.notices ?? [], hidden).visible,
  );
  return tasksFirst ? [taskStack, noticeStack] : [noticeStack, taskStack];
}
