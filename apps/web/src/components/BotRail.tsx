import {
  resolveBotAppearance,
  resolveBotMood,
  type BotMotionLevel,
} from "@t3tools/client-runtime/bot-appearance";
import {
  BOT_OWN_HOME_LABEL,
  botOwnHome,
  botRailConversations,
  isBotOwnHome,
} from "@t3tools/client-runtime/bots";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { BotSummary, EnvironmentId } from "@t3tools/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { Fragment, type MouseEvent, type WheelEvent } from "react";

import { isElectron } from "../env";
import {
  useBotConversationsSupported,
  useStartBotConversation,
} from "../hooks/useBotConversations";
import { botConversationDefaultProjectId } from "./BotConversation.logic";
import { useClientSettings } from "../hooks/useSettings";
import { useAreaScopedProjectKeys } from "../hooks/useAreaScopedProjectKeys";
import { useWindowActive } from "../hooks/useWindowActive";
import { botProjectKeys, isBotInProjectScope } from "@t3tools/client-runtime/state/project-areas";
import { cn } from "../lib/utils";
import { readLocalApi } from "../localApi";
import { useEnvironment } from "../state/environments";
import { useProjects, useQuietThreadShellsByRefs, useServerConfigs } from "../state/entities";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../threadRoutes";
import { useUiStateStore } from "../uiStateStore";
import { BotAvatar } from "./BotAvatar";
import {
  resolveBotThreadMood,
  resolveSidebarFolderDot,
  resolveThreadLastVisitedAt,
} from "./Sidebar.logic";
import { useSidebar } from "./ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

type BotDot = NonNullable<ReturnType<typeof resolveSidebarFolderDot>>;

const DOT_URGENCY: Readonly<Record<BotDot, number>> = {
  attention: 4,
  failed: 3,
  unread: 2,
  working: 1,
};

const DOT_CLASS_NAME: Readonly<Record<BotDot, string>> = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
};

const DOT_LABEL: Readonly<Record<BotDot, string>> = {
  attention: "needs you",
  failed: "failed",
  unread: "done",
  working: "working",
};

function threadDot(thread: Parameters<typeof resolveSidebarFolderDot>[0][number]): BotDot | null {
  return resolveSidebarFolderDot([thread]);
}

/** Expressive loops only while the user can see the window. */
function useBotMotion(): BotMotionLevel {
  const preference = useClientSettings((settings) => settings.botMotion);
  const active = useWindowActive();
  return preference === "expressive" && !active ? "subtle" : preference;
}

/** On phones the rail sits in the sidebar sheet, which should close once the user picks. */
function useCloseMobileSidebar() {
  const { isMobile, setOpenMobile } = useSidebar();
  return () => {
    if (isMobile) setOpenMobile(false);
  };
}

/** Environments that serve Bots, in the order the client lists them. */
export function useBotEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  const serverConfigs = useServerConfigs();
  return [...serverConfigs.entries()].flatMap(([environmentId, config]) =>
    config.environment.capabilities.bots === true ? [environmentId] : [],
  );
}

type TooltipSide = "top" | "bottom" | "right";

/** Where the user placed the Bots: inside the thread sidebar, or in a column left of it. */
export function useBotBarPosition() {
  return useClientSettings((settings) => settings.sidebarBotBarPosition);
}

/** The Bot capsule inside the thread sidebar, when the user placed it at this edge. */
export function SidebarBotBar({ position }: { readonly position: "top" | "bottom" }) {
  const environmentIds = useBotEnvironmentIds();
  if (useBotBarPosition() !== position || environmentIds.length === 0) return null;
  return (
    <BotBar
      environmentIds={environmentIds}
      orientation="horizontal"
      tooltipSide={position === "top" ? "bottom" : "top"}
      className={cn("mx-(--sidebar-content-inset)", position === "top" ? "mb-1" : "mt-1 mb-0.5")}
    />
  );
}

/**
 * The Bot capsule in a column left of the thread sidebar. The column takes the sidebar's
 * palette and surface while the sidebar is open and the canvas once it collapses, so the
 * window controls never straddle an edge. It stays opaque: the collapsed sidebar is parked
 * underneath it.
 */
export function BotRailColumn({
  environmentIds,
  className,
}: {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly className?: string;
}) {
  const { open, isMobile } = useSidebar();
  // On phones the column sits inside the sidebar sheet, whatever the desktop sidebar's state.
  const onSidebar = open || isMobile;
  return (
    <div
      data-app-sidebar={onSidebar ? "" : undefined}
      className={cn(
        "flex h-full w-13 shrink-0 flex-col items-center pb-2 text-sidebar-foreground",
        onSidebar ? "bg-sidebar surface-grain" : "bg-background",
        className,
      )}
    >
      <div
        aria-hidden
        className={cn("h-(--workspace-topbar-height) w-full shrink-0", isElectron && "drag-region")}
      />
      <BotBar environmentIds={environmentIds} orientation="vertical" tooltipSide="right" />
    </div>
  );
}

/** A plain mouse wheel only scrolls vertically; the Bot row scrolls sideways. */
function scrollRowWithWheel(event: WheelEvent<HTMLUListElement>) {
  if (event.deltaX === 0) event.currentTarget.scrollLeft += event.deltaY;
}

/**
 * The Bots in a capsule: one entry per Bot, opening the home conversation that needs the
 * user, or else the most recently active one.
 */
function BotBar({
  environmentIds,
  orientation,
  tooltipSide,
  className,
}: {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly orientation: "horizontal" | "vertical";
  readonly tooltipSide: TooltipSide;
  readonly className?: string;
}) {
  const navigate = useNavigate();
  const closeMobileSidebar = useCloseMobileSidebar();
  const scopedProjectKeys = useAreaScopedProjectKeys();
  const horizontal = orientation === "horizontal";
  return (
    <nav
      aria-label="Bots"
      className={cn(
        "flex min-h-0 gap-1 rounded-2xl border border-sidebar-border bg-sidebar-row-hover p-1",
        // The column shrinks to fit a short window, so its list scrolls instead of the "+" clipping.
        horizontal ? "shrink-0 items-center" : "flex-col items-center",
        className,
      )}
    >
      <ul
        className={cn(
          "flex min-h-0 min-w-0 gap-1 [scrollbar-width:none]",
          horizontal
            ? "flex-1 items-center overflow-x-auto [mask-image:linear-gradient(to_right,#000_calc(100%-1rem),transparent)]"
            : "flex-col items-center overflow-y-auto",
        )}
        onWheel={horizontal ? scrollRowWithWheel : undefined}
      >
        {environmentIds.map((environmentId, index) => (
          <Fragment key={environmentId}>
            {index > 0 ? (
              <li
                aria-hidden
                className={cn(
                  "shrink-0 bg-sidebar-border",
                  horizontal ? "mx-0.5 h-6 w-px" : "my-0.5 h-px w-6",
                )}
              />
            ) : null}
            <BotRailEnvironment
              environmentId={environmentId}
              showEnvironment={environmentIds.length > 1}
              scopedProjectKeys={scopedProjectKeys}
              tooltipSide={tooltipSide}
            />
          </Fragment>
        ))}
      </ul>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label="Manage Bots"
              className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-xl text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-active hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => {
                closeMobileSidebar();
                void navigate({ to: "/settings/bots" });
              }}
            />
          }
        >
          <PlusIcon className="size-4" aria-hidden />
        </TooltipTrigger>
        <TooltipPopup side={tooltipSide}>Manage Bots</TooltipPopup>
      </Tooltip>
    </nav>
  );
}

function BotRailEnvironment({
  environmentId,
  showEnvironment,
  scopedProjectKeys,
  tooltipSide,
}: {
  readonly environmentId: EnvironmentId;
  readonly showEnvironment: boolean;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly tooltipSide: TooltipSide;
}) {
  const botsQuery = useEnvironmentQuery(serverEnvironment.botsLive({ environmentId, input: {} }));
  const environmentLabel = useEnvironment(environmentId)?.label ?? null;
  const bots = (botsQuery.data?.bots ?? [])
    .filter(
      (bot) =>
        bot.archivedAt === null &&
        isBotInProjectScope(botProjectKeys(bot, environmentId), scopedProjectKeys),
    )
    .toSorted((left, right) => left.name.localeCompare(right.name));
  return bots.map((bot) => (
    <BotRailItem
      key={bot.id}
      environmentId={environmentId}
      environmentLabel={showEnvironment ? environmentLabel : null}
      bot={bot}
      tooltipSide={tooltipSide}
    />
  ));
}

function BotRailItem({
  environmentId,
  environmentLabel,
  bot,
  tooltipSide,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly bot: BotSummary;
  readonly tooltipSide: TooltipSide;
}) {
  const navigate = useNavigate();
  const closeMobileSidebar = useCloseMobileSidebar();
  const routeRef = resolveThreadRouteRef(useParams({ strict: false }));
  const projects = useProjects();
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const setBotFocus = useUiStateStore((state) => state.setSidebarBotFocus);
  const startConversation = useStartBotConversation();
  const conversationsSupported = useBotConversationsSupported(environmentId);
  const ownHome = botOwnHome(bot);
  const contexts = [
    ...bot.projects.filter((context) => context.detachedAt === null),
    ...(ownHome === null ? [] : [ownHome]),
  ];
  const shells = useQuietThreadShellsByRefs(
    contexts.map((context) => scopeThreadRef(environmentId, context.homeThreadId)),
  );
  const shellByThreadId = new Map(
    shells.flatMap((shell) => {
      if (shell === null) return [];
      const key = scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id));
      const lastVisitedAt = resolveThreadLastVisitedAt(
        shell.lastVisitedAt,
        localLastVisitedAtById[key],
      );
      return [[shell.id as string, { ...shell, lastVisitedAt }] as const];
    }),
  );
  const rail = botRailConversations(
    bot,
    (threadId) => shellByThreadId.get(threadId) ?? null,
    (thread) => {
      const dot = threadDot(thread);
      return dot === null ? 0 : DOT_URGENCY[dot];
    },
  );
  const conversations = rail.projects;
  const target = rail.target;
  const dot = rail.mostUrgent === null ? null : threadDot(rail.mostUrgent);
  const mood = resolveBotMood(
    [rail.ownHome, ...conversations].flatMap((entry) =>
      entry?.thread ? [resolveBotThreadMood(entry.thread)] : [],
    ),
  );
  const motion = useBotMotion();
  const selected =
    routeRef !== null &&
    routeRef.environmentId === environmentId &&
    contexts.some((context) => context.homeThreadId === routeRef.threadId);
  const projectTitle = (projectId: string) =>
    isBotOwnHome({ projectId })
      ? BOT_OWN_HOME_LABEL
      : (projects.find(
          (project) => project.environmentId === environmentId && project.id === projectId,
        )?.title ?? "Unknown project");
  const menuConversations =
    rail.ownHome === null ? conversations : [rail.ownHome, ...conversations];
  const canStartConversation =
    conversationsSupported && botConversationDefaultProjectId(bot) !== null;

  const openSettings = () => {
    closeMobileSidebar();
    void navigate({ to: "/settings/bots", search: { machine: environmentId, bot: bot.id } });
  };
  const openConversation = (homeThreadId: (typeof contexts)[number]["homeThreadId"]) => {
    closeMobileSidebar();
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, homeThreadId)),
    });
  };

  const handleContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const rect = event.currentTarget.getBoundingClientRect();
    // The keyboard context-menu key reports no pointer position.
    const position =
      event.clientX === 0 && event.clientY === 0
        ? { x: rect.right, y: rect.top }
        : { x: event.clientX, y: event.clientY };
    void (async () => {
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [
            ...menuConversations.map(({ context, thread }) => {
              const conversationDot = thread ? threadDot(thread) : null;
              return {
                id: `open:${context.homeThreadId}`,
                label:
                  projectTitle(context.projectId) +
                  (conversationDot ? ` · ${DOT_LABEL[conversationDot]}` : ""),
              };
            }),
            ...(canStartConversation
              ? [
                  {
                    id: "new-conversation",
                    label: "New conversation",
                    separatorBefore: menuConversations.length > 0,
                  },
                ]
              : []),
            {
              id: "settings",
              label: "Bot settings",
              icon: "settings",
              separatorBefore: menuConversations.length > 0 || canStartConversation,
            },
          ],
          position,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      if (clicked.value === "settings") {
        openSettings();
        return;
      }
      if (clicked.value === "new-conversation") {
        closeMobileSidebar();
        startConversation(environmentId, bot);
        return;
      }
      const conversation = menuConversations.find(
        ({ context }) => `open:${context.homeThreadId}` === clicked.value,
      );
      if (conversation) openConversation(conversation.context.homeThreadId);
    })();
  };

  const description =
    target === null
      ? "No project attached"
      : menuConversations.length > 1
        ? `${projectTitle(target.context.projectId)} and ${menuConversations.length - 1} more`
        : projectTitle(target.context.projectId);

  return (
    <li className="shrink-0">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-current={selected ? "page" : undefined}
              className={cn(
                "relative flex size-9 cursor-pointer items-center justify-center rounded-xl outline-none hover:bg-sidebar-row-active focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                selected && "bg-sidebar-row-selected ring-1 ring-sidebar-border ring-inset",
              )}
              onClick={() => {
                setBotFocus({ environmentId, botId: bot.id });
                if (target === null) openSettings();
                else openConversation(target.context.homeThreadId);
              }}
              onContextMenu={handleContextMenu}
            />
          }
        >
          <BotAvatar appearance={resolveBotAppearance(bot)} size={26} mood={mood} motion={motion} />
          <span className="sr-only">
            {bot.name}
            {dot ? `, ${DOT_LABEL[dot]}` : ""}
          </span>
          {dot ? (
            <span
              aria-hidden
              className={cn(
                "absolute top-0.5 right-0.5 size-2 rounded-full ring-2 ring-sidebar",
                DOT_CLASS_NAME[dot],
              )}
            />
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side={tooltipSide}>
          <span className="font-medium">{bot.name}</span>
          <span className="block text-muted-foreground">
            {description}
            {environmentLabel ? ` · ${environmentLabel}` : ""}
          </span>
        </TooltipPopup>
      </Tooltip>
    </li>
  );
}
