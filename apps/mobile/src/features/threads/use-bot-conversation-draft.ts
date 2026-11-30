import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { BotId, BotSummary, EnvironmentId, ProjectId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { useEnvironmentServerConfig } from "../../state/entities";
import { environmentProjects } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { botConversationDraftProjectIds } from "../bots/bot-conversation";

const NO_PROJECTS_ATOM = Atom.make<ReadonlyArray<EnvironmentProject>>([]);

// Resolved one by one, as the Bot's own Home project is hidden from every project list.
const conversationProjectsAtom = Atom.family((key: string) => {
  const [environmentId, ...projectIds] = JSON.parse(key) as [EnvironmentId, ...ProjectId[]];
  return Atom.make((get): ReadonlyArray<EnvironmentProject> =>
    projectIds.flatMap((projectId) => {
      const project = get(environmentProjects.projectAtom({ environmentId, projectId }));
      return project === null || project.archivedAt != null ? [] : [project];
    }),
  ).pipe(Atom.withLabel("mobile:bot-conversation-projects"));
});

/**
 * The Bot a new-task draft starts a conversation with, and the projects it may pick from.
 * Null for an ordinary draft.
 */
export function useBotConversationDraft(
  stamp:
    | {
        readonly environmentId: EnvironmentId;
        readonly projectId: ProjectId;
        readonly botId?: BotId;
      }
    | undefined,
): {
  readonly botId: BotId;
  readonly bot: BotSummary | null;
  readonly projects: ReadonlyArray<EnvironmentProject>;
} | null {
  const conversation = stamp?.botId === undefined ? null : { ...stamp, botId: stamp.botId };
  const serverConfig = useEnvironmentServerConfig(conversation?.environmentId ?? null);
  const botsQuery = useEnvironmentQuery(
    conversation !== null && serverConfig?.environment.capabilities.bots === true
      ? serverEnvironment.botsLive({ environmentId: conversation.environmentId, input: {} })
      : null,
  );
  const bot =
    conversation === null
      ? null
      : (botsQuery.data?.bots.find((candidate) => candidate.id === conversation.botId) ?? null);
  const projects = useAtomValue(
    conversation === null
      ? NO_PROJECTS_ATOM
      : conversationProjectsAtom(
          JSON.stringify([
            conversation.environmentId,
            ...botConversationDraftProjectIds(bot, conversation.projectId),
          ]),
        ),
  );
  return conversation === null ? null : { botId: conversation.botId, bot, projects };
}
