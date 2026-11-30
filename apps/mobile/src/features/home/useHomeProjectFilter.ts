import { isBotFocusHomeProject } from "@t3tools/client-runtime/bots";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useMemo, useRef } from "react";

import { useHomeAreaFilter } from "./use-new-project-area";
import { useConnectedBots } from "../bots/bots-across-environments";
import { useThreadListBotFocus } from "../bots/useThreadListBotFocus";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { botHomeFolders } from "./bot-home-folders";
import { opensOutsideHomeArea, resolveHomeAreaDot } from "./home-area-filter";
import type { HomeProjectFilterChoice, HomeProjectFilterMenu } from "./home-list-filter-menu";
import type { ResolvedHomeListOptions } from "./home-list-options";
import {
  buildHomeProjectScopes,
  homeAreaFilterOptions,
  resolveHomeAreaFilter,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
} from "./homeThreadList";

/**
 * The thread list's project filter: a single project, an area, or every project. Home, the
 * workspace sidebar and new tasks read it the same way.
 */
export function useHomeProjectFilter(input: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly options: ResolvedHomeListOptions;
  readonly setSelectedProjectKey: (key: string | null) => void;
  readonly setSelectedArea: (area: string | null) => void;
}) {
  const { projects, threads, options } = input;
  const messages = useMessages();
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects,
          environmentId: options.selectedEnvironmentId,
          projectGroupingMode: options.projectGroupingMode,
        },
        messages,
      ),
    [projects, options.selectedEnvironmentId, options.projectGroupingMode, messages],
  );
  const projectScope =
    options.selectedArea === null
      ? resolveHomeProjectFilterScope(projectScopes, projects, options)
      : null;
  const { selectedArea } = options;
  // Memoized: the list's derivation keys on the identity of the refs it shows.
  const areaFilter = useMemo(
    () => (selectedArea === null ? null : resolveHomeAreaFilter(projectScopes, selectedArea)),
    [projectScopes, selectedArea],
  );
  const bots = useConnectedBots();
  const { focus: botFocus } = useThreadListBotFocus();
  // A Bot's conversations without a project live in its hidden own-Home project, which the
  // filter lists after the projects, named after the Bot.
  const folders = botHomeFolders({
    threads,
    bots,
    environmentId: options.selectedEnvironmentId,
  });
  const folder =
    selectedArea === null && projectScope === null
      ? (folders.find((candidate) => candidate.key === options.selectedProjectKey) ?? null)
      : null;
  const folderEnvironmentId = folder?.environmentId ?? null;
  const folderProjectId = folder?.projectId ?? null;
  const folderProjectRefs =
    folderEnvironmentId === null || folderProjectId === null
      ? null
      : [{ environmentId: folderEnvironmentId, projectId: folderProjectId }];
  const { areas, noArea } = homeAreaFilterOptions(projectScopes);
  // The focused Bot's folder leads the projects, as it leads the web sidebar's folders.
  const focusedFolder =
    botFocus === null
      ? undefined
      : folders.find((candidate) => isBotFocusHomeProject(botFocus, candidate));
  const menu: HomeProjectFilterMenu = {
    areas,
    noArea,
    projects: [
      ...(focusedFolder === undefined
        ? []
        : [{ key: focusedFolder.key, label: focusedFolder.title }]),
      ...pickableProjectGroups(
        sortHomeProjectScopes({
          scopes: projectScopes,
          threads,
          pendingTasks: [],
          projectSortOrder: "updated_at",
        }),
      ).map((scope) => ({ key: scope.key, label: scope.title })),
      ...folders.flatMap((candidate) =>
        candidate === focusedFolder ? [] : [{ key: candidate.key, label: candidate.title }],
      ),
    ],
    selected:
      areaFilter !== null
        ? { kind: "area", area: areaFilter.scope.area }
        : projectScope !== null
          ? { kind: "project", key: projectScope.key }
          : folder !== null
            ? { kind: "project", key: folder.key }
            : { kind: "all" },
  };
  const now = useThreadListNow(threads);
  const dot =
    areaFilter === null
      ? null
      : resolveHomeAreaDot({
          threads,
          scopedProjectKeys: areaFilter.scopedProjectKeys,
          bots,
          environmentId: options.selectedEnvironmentId,
          now,
        });
  const choose = (choice: HomeProjectFilterChoice) => {
    if (choice.kind === "area") input.setSelectedArea(choice.area);
    else input.setSelectedProjectKey(choice.kind === "project" ? choice.key : null);
  };
  return {
    projectScopes,
    /** The single project the list shows, if one is picked. */
    projectScope,
    areaFilter,
    /** The projects the list shows; null shows every project. */
    projectRefs: projectScope?.projectRefs ?? folderProjectRefs ?? areaFilter?.projectRefs ?? null,
    label:
      projectScope?.title ??
      folder?.title ??
      (areaFilter ? (areaFilter.scope.area ?? messages(msg("No area"))) : null),
    menu,
    dot,
    choose,
  };
}

/**
 * Opening a thread the area hides, or the Home of a Bot the Bot row hides, shows all projects
 * again. Judged once per opened thread, so an area picked while it stays open sticks.
 */
export function useLeaveAreaForOpenThread(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId"> | null,
) {
  const bots = useConnectedBots();
  const { options, projects, areaFilter, setSelectedProjectKey } = useHomeAreaFilter();
  const judgedKey = useRef<string | null>(null);
  const threadKey = thread === null ? null : `${thread.environmentId}:${thread.id}`;
  // Null waits: for the thread, for an area saved before the projects loaded, or for a Home's Bot.
  const leaves =
    thread === null
      ? null
      : options.selectedArea === null
        ? false
        : projects.length === 0
          ? null
          : areaFilter === null
            ? false
            : opensOutsideHomeArea({
                thread,
                scopedProjectKeys: areaFilter.scopedProjectKeys,
                bots,
              });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes an opened thread's reveal to the saved thread list filter, which lives outside this screen
  useEffect(() => {
    if (threadKey === null || leaves === null || judgedKey.current === threadKey) return;
    judgedKey.current = threadKey;
    if (leaves) setSelectedProjectKey(null);
  }, [leaves, setSelectedProjectKey, threadKey]);
}
