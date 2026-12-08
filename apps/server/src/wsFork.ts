import {
  OrchestrationV2ThreadLaunchError,
  type OrchestrationV2ThreadLaunchInput,
  WS_METHODS,
  type WsRpcGroup,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as RpcGroup from "effect/rpc/RpcGroup";

import * as BotAttention from "./bots/BotAttention.ts";
import * as BotContinuation from "./bots/BotContinuation.ts";
import * as BotFailureDiagnosis from "./bots/BotFailureDiagnosis.ts";
import * as BotHomeCheck from "./bots/BotHomeCheck.ts";
import * as BotHomeFolders from "./bots/BotHomeFolders.ts";
import * as BotMaintenance from "./bots/BotMaintenance.ts";
import * as BotService from "./bots/BotService.ts";
import * as BotTaskService from "./bots/BotTaskService.ts";
import * as MacCalendar from "./calendar/MacCalendar.ts";
import * as McpConnectionOAuth from "./mcpConnections/McpConnectionOAuth.ts";
import * as McpConnections from "./mcpConnections/McpConnections.ts";

type ForkWsRpc = Extract<
  RpcGroup.Rpcs<typeof WsRpcGroup>,
  { readonly _tag: `bots.${string}` | `mcpConnections.${string}` }
>;

/** The fork's WebSocket RPC handlers and launch step, built inside `ws.ts`'s handler layer. */
export const make = Effect.gen(function* () {
  const bots = yield* BotService.BotService;
  const botHomeFolders = yield* BotHomeFolders.BotHomeFolders;
  const botTasks = yield* BotTaskService.BotTaskService;
  const botContinuation = yield* BotContinuation.BotContinuation;
  const mcpConnections = yield* McpConnections.McpConnections;
  const macCalendar = yield* MacCalendar.MacCalendar;
  const mcpConnectionOAuth = yield* McpConnectionOAuth.McpConnectionOAuth;
  const botMaintenance = yield* BotMaintenance.BotMaintenance;
  const botHomeCheck = yield* BotHomeCheck.BotHomeCheck;
  const botAttention = yield* BotAttention.BotAttention;
  const botFailureDiagnosis = yield* BotFailureDiagnosis.BotFailureDiagnosis;

  /**
   * Links a new conversation before launch, so its first turn already runs with its Bot.
   * Succeeds with whether the launch is a Bot's thread, which works in the project root.
   */
  const prepareBotConversation = (input: OrchestrationV2ThreadLaunchInput) => {
    const { botId, threadId } = input;
    const refused = (message: string, cause?: unknown) =>
      new OrchestrationV2ThreadLaunchError({
        commandId: input.commandId,
        projectId: input.projectId,
        message,
        cause,
      });
    if (botId === undefined)
      // An agent may have started the conversation empty; the user's first message lands here.
      return threadId === undefined || input.reuseExistingThread !== true
        ? Effect.succeed(false)
        : bots.scopeOfThread(threadId).pipe(
            Effect.map((scope) => scope !== undefined),
            Effect.mapError((cause) => refused(cause.message, cause)),
          );
    if (threadId === undefined)
      return Effect.fail(refused("A Bot conversation needs a thread id at launch."));
    return bots.prepareConversation({ botId, projectId: input.projectId, threadId }).pipe(
      Effect.as(true),
      Effect.mapError((cause) => refused(cause.message, cause)),
    );
  };

  // Like its Home, a Bot conversation works in the project root; tasks get worktrees.
  const prepareLaunch = (input: OrchestrationV2ThreadLaunchInput) =>
    prepareBotConversation(input).pipe(
      Effect.map((botThread) =>
        botThread
          ? { projectId: input.projectId, workspaceStrategy: { type: "root" as const } }
          : input,
      ),
    );

  const handlers = {
    [WS_METHODS.botsSubscribe]: (_input) => bots.subscribeList(),
    [WS_METHODS.botsGet]: (input) => bots.get(input),
    [WS_METHODS.botsGetContinuation]: (input) => botContinuation.get(input),
    [WS_METHODS.botsListContinuationRevisions]: (input) => botContinuation.history(input),
    [WS_METHODS.botsSaveContinuation]: (input) => botContinuation.save(input, { kind: "user" }),
    [WS_METHODS.botsGetMaintenance]: (input) => botMaintenance.get(input),
    [WS_METHODS.botsConfigureMaintenance]: (input) => botMaintenance.configure(input),
    [WS_METHODS.botsRunMaintenance]: (input) => botMaintenance.run(input),
    [WS_METHODS.botsGetHomeCheck]: (input) => botHomeCheck.get(input),
    [WS_METHODS.botsConfigureHomeCheck]: (input) => botHomeCheck.configure(input),
    [WS_METHODS.botsGetAttention]: (input) => botAttention.get(input.botId),
    [WS_METHODS.botsConfigureAttention]: (input) => botAttention.configure(input),
    [WS_METHODS.botsGetFailureDiagnosis]: (input) => botFailureDiagnosis.get(input),
    [WS_METHODS.botsConfigureFailureDiagnosis]: (input) => botFailureDiagnosis.configure(input),
    [WS_METHODS.botsCreate]: (input) => bots.create(input),
    [WS_METHODS.botsUpdate]: (input) => bots.update(input),
    [WS_METHODS.botsSetArchived]: (input) => bots.setArchived(input),
    [WS_METHODS.botsSetMcpGrants]: (input) => bots.setMcpGrants(input),
    [WS_METHODS.botsAttachProject]: (input) => bots.attachProject(input),
    [WS_METHODS.botsUpdateProjectContext]: (input) => bots.updateProjectContext(input),
    [WS_METHODS.botsDetachProject]: (input) => bots.detachProject(input),
    [WS_METHODS.botsOpenHome]: (input) => bots.openHome(input),
    [WS_METHODS.botsRemoveHome]: (input) => bots.removeHome(input),
    [WS_METHODS.botsSubscribeTasks]: (input) => botTasks.subscribeList(input),
    [WS_METHODS.botsGetTaskResult]: (input) => botTasks.getResult(input),
    [WS_METHODS.botsStartTask]: (input) => botTasks.start(input),
    [WS_METHODS.botsCancelTask]: (input) => botTasks.cancel(input),
    [WS_METHODS.botsGetWorktreePool]: (input) => botTasks.worktreePool(input.projectId),
    [WS_METHODS.botsClearWorktreePool]: (input) => botTasks.clearWorktreePool(input.projectId),
    // The app's user records directly, so it is a standing instruction.
    [WS_METHODS.botsRecordLearning]: (input) =>
      bots
        .recordLearning({ ...input, origin: "instruction", source: { kind: "user" } })
        .pipe(Effect.map((recorded) => recorded.bot)),
    [WS_METHODS.botsDecideLearning]: (input) => bots.decideLearning(input),
    [WS_METHODS.botsRetireLearning]: (input) => bots.retireLearning(input),
    [WS_METHODS.botsRestoreLearning]: (input) =>
      bots.restoreLearning({ ...input, source: { kind: "user" } }),
    [WS_METHODS.botsDecideLearningSuggestion]: (input) => bots.decideLearningSuggestion(input),
    [WS_METHODS.botsSubscribeLearningNotices]: (input) => bots.subscribeLearningNotices(input),
    [WS_METHODS.mcpConnectionsList]: (_input) => mcpConnections.list,
    [WS_METHODS.mcpConnectionsCreate]: (input) => mcpConnections.create(input),
    [WS_METHODS.mcpConnectionsUpdate]: (input) => mcpConnections.update(input),
    [WS_METHODS.mcpConnectionsRemove]: (input) => mcpConnections.remove(input),
    [WS_METHODS.mcpConnectionsRefresh]: (input) => mcpConnections.refresh(input),
    [WS_METHODS.mcpConnectionsOAuthStart]: (input) => mcpConnectionOAuth.start(input),
    [WS_METHODS.mcpConnectionsOAuthComplete]: (input) => mcpConnectionOAuth.complete(input),
    [WS_METHODS.mcpConnectionsOAuthCancel]: (input) => mcpConnectionOAuth.cancel(input),
    [WS_METHODS.mcpConnectionsOAuthDisconnect]: (input) =>
      mcpConnectionOAuth.disconnect(input.connectionId),
    [WS_METHODS.mcpConnectionsOAuthSubscribe]: (input) =>
      mcpConnectionOAuth.subscribe(input.connectionId),
    [WS_METHODS.mcpConnectionsCalendarInspect]: (_input) => macCalendar.inspect,
    [WS_METHODS.mcpConnectionsCalendarSetup]: (_input) => macCalendar.setup,
    [WS_METHODS.mcpConnectionsCalendarUpdate]: (input) => mcpConnections.updateCalendar(input),
  } satisfies RpcGroup.HandlersFrom<ForkWsRpc>;

  return { handlers, prepareLaunch, botHomesRoot: botHomeFolders.root };
});
