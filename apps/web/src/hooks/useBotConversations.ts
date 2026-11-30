import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { BotSummary, EnvironmentId, ProjectId } from "@t3tools/contracts";

import { botConversationDefaultProjectId } from "../components/BotConversation.logic";
import { useServerConfigs } from "../state/entities";
import { useNewThreadHandler } from "./useHandleNewThread";

/** Whether the environment starts conversations with a Bot besides its Homes. */
export function useBotConversationsSupported(environmentId: EnvironmentId | null): boolean {
  const serverConfigs = useServerConfigs();
  return (
    environmentId !== null &&
    serverConfigs.get(environmentId)?.environment.capabilities.botConversations === true
  );
}

/**
 * Opens a new-thread draft with the Bot fixed, in `projectId` or else where the Bot starts
 * one by default. Does nothing for a Bot with nowhere to start one.
 */
export function useStartBotConversation() {
  const handleNewThread = useNewThreadHandler();
  return (environmentId: EnvironmentId, bot: BotSummary, projectId?: ProjectId) => {
    const target = projectId ?? botConversationDefaultProjectId(bot);
    if (target === null) return;
    // The server runs a Bot conversation in the project root, like its Home.
    void handleNewThread(scopeProjectRef(environmentId, target), { bot, envMode: "local" });
  };
}
