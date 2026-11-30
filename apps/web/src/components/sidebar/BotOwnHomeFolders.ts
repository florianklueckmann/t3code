import { useAtomValue } from "@effect/atom-react";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useMessages } from "gt-react";

import { useClientSettings } from "../../hooks/useSettings";
import {
  buildSidebarProjectSnapshots,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { useProjectsByRefs } from "../../state/entities";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { botOwnHomeConversationProjectRefs, nameBotOwnHomeFolders } from "../BotConversation.logic";

const NO_FOLDERS: ReadonlyArray<SidebarProjectSnapshot> = [];

/**
 * Folders for the Bots' hidden own-Home projects that hold a conversation among `threads`,
 * named after their Bot. Project lists leave those projects out, so only the sidebar adds them.
 */
export function useBotOwnHomeFolderGroups(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<SidebarProjectSnapshot> {
  const refs = botOwnHomeConversationProjectRefs(threads);
  const projects = useProjectsByRefs(refs);
  const bots = useAtomValue(
    serverEnvironment.botsAcrossEnvironments([...new Set(refs.map((ref) => ref.environmentId))]),
  );
  const settings = useClientSettings(selectProjectGroupingSettings);
  const environments = useEnvironmentIdentities();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolve = useMessages();
  if (refs.length === 0) return NO_FOLDERS;
  const labels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  // One folder per project: hidden projects share no repository to group by.
  const groups = projects.flatMap((project) =>
    project === null
      ? []
      : buildSidebarProjectSnapshots(
          {
            projects: [project],
            settings,
            primaryEnvironmentId,
            resolveEnvironmentLabel: (environmentId) => labels.get(environmentId) ?? null,
          },
          resolve,
        ),
  );
  return nameBotOwnHomeFolders(groups, bots);
}
