import { resolveBotAppearance } from "@t3tools/client-runtime/bot-appearance";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { BotId, EnvironmentId, ProjectId } from "@t3tools/contracts";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useProjects } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { BotAvatar } from "../BotAvatar";
import { botConversationProjectOptions } from "../BotConversation.logic";
import { InlineButton } from "../ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { DraftProjectName } from "./DraftProjectName";

/**
 * The draft hero of a new conversation with a Bot: the Bot is fixed, the project can move
 * between the places the Bot takes conversations, with its own Home shown as "No project".
 */
export function BotConversationDraftHeadline(props: {
  readonly draftId: DraftId;
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly projectId: ProjectId;
}) {
  const projects = useProjects();
  const botsQuery = useEnvironmentQuery(
    serverEnvironment.botsLive({ environmentId: props.environmentId, input: {} }),
  );
  const bot = botsQuery.data?.bots.find((candidate) => candidate.id === props.botId) ?? null;
  const options =
    bot === null
      ? []
      : botConversationProjectOptions(
          bot,
          (projectId) =>
            projects.find(
              (project) =>
                project.environmentId === props.environmentId && project.id === projectId,
            )?.title ?? null,
        );
  const selected = options.find((option) => option.projectId === props.projectId) ?? null;
  const moveToProject = (projectId: ProjectId) => {
    const store = useComposerDraftStore.getState();
    const session = store.getDraftSession(props.draftId);
    if (session === null || session.promotedTo != null) return;
    store.setLogicalProjectDraftThreadId(
      session.logicalProjectKey,
      scopeProjectRef(props.environmentId, projectId),
      props.draftId,
    );
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col items-center gap-2">
      <h1 className="flex max-w-full items-center justify-center gap-3 text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl">
        {bot === null ? null : (
          <BotAvatar appearance={resolveBotAppearance(bot)} size={32} className="shrink-0" />
        )}
        <span className="min-w-0 truncate">
          {bot === null ? "New conversation" : `New conversation with ${bot.name}`}
        </span>
      </h1>
      {options.length > 1 ? (
        <p className="flex h-6 max-w-full items-center justify-center text-sm">
          <Menu>
            <MenuTrigger
              render={<InlineButton tone="picker" />}
              className="pointer-events-auto min-w-0 max-w-full"
            >
              <DraftProjectName value={selected?.label ?? "Choose a project"} singleLine />
            </MenuTrigger>
            <MenuPopup align="center">
              <MenuRadioGroup
                value={props.projectId}
                onValueChange={(value) => moveToProject(value as ProjectId)}
              >
                {options.map((option) => (
                  <MenuRadioItem key={option.projectId} value={option.projectId} closeOnClick>
                    <span className="min-w-0 truncate">{option.label}</span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuPopup>
          </Menu>
        </p>
      ) : selected !== null ? (
        <p className="flex h-6 items-center text-muted-foreground text-sm">{selected.label}</p>
      ) : null}
    </div>
  );
}
