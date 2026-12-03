import { botOfHomeThread } from "@t3tools/client-runtime/bots";
import {
  type BotId,
  type EnvironmentId,
  mayBeBotHomeThreadId,
  mayBeBotWorkThreadId,
} from "@t3tools/contracts";

import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

/**
 * The current Bot of a home conversation, or of another conversation with a Bot; ordinary
 * threads and task work threads never load Bot data.
 */
export function useHomeThreadBot(
  thread: {
    readonly environmentId: EnvironmentId;
    readonly id: string;
    readonly projectId: string;
    readonly botId?: BotId;
  } | null,
) {
  const isHome = thread !== null && mayBeBotHomeThreadId(thread.id);
  const conversationBotId =
    thread === null || isHome || mayBeBotWorkThreadId(thread.id) ? undefined : thread.botId;
  const candidate = isHome || conversationBotId !== undefined ? thread : null;
  const serverConfig = useEnvironmentServerConfig(candidate?.environmentId ?? null);
  const botsQuery = useEnvironmentQuery(
    candidate !== null && serverConfig?.environment.capabilities.bots === true
      ? serverEnvironment.botsLive({ environmentId: candidate.environmentId, input: {} })
      : null,
  );
  if (candidate === null || botsQuery.data === null) return null;
  return conversationBotId === undefined
    ? botOfHomeThread(botsQuery.data.bots, candidate)
    : (botsQuery.data.bots.find((bot) => bot.id === conversationBotId) ?? null);
}
