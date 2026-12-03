import { resolveBotAppearance } from "@t3tools/client-runtime/bot-appearance";
import { botOfHomeThread } from "@t3tools/client-runtime/bots";
import {
  type BotId,
  type EnvironmentId,
  isBotHomeProjectId,
  mayBeBotHomeThreadId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { SquarePenIcon } from "lucide-react";

import {
  useBotConversationsSupported,
  useStartBotConversation,
} from "../../hooks/useBotConversations";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { BotAvatar } from "../BotAvatar";
import { isBotConversationThread } from "../BotConversation.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/**
 * The current name of the Bot whose home conversation or conversation this is. Mount it only
 * for threads that may be one, so ordinary threads never load Bot data. A Home also offers to
 * start another conversation with its Bot in the same project.
 */
export function BotIdentityBadge(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  /** The Bot the server linked the thread to, which names a conversation's Bot. */
  readonly botId?: BotId | undefined;
}) {
  const environment = useEnvironment(props.environmentId);
  const conversationsSupported = useBotConversationsSupported(props.environmentId);
  const startConversation = useStartBotConversation();
  const supportsBots =
    environment?.connection.phase === "connected" &&
    environment.serverConfig?.environment.capabilities.bots === true;
  const botsQuery = useEnvironmentQuery(
    supportsBots
      ? serverEnvironment.botsLive({ environmentId: props.environmentId, input: {} })
      : null,
  );
  const isHome = mayBeBotHomeThreadId(props.threadId);
  const bots = botsQuery.data?.bots ?? null;
  const bot =
    bots === null
      ? null
      : isHome
        ? botOfHomeThread(bots, { id: props.threadId, projectId: props.projectId })
        : isBotConversationThread({ id: props.threadId, botId: props.botId })
          ? (bots.find((candidate) => candidate.id === props.botId) ?? null)
          : null;
  if (bot === null) return null;
  return (
    <>
      <Tooltip>
        <TooltipTrigger render={<Badge variant="info" size="sm" />}>
          <BotAvatar
            appearance={resolveBotAppearance(bot)}
            size={14}
            className="size-3.5 opacity-100"
          />
          <span className="sr-only">Bot {bot.name}</span>
          <span aria-hidden className="hidden max-w-32 truncate @min-[16rem]/thread-title:block">
            {bot.name}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="top">
          {!isHome
            ? `Conversation with the Bot ${bot.name}`
            : isBotHomeProjectId(props.projectId)
              ? `Own Home of the Bot ${bot.name}, above its projects`
              : `Home conversation of the Bot ${bot.name}`}
        </TooltipPopup>
      </Tooltip>
      {isHome && conversationsSupported ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={`New conversation with ${bot.name}`}
                onClick={() => startConversation(props.environmentId, bot, props.projectId)}
              />
            }
          >
            <SquarePenIcon aria-hidden />
          </TooltipTrigger>
          <TooltipPopup side="top">New conversation with {bot.name}</TooltipPopup>
        </Tooltip>
      ) : null}
    </>
  );
}
