// The fork's additions to Sidebar.tsx live here, so that file keeps only small call sites and
// upstream syncs conflict less.
import { useAtomValue } from "@effect/atom-react";
import {
  type BotFocus,
  botConversationForThread,
  botFocusBlocksFirst,
  botFocusThreadsFirst,
  focusedFirst,
  isBotFocusHomeProject,
} from "@t3tools/client-runtime/bots";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  botProjectKeys,
  botRailKeys,
  isBotInProjectScope,
  isProjectGroupInArea,
  listProjectAreas,
  projectGroupAreas,
} from "@t3tools/client-runtime/state/project-areas";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { adjacentGroupMembers } from "@t3tools/client-runtime/state/thread-groups";
import { sortInboxThreadsByReturn } from "@t3tools/client-runtime/state/thread-inbox";
import { sortActiveThreadsByOrderKey } from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  type ContextMenuSource,
  type EnvironmentId,
  type LocalApi,
  mayBeBotHomeThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { TagIcon } from "lucide-react";
import { useEffect } from "react";

import type { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useProjectArea } from "../../hooks/useProjectGroupUpdate";
import type { useThreadActions } from "../../hooks/useThreadActions";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { buildProjectAreaMenu } from "../../projectAreas";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { readEnvironmentThreadGroupsEnabled, useServerConfigs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { type SidebarAreaScope, useUiStateStore } from "../../uiStateStore";
import { applySidebarThreadDrop, resolveOutOfScopeDot } from "../Sidebar.logic";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useBotOwnHomeFolderGroups } from "./BotOwnHomeFolders";
import { completeSidebarRouteReveal, type SidebarRouteReveal } from "./routeReveal";

export type { BotFocus };
export { TagIcon as AreaScopeIcon } from "lucide-react";
export { SidebarBotBar } from "../BotRail";
export { SidebarBotFocusChip } from "./SidebarBotFocusChip";

const NO_FOLDER_GROUPS: readonly SidebarProjectSnapshot[] = [];
const NO_THREADS: readonly EnvironmentThreadShell[] = [];

/**
 * Boring mode's folders plus a folder for each Bot's own Home that holds an active conversation,
 * the focused Bot's Home first. Empty outside boring mode.
 */
export function useBotFolderGroups(
  folderGroups: readonly SidebarProjectSnapshot[] | null,
  activeThreads: readonly EnvironmentThreadShell[],
  botFocus: BotFocus | null,
): readonly SidebarProjectSnapshot[] {
  const botFolderGroups = useBotOwnHomeFolderGroups(
    folderGroups === null ? NO_THREADS : activeThreads,
  );
  if (folderGroups === null) return NO_FOLDER_GROUPS;
  return focusedFirst(
    [...folderGroups, ...botFolderGroups],
    (group) =>
      botFocus !== null &&
      isBotFocusHomeProject(botFocus, { environmentId: group.environmentId, projectId: group.id }),
  );
}

/** Bot Home conversations live in the Bot rail instead of the thread list. */
export const withoutBotHomeThreads = (threads: readonly EnvironmentThreadShell[]) =>
  threads.filter((thread) => !mayBeBotHomeThreadId(thread.id));

/**
 * The Active order a drag previews while a Bot is focused: the focus decides that order, so the
 * dropped thread sorts back in by time, or into the block of the group it joins. Undefined without
 * a focus, where upstream's order holds.
 */
export function resolveDraggedActiveOrder(input: {
  readonly drag: {
    readonly activeKey: string;
    readonly occurredAt: string;
    readonly targetGroup: string | null;
  };
  readonly threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly workingShelfEnabled: boolean;
  readonly botFocus: BotFocus | null;
  readonly observedReturnAt: (thread: EnvironmentThreadShell) => number | undefined;
  readonly threadKey: (thread: EnvironmentThreadShell) => string;
}): readonly string[] | undefined {
  const { drag, botFocus, threadKey } = input;
  if (botFocus === null) return undefined;
  const thread = input.threadByKey.get(drag.activeKey);
  if (thread === undefined) return undefined;
  const others = input.activeThreads.filter((candidate) => threadKey(candidate) !== drag.activeKey);
  const dropped = applySidebarThreadDrop(thread, "active", drag.occurredAt);
  // A thread back from Snoozed or Settled keeps its group. One from Pinned takes the drop's group.
  const group =
    thread.pinnedAt == null || !readEnvironmentThreadGroupsEnabled(thread.environmentId)
      ? (dropped.group ?? null)
      : (others.find((candidate) => candidate.group?.id === drag.targetGroup)?.group ?? null);
  const droppedActive = [...others, { ...dropped, group }];
  // Grouped before the focus sort, as the list partition does.
  return botFocusBlocksFirst(
    adjacentGroupMembers(
      input.workingShelfEnabled
        ? sortInboxThreadsByReturn(droppedActive, input.observedReturnAt)
        : sortActiveThreadsByOrderKey(droppedActive),
    ),
    botFocus,
  ).map(threadKey);
}

/** Active with the focused Bot's threads first. Folders list no group headings, so no blocks. */
export function botFocusActiveThreads(
  threads: readonly EnvironmentThreadShell[],
  input: { readonly botFocus: BotFocus | null; readonly sortActiveBySend: boolean },
) {
  return input.sortActiveBySend
    ? botFocusThreadsFirst(threads, input.botFocus)
    : botFocusBlocksFirst(threads, input.botFocus);
}

/** A filter row: all projects, an area (`area` set, `null` for "No area"), or a project group. */
export interface SidebarScopeItem {
  readonly value: string;
  readonly label: string;
  readonly area?: string | null;
}

// The NUL prefix keeps area rows from colliding with project keys.
const areaScopeItemValue = (area: string | null) =>
  area === null ? "\u0000no-area" : `\u0000area:${area}`;

/** The areas of the pickable projects, and their rows in the project filter. */
export function useProjectAreaScopeItems(projectGroups: readonly SidebarProjectSnapshot[]): {
  readonly areas: readonly string[];
  readonly items: readonly SidebarScopeItem[];
} {
  const gt = useGT();
  const pickableGroups = pickableProjectGroups(projectGroups);
  const areas = listProjectAreas(pickableGroups);
  return {
    areas,
    items: [
      ...areas.map((area) => ({ value: areaScopeItemValue(area), label: area, area })),
      // Offered only when it narrows the list: some project has an area and some has none.
      ...(areas.length > 0 && pickableGroups.some((group) => projectGroupAreas(group).length === 0)
        ? [{ value: areaScopeItemValue(null), label: gt`No area`, area: null }]
        : []),
    ],
  };
}

/** The persisted area filter, and the projects it lists while an open project still carries it. */
export function useSidebarAreaScope(input: {
  readonly scopeGroups: readonly SidebarProjectSnapshot[];
  readonly projectAreas: readonly string[];
  readonly routeReveal: SidebarRouteReveal;
  readonly routeThreadRef: ScopedThreadRef | null;
  /** Scrolls the list to the top, as every scope change does. */
  readonly onChange: () => void;
}) {
  const { scopeGroups, projectAreas, routeReveal, routeThreadRef, onChange } = input;
  const persisted = useUiStateStore((store) => store.sidebarAreaScope);
  const setPersisted = useUiStateStore((store) => store.setSidebarAreaScope);
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  // Like a missing project, an area no open project carries any more reads as all projects.
  const groups =
    persisted === null
      ? []
      : scopeGroups.filter((project) => isProjectGroupInArea(project, persisted.area));
  // "No area" is offered only while an area exists.
  const chosen =
    groups.length > 0 && (persisted?.area != null || projectAreas.length > 0) ? persisted : null;
  return {
    persisted,
    chosen,
    chosenGroups: chosen === null ? null : groups,
    setAreaScope: (area: string | null) => {
      clearSelection();
      // A Home reveal still waiting on an offline machine must not undo this pick.
      if (
        routeThreadRef !== null &&
        mayBeBotHomeThreadId(routeThreadRef.threadId) &&
        routeReveal.pendingKey === scopedThreadKey(routeThreadRef)
      ) {
        completeSidebarRouteReveal(routeReveal);
      }
      setPersisted({ area });
      onChange();
    },
  };
}

/**
 * Widens the list reveal for a Bot Home the area hides. A Home has no row, so the list reveal
 * never widens for it or completes. Opening the Home of a Bot the area hides from the rail leaves
 * the area, judged by the rail's own rule once that environment's Bots have loaded.
 */
export function useSidebarAreaReveal(input: {
  readonly listReveal: { readonly pendingKey: string | null; readonly widensScope: boolean };
  readonly routeReveal: SidebarRouteReveal;
  readonly routeThreadRef: ScopedThreadRef | null;
  readonly area: ReturnType<typeof useSidebarAreaScope>;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly projectsReady: boolean;
}) {
  const { listReveal, routeReveal, routeThreadRef, area, scopedProjectKeys } = input;
  const homeRef =
    routeThreadRef !== null &&
    mayBeBotHomeThreadId(routeThreadRef.threadId) &&
    listReveal.pendingKey === scopedThreadKey(routeThreadRef)
      ? routeThreadRef
      : null;
  const homeBots =
    useEnvironmentQuery(
      homeRef === null
        ? null
        : serverEnvironment.botsLive({ environmentId: homeRef.environmentId, input: {} }),
    ).data?.bots ?? null;
  const homeBot =
    homeRef === null || homeBots === null
      ? undefined
      : (botConversationForThread(homeBots, homeRef.threadId)?.bot ?? undefined);
  const revealsHiddenBotHome =
    homeRef !== null &&
    homeBot !== undefined &&
    area.chosen !== null &&
    !isBotInProjectScope(botProjectKeys(homeBot, homeRef.environmentId), scopedProjectKeys);
  // An area saved before the projects load cannot judge the Home yet.
  const decidedHomeRevealKey =
    homeRef !== null && homeBots !== null && (area.persisted === null || input.projectsReady)
      ? scopedThreadKey(homeRef)
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- no row completes a Home's reveal, so this does once the Home is judged; an area picked later while it stays open then sticks
  useEffect(() => {
    if (decidedHomeRevealKey !== null && routeReveal.pendingKey === decidedHomeRevealKey) {
      completeSidebarRouteReveal(routeReveal);
    }
  }, [decidedHomeRevealKey, routeReveal]);
  const widensScope = listReveal.widensScope || revealsHiddenBotHome;
  const scope = widensScope ? null : area.chosen;
  return {
    widensScope,
    scope,
    scopeKey: scope === null ? null : areaScopeItemValue(scope.area),
  };
}

/** Whether a filter row is selected, given whether the project filter alone selects it. */
export function isScopeItemSelected(
  item: SidebarScopeItem,
  areaScope: SidebarAreaScope | null,
  selectedByProjects: boolean,
): boolean {
  return item.area !== undefined
    ? areaScope !== null && areaScope.area === item.area
    : selectedByProjects && areaScope === null;
}

const EMPTY_LAST_VISITED: Readonly<Record<string, string>> = {};

const OUT_OF_SCOPE_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
} as const;

const NO_AREA_BUTTON = { props: undefined, badge: null } as const;

/** The project filter button's look while an area is picked, with a dot when work outside it needs the user. */
export function useSidebarAreaScopeButton(input: {
  readonly scope: SidebarAreaScope | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly now: string;
}) {
  const { scope, scopedProjectKeys } = input;
  const gt = useGT();
  const localLastVisitedAtById = useUiStateStore((store) =>
    scope === null ? EMPTY_LAST_VISITED : store.threadLastVisitedAtById,
  );
  const serverConfigs = useServerConfigs();
  // Only an area needs the rail's Bots, so other sidebars subscribe to nothing more.
  const railBots = useAtomValue(
    serverEnvironment.botsAcrossEnvironments(
      scope === null
        ? []
        : [...serverConfigs].flatMap(([environmentId, config]) =>
            config.environment.capabilities.bots === true ? [environmentId] : [],
          ),
    ),
  );
  if (scope === null) return NO_AREA_BUTTON;
  const label = scope.area ?? gt`No area`;
  const dot =
    scopedProjectKeys === null
      ? null
      : resolveOutOfScopeDot({
          threads: input.threads,
          scopedProjectKeys,
          railBotKeys: botRailKeys(railBots, scopedProjectKeys),
          delegatedUnderParent: input.delegatedUnderParent,
          localLastVisitedAtById,
          now: input.now,
        });
  return {
    props: {
      label: dot
        ? gt`Area: ${{ area: label }}, something outside needs you`
        : gt`Area: ${{ area: label }}`,
      size: "sm" as const,
      className: "w-auto max-w-32",
    },
    badge: (
      <span className="flex min-w-0 items-center gap-1">
        <TagIcon className="size-3.5 shrink-0" />
        <span className="truncate text-xs">{label}</span>
        {dot ? (
          <span
            aria-hidden
            className={cn(
              "absolute top-0.5 right-0.5 size-1.5 rounded-full ring-2 ring-sidebar",
              OUT_OF_SCOPE_DOT_CLASS_NAME[dot],
            )}
          />
        ) : null}
      </span>
    ),
  };
}

type HandleNewThread = ReturnType<typeof useHandleNewThread>["handleNewThread"];

/** Starts a conversation in a Bot's hidden own Home; false for any other folder. */
export function startBotFolderThread(
  group: SidebarProjectSnapshot,
  handleNewThread: HandleNewThread,
): boolean {
  if (!group.bot) return false;
  void handleNewThread(scopeProjectRef(group.environmentId, group.id), {
    bot: group.bot,
    envMode: "local",
  });
  return true;
}

/** The fork's parts of a project folder's context menu: the Bot folder menu and the Area submenu. */
export function useProjectFolderMenu(projectAreas: readonly string[]) {
  const gt = useGT();
  const { canSetProjectGroupArea, chooseProjectGroupArea } = useProjectArea();
  return {
    /** A Bot's hidden project has no folder, settings or area of the user's to act on. */
    showBotMenu: (
      api: LocalApi,
      group: SidebarProjectSnapshot,
      position: { x: number; y: number },
      source: ContextMenuSource,
      startThread: (group: SidebarProjectSnapshot) => void,
    ): boolean => {
      if (!group.bot) return false;
      void settlePromise(() =>
        api.contextMenu.show([{ id: "new-thread", label: gt`New thread` }], position, source),
      ).then((clicked) => {
        if (clicked._tag === "Success" && clicked.value === "new-thread") startThread(group);
      });
      return true;
    },
    areaMenu: (group: SidebarProjectSnapshot) => {
      const menu = canSetProjectGroupArea(group)
        ? buildProjectAreaMenu({ areas: projectAreas, current: projectGroupAreas(group) })
        : null;
      return {
        items: menu ? [menu.item] : [],
        /** Applies an Area choice; false for any other item. */
        choose: (value: string | null): boolean => {
          const choice = value === null ? null : (menu?.choiceFor(value) ?? null);
          if (!choice) return false;
          void chooseProjectGroupArea(group, choice, projectAreas);
          return true;
        },
      };
    },
  };
}

/** Whether the thread menu offers a fresh conversation, read from the same config snapshot as the rest of the menu. */
export function recoverySupported(
  serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>,
  environmentId: EnvironmentId,
): boolean {
  return (
    serverConfigs.get(environmentId)?.environment.capabilities.threadConversationRecovery === true
  );
}

type StartFreshConversation = ReturnType<typeof useThreadActions>["startFreshConversation"];

/** Starts a fresh conversation in a thread and reports a failure in a toast. */
export function useFreshConversationAction(startFreshConversation: StartFreshConversation) {
  const gt = useGT();
  return async (threadRef: ScopedThreadRef) => {
    const result = await startFreshConversation(threadRef);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to start a fresh conversation`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    }
  };
}
