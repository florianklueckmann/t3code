import type { MenuAction } from "@react-native-menu/menu";
import { useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import {
  resolveBotAppearance,
  resolveBotMood,
  type BotMood,
  type BotMotionLevel,
} from "@t3tools/client-runtime/bot-appearance";
import {
  BOT_OWN_HOME_LABEL,
  botRailConversations,
  isBotOwnHome,
} from "@t3tools/client-runtime/bots";
import { botRailKeys } from "@t3tools/client-runtime/state/project-areas";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { mayBeBotHomeThreadId, type BotSummary, type EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { Pressable, ScrollView, View } from "react-native";

import { useGT } from "gt-react-native";

import { BotAvatar } from "../../components/BotAvatar";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { useAppActive, useReduceMotionEnabled } from "../../lib/appState";
import { cn } from "../../lib/cn";
import { useServerConfigs } from "../../state/entities";
import { mobilePreferencesAtom } from "../../state/preferences";
import {
  createNewTaskDraft,
  updateComposerDraftSettings,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { startBotEditor } from "../settings/bot-editor";
import { openSettings } from "../settings/settings-navigation";
import {
  resolveThreadListV2Attention,
  threadListV2AttentionUrgency,
  type ThreadListV2Attention,
} from "../threads/threadListV2";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { botConversationDefaultProjectId } from "./bot-conversation";
import { useConnectedBots } from "./bots-across-environments";
import { useThreadListBotFocus } from "./useThreadListBotFocus";

// Same colors as the thread row's status labels.
export const ATTENTION_DOT_CLASS = {
  approval: "bg-warning-foreground",
  input: "bg-adaptive-indigo-600-300",
  request: "bg-adaptive-fuchsia-600-300",
  failed: "bg-danger-foreground",
  limited: "bg-warning-foreground",
  done: "bg-adaptive-emerald-700-300",
  working: "bg-adaptive-sky-600-400",
} as const satisfies Record<ThreadListV2Attention, string>;

const ATTENTION_LABEL = {
  approval: "Needs approval",
  input: "Needs input",
  request: "Has a request",
  failed: "Failed",
  limited: "Hit a usage limit",
  done: "Done",
  working: "Working",
} as const satisfies Record<ThreadListV2Attention, string>;

const threadUrgency = (thread: EnvironmentThreadShell) =>
  threadListV2AttentionUrgency(resolveThreadListV2Attention(thread));

/** A usage limit is not something the user answers, so the Bot keeps its idle face. */
const ATTENTION_MOOD = {
  approval: "attention",
  input: "attention",
  request: "attention",
  failed: "failed",
  limited: "idle",
  done: "done",
  working: "working",
} as const satisfies Record<ThreadListV2Attention, BotMood>;

/** Expressive loops only while the rail is on screen and the app in front. */
function useBotMotion(): BotMotionLevel {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const preference = AsyncResult.isSuccess(preferences)
    ? (preferences.value.botMotion ?? "subtle")
    : "subtle";
  const reduceMotion = useReduceMotionEnabled();
  const active = useAppActive();
  const focused = useIsFocused();
  const visible = active && focused;
  if (reduceMotion) return "off";
  return preference === "expressive" && !visible ? "subtle" : preference;
}

/** The Bots above the thread list; each opens its home conversation that needs the user most. */
export function BotRail(props: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly pane: "screen" | "sidebar";
  /** The thread list's area as `environmentId:projectId` keys; null shows every Bot. */
  readonly scopedProjectKeys: ReadonlySet<string> | null;
}) {
  const connectedBots = useConnectedBots();
  const railKeys = botRailKeys(connectedBots, props.scopedProjectKeys);
  const bots = connectedBots.filter(({ environmentId, bot }) =>
    railKeys.has(`${environmentId}:${bot.id}`),
  );
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const serverConfigs = useServerConfigs();
  const motion = useBotMotion();
  const { focus, setFocus } = useThreadListBotFocus();
  const focusedBot =
    focus === null
      ? null
      : (connectedBots.find(
          ({ environmentId, bot }) =>
            environmentId === focus.environmentId && bot.id === focus.botId,
        )?.bot ?? null);
  const focusChip =
    focus === null ? null : (
      <BotFocusChip
        name={focusedBot?.name ?? null}
        sidebar={props.pane === "sidebar"}
        onClear={() => setFocus(null)}
      />
    );
  if (bots.length === 0) return focusChip;

  const homeThreadByKey = new Map(
    props.threads.flatMap((thread) =>
      mayBeBotHomeThreadId(thread.id)
        ? [[scopedThreadKey(thread.environmentId, thread.id), thread] as const]
        : [],
    ),
  );
  const projectTitleByKey = new Map(
    props.projects.map((project) => [
      scopedProjectKey(project.environmentId, project.id),
      project.title,
    ]),
  );
  const showsEnvironment = new Set(bots.map(({ environmentId }) => environmentId)).size > 1;
  const sidebar = props.pane === "sidebar";

  const openBotSettings = (environmentId: EnvironmentId, bot: BotSummary) => {
    startBotEditor(environmentId, bot.id);
    openSettings(navigation, "SettingsBotEdit");
  };

  // Opens a new-task draft with the Bot fixed, on the Bot's model, in its default project.
  const startConversation = async (environmentId: EnvironmentId, bot: BotSummary) => {
    const projectId = botConversationDefaultProjectId(bot);
    if (projectId === null) return;
    try {
      await waitForComposerDraftsLoaded();
    } catch {
      Dialog.alert("Could not start a conversation", "Drafts could not be loaded.");
      return;
    }
    const draftId = createNewTaskDraft({ environmentId, projectId, botId: bot.id });
    updateComposerDraftSettings(draftId, { modelSelection: bot.modelSelection });
    selectDetail({
      name: "Thread",
      params: {
        draft: { environmentId: String(environmentId), projectId: String(projectId), draftId },
      },
    });
  };

  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerClassName={cn("gap-1 pb-2", sidebar ? "px-1" : "px-3")}
      >
        {bots.map(({ environmentId, bot }) => {
          const rail = botRailConversations(
            bot,
            (threadId) => homeThreadByKey.get(scopedThreadKey(environmentId, threadId)) ?? null,
            threadUrgency,
          );
          // The Bot's own Home leads the menu, above its project Homes.
          const conversations = [
            ...(rail.ownHome === null ? [] : [rail.ownHome]),
            ...rail.projects,
          ].map(({ context, thread }) => ({
            context,
            attention: thread === null ? null : resolveThreadListV2Attention(thread),
            title: isBotOwnHome(context)
              ? BOT_OWN_HOME_LABEL
              : (projectTitleByKey.get(scopedProjectKey(environmentId, context.projectId)) ??
                "Unknown project"),
          }));
          const attention =
            rail.mostUrgent === null ? null : resolveThreadListV2Attention(rail.mostUrgent);
          const mood = resolveBotMood(
            conversations.flatMap((conversation) =>
              conversation.attention === null ? [] : [ATTENTION_MOOD[conversation.attention]],
            ),
          );
          const environmentLabel = showsEnvironment
            ? (savedConnectionsById[environmentId]?.environmentLabel ?? null)
            : null;
          const open = () => {
            setFocus({ environmentId, botId: bot.id });
            if (rail.target === null) {
              openBotSettings(environmentId, bot);
              return;
            }
            selectDetail({
              name: "Thread",
              params: {
                environmentId: String(environmentId),
                threadId: String(rail.target.context.homeThreadId),
              },
            });
          };
          const canStartConversation =
            serverConfigs.get(environmentId)?.environment.capabilities.botConversations === true &&
            botConversationDefaultProjectId(bot) !== null;
          const actions: MenuAction[] = [
            ...conversations.map(({ context, attention: projectAttention, title }) => ({
              id: `project:${context.projectId}`,
              title,
              ...(projectAttention === null ? {} : { subtitle: ATTENTION_LABEL[projectAttention] }),
            })),
            ...(canStartConversation
              ? [{ id: "new-conversation", title: "New conversation", image: "plus.bubble" }]
              : []),
            { id: "settings", title: "Bot settings", image: "gearshape" },
          ];
          const handleMenuAction = ({ nativeEvent }: { nativeEvent: { event: string } }) => {
            if (nativeEvent.event === "settings") {
              openBotSettings(environmentId, bot);
              return;
            }
            if (nativeEvent.event === "new-conversation") {
              void startConversation(environmentId, bot);
              return;
            }
            const conversation = conversations.find(
              ({ context }) => `project:${context.projectId}` === nativeEvent.event,
            );
            if (conversation === undefined) return;
            selectDetail({
              name: "Thread",
              params: {
                environmentId: String(environmentId),
                threadId: String(conversation.context.homeThreadId),
              },
            });
          };
          return (
            <Menu
              key={`${environmentId}:${bot.id}`}
              shouldOpenOnLongPress
              title={environmentLabel === null ? bot.name : `${bot.name} · ${environmentLabel}`}
              actions={actions}
              onPressAction={handleMenuAction}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={[
                  bot.name,
                  environmentLabel,
                  attention === null ? null : ATTENTION_LABEL[attention],
                ]
                  .filter(Boolean)
                  .join(", ")}
                accessibilityHint="Opens the Bot's conversation. Long press to pick a project."
                onPress={open}
                className="w-16 items-center active:opacity-70"
              >
                <View className="h-12 w-12 items-center justify-center">
                  <BotAvatar
                    appearance={resolveBotAppearance(bot)}
                    size={32}
                    mood={mood}
                    motion={motion}
                  />
                  {attention === null ? null : (
                    <View
                      className={cn(
                        "absolute top-1.5 right-1.5 h-3 w-3 rounded-full border-2",
                        sidebar ? "border-drawer" : "border-screen",
                        ATTENTION_DOT_CLASS[attention],
                      )}
                    />
                  )}
                </View>
                <Text
                  className={cn(
                    "w-full text-center text-xs",
                    sidebar ? "text-drawer-foreground-muted" : "text-foreground-muted",
                  )}
                  numberOfLines={1}
                >
                  {bot.name}
                </Text>
              </Pressable>
            </Menu>
          );
        })}
      </ScrollView>
      {focusChip}
    </>
  );
}

/** Shows which Bot's open threads lead the list; tapping it clears that focus. */
function BotFocusChip(props: {
  readonly name: string | null;
  readonly sidebar: boolean;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  const name = props.name ?? gt`Bot`;
  return (
    <View className={cn("flex-row pb-2", props.sidebar ? "px-1" : "px-3")}>
      <Chip
        label={gt`Focus: ${{ bot: name }}`}
        trailingIcon="xmark"
        size="small"
        accessibilityLabel={gt`Stop focusing on ${{ bot: name }}`}
        onPress={props.onClear}
      />
    </View>
  );
}
