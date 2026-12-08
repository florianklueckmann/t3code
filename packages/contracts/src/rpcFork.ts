import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  BotContinuationScope,
  BotContinuationReadInput,
  BotContinuationView,
  BotContinuationHistory,
  BotSaveContinuationInput,
  BotSaveContinuationResult,
} from "./botContinuation.ts";
import {
  BotConfigureMaintenanceInput,
  BotConfigureMaintenanceResult,
  BotMaintenanceRunResult,
  BotMaintenanceView,
} from "./botMaintenance.ts";
import {
  BotAttentionInput,
  BotAttentionView,
  BotConfigureAttentionInput,
  BotConfigureAttentionResult,
} from "./botAttention.ts";
import {
  BotConfigureHomeCheckInput,
  BotConfigureHomeCheckResult,
  BotHomeCheckView,
} from "./botHomeCheck.ts";
import {
  BotConfigureFailureDiagnosisInput,
  BotConfigureFailureDiagnosisResult,
  BotFailureDiagnosisView,
} from "./botFailureDiagnosis.ts";
import {
  BotAttachProjectInput,
  BotCreateInput,
  BotDecideLearningInput,
  BotDetachProjectInput,
  BotDetail,
  BotError,
  BotOpenHomeInput,
  BotRemoveHomeInput,
  BotDecideLearningSuggestionInput,
  BotGetInput,
  BotListInput,
  BotListResult,
  BotLearningNoticesInput,
  BotLearningNoticesResult,
  BotRecordLearningInput,
  BotRestoreLearningInput,
  BotRetireLearningInput,
  BotSetArchivedInput,
  BotSetMcpGrantsInput,
  BotUpdateInput,
  BotUpdateProjectContextInput,
  BotCancelTaskInput,
  BotStartTaskInput,
  BotTaskResultInput,
  BotTaskResult,
  BotTaskListInput,
  BotTaskListResult,
  BotTaskSummary,
  BotWorktreePool,
  BotWorktreePoolInput,
  BotClearWorktreePoolResult,
} from "./bot.ts";
import {
  McpConnectionCreateInput,
  McpConnectionError,
  McpConnectionListInput,
  McpConnectionListResult,
  McpConnectionOAuthCancelInput,
  McpConnectionOAuthCompleteInput,
  McpConnectionOAuthConnectionInput,
  McpConnectionOAuthError,
  McpConnectionOAuthStartInput,
  McpConnectionOAuthStartResult,
  McpConnectionOAuthState,
  McpConnectionRefreshInput,
  McpConnectionRemoveInput,
  McpConnectionRemoveResult,
  McpConnectionSummary,
  McpConnectionUpdateInput,
  MacCalendarError,
  MacCalendarInspectResult,
  MacCalendarSetupResult,
  MacCalendarSummary,
  MacCalendarUpdateInput,
} from "./mcpConnection.ts";

/** The fork's WebSocket methods, spread into `WS_METHODS`. */
export const FORK_WS_METHODS = {
  botsSubscribe: "bots.subscribe",
  botsGet: "bots.get",
  botsGetContinuation: "bots.getContinuation",
  botsListContinuationRevisions: "bots.listContinuationRevisions",
  botsSaveContinuation: "bots.saveContinuation",
  botsGetMaintenance: "bots.getMaintenance",
  botsConfigureMaintenance: "bots.configureMaintenance",
  botsRunMaintenance: "bots.runMaintenance",
  botsGetHomeCheck: "bots.getHomeCheck",
  botsConfigureHomeCheck: "bots.configureHomeCheck",
  botsGetAttention: "bots.getAttention",
  botsConfigureAttention: "bots.configureAttention",
  botsGetFailureDiagnosis: "bots.getFailureDiagnosis",
  botsConfigureFailureDiagnosis: "bots.configureFailureDiagnosis",
  botsCreate: "bots.create",
  botsUpdate: "bots.update",
  botsSetArchived: "bots.setArchived",
  botsSetMcpGrants: "bots.setMcpGrants",
  botsAttachProject: "bots.attachProject",
  botsUpdateProjectContext: "bots.updateProjectContext",
  botsDetachProject: "bots.detachProject",
  botsOpenHome: "bots.openHome",
  botsRemoveHome: "bots.removeHome",
  botsSubscribeTasks: "bots.subscribeTasks",
  botsGetTaskResult: "bots.getTaskResult",
  botsStartTask: "bots.startTask",
  botsCancelTask: "bots.cancelTask",
  botsGetWorktreePool: "bots.getWorktreePool",
  botsClearWorktreePool: "bots.clearWorktreePool",
  botsRecordLearning: "bots.recordLearning",
  botsDecideLearning: "bots.decideLearning",
  botsRetireLearning: "bots.retireLearning",
  botsRestoreLearning: "bots.restoreLearning",
  botsDecideLearningSuggestion: "bots.decideLearningSuggestion",
  botsSubscribeLearningNotices: "bots.subscribeLearningNotices",

  mcpConnectionsList: "mcpConnections.list",
  mcpConnectionsCreate: "mcpConnections.create",
  mcpConnectionsUpdate: "mcpConnections.update",
  mcpConnectionsRemove: "mcpConnections.remove",
  mcpConnectionsRefresh: "mcpConnections.refresh",
  mcpConnectionsOAuthStart: "mcpConnections.oauthStart",
  mcpConnectionsOAuthComplete: "mcpConnections.oauthComplete",
  mcpConnectionsOAuthCancel: "mcpConnections.oauthCancel",
  mcpConnectionsOAuthDisconnect: "mcpConnections.oauthDisconnect",
  mcpConnectionsOAuthSubscribe: "mcpConnections.oauthSubscribe",
  mcpConnectionsCalendarInspect: "mcpConnections.calendarInspect",
  mcpConnectionsCalendarSetup: "mcpConnections.calendarSetup",
  mcpConnectionsCalendarUpdate: "mcpConnections.calendarUpdate",
} as const;

const BotRpcError = Schema.Union([BotError, EnvironmentAuthorizationError]);

const WsBotsSubscribeRpc = Rpc.make(FORK_WS_METHODS.botsSubscribe, {
  payload: BotListInput,
  success: BotListResult,
  error: BotRpcError,
  stream: true,
});

const WsBotsGetRpc = Rpc.make(FORK_WS_METHODS.botsGet, {
  payload: BotGetInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsGetContinuationRpc = Rpc.make(FORK_WS_METHODS.botsGetContinuation, {
  payload: BotContinuationReadInput,
  success: BotContinuationView,
  error: BotRpcError,
});
const WsBotsListContinuationRevisionsRpc = Rpc.make(FORK_WS_METHODS.botsListContinuationRevisions, {
  payload: BotContinuationScope,
  success: BotContinuationHistory,
  error: BotRpcError,
});
const WsBotsSaveContinuationRpc = Rpc.make(FORK_WS_METHODS.botsSaveContinuation, {
  payload: BotSaveContinuationInput,
  success: BotSaveContinuationResult,
  error: BotRpcError,
});
const WsBotsGetMaintenanceRpc = Rpc.make(FORK_WS_METHODS.botsGetMaintenance, {
  payload: BotContinuationScope,
  success: BotMaintenanceView,
  error: BotRpcError,
});
const WsBotsConfigureMaintenanceRpc = Rpc.make(FORK_WS_METHODS.botsConfigureMaintenance, {
  payload: BotConfigureMaintenanceInput,
  success: BotConfigureMaintenanceResult,
  error: BotRpcError,
});
const WsBotsRunMaintenanceRpc = Rpc.make(FORK_WS_METHODS.botsRunMaintenance, {
  payload: BotContinuationScope,
  success: BotMaintenanceRunResult,
  error: BotRpcError,
});
const WsBotsGetHomeCheckRpc = Rpc.make(FORK_WS_METHODS.botsGetHomeCheck, {
  payload: BotContinuationScope,
  success: BotHomeCheckView,
  error: BotRpcError,
});
const WsBotsConfigureHomeCheckRpc = Rpc.make(FORK_WS_METHODS.botsConfigureHomeCheck, {
  payload: BotConfigureHomeCheckInput,
  success: BotConfigureHomeCheckResult,
  error: BotRpcError,
});
const WsBotsGetAttentionRpc = Rpc.make(FORK_WS_METHODS.botsGetAttention, {
  payload: BotAttentionInput,
  success: BotAttentionView,
  error: BotRpcError,
});
const WsBotsConfigureAttentionRpc = Rpc.make(FORK_WS_METHODS.botsConfigureAttention, {
  payload: BotConfigureAttentionInput,
  success: BotConfigureAttentionResult,
  error: BotRpcError,
});
const WsBotsGetFailureDiagnosisRpc = Rpc.make(FORK_WS_METHODS.botsGetFailureDiagnosis, {
  payload: BotContinuationScope,
  success: BotFailureDiagnosisView,
  error: BotRpcError,
});
const WsBotsConfigureFailureDiagnosisRpc = Rpc.make(FORK_WS_METHODS.botsConfigureFailureDiagnosis, {
  payload: BotConfigureFailureDiagnosisInput,
  success: BotConfigureFailureDiagnosisResult,
  error: BotRpcError,
});

const WsBotsCreateRpc = Rpc.make(FORK_WS_METHODS.botsCreate, {
  payload: BotCreateInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsUpdateRpc = Rpc.make(FORK_WS_METHODS.botsUpdate, {
  payload: BotUpdateInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsSetArchivedRpc = Rpc.make(FORK_WS_METHODS.botsSetArchived, {
  payload: BotSetArchivedInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsSetMcpGrantsRpc = Rpc.make(FORK_WS_METHODS.botsSetMcpGrants, {
  payload: BotSetMcpGrantsInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsAttachProjectRpc = Rpc.make(FORK_WS_METHODS.botsAttachProject, {
  payload: BotAttachProjectInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsUpdateProjectContextRpc = Rpc.make(FORK_WS_METHODS.botsUpdateProjectContext, {
  payload: BotUpdateProjectContextInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsDetachProjectRpc = Rpc.make(FORK_WS_METHODS.botsDetachProject, {
  payload: BotDetachProjectInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsOpenHomeRpc = Rpc.make(FORK_WS_METHODS.botsOpenHome, {
  payload: BotOpenHomeInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsRemoveHomeRpc = Rpc.make(FORK_WS_METHODS.botsRemoveHome, {
  payload: BotRemoveHomeInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsSubscribeTasksRpc = Rpc.make(FORK_WS_METHODS.botsSubscribeTasks, {
  payload: BotTaskListInput,
  success: BotTaskListResult,
  error: BotRpcError,
  stream: true,
});

const WsBotsGetTaskResultRpc = Rpc.make(FORK_WS_METHODS.botsGetTaskResult, {
  payload: BotTaskResultInput,
  success: BotTaskResult,
  error: BotRpcError,
});

const WsBotsStartTaskRpc = Rpc.make(FORK_WS_METHODS.botsStartTask, {
  payload: BotStartTaskInput,
  success: BotTaskSummary,
  error: BotRpcError,
});

const WsBotsCancelTaskRpc = Rpc.make(FORK_WS_METHODS.botsCancelTask, {
  payload: BotCancelTaskInput,
  success: BotTaskSummary,
  error: BotRpcError,
});

const WsBotsGetWorktreePoolRpc = Rpc.make(FORK_WS_METHODS.botsGetWorktreePool, {
  payload: BotWorktreePoolInput,
  success: BotWorktreePool,
  error: BotRpcError,
});

const WsBotsClearWorktreePoolRpc = Rpc.make(FORK_WS_METHODS.botsClearWorktreePool, {
  payload: BotWorktreePoolInput,
  success: BotClearWorktreePoolResult,
  error: BotRpcError,
});

const WsBotsRecordLearningRpc = Rpc.make(FORK_WS_METHODS.botsRecordLearning, {
  payload: BotRecordLearningInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsDecideLearningRpc = Rpc.make(FORK_WS_METHODS.botsDecideLearning, {
  payload: BotDecideLearningInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsRetireLearningRpc = Rpc.make(FORK_WS_METHODS.botsRetireLearning, {
  payload: BotRetireLearningInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsRestoreLearningRpc = Rpc.make(FORK_WS_METHODS.botsRestoreLearning, {
  payload: BotRestoreLearningInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsDecideLearningSuggestionRpc = Rpc.make(FORK_WS_METHODS.botsDecideLearningSuggestion, {
  payload: BotDecideLearningSuggestionInput,
  success: BotDetail,
  error: BotRpcError,
});

const WsBotsSubscribeLearningNoticesRpc = Rpc.make(FORK_WS_METHODS.botsSubscribeLearningNotices, {
  payload: BotLearningNoticesInput,
  success: BotLearningNoticesResult,
  error: BotRpcError,
  stream: true,
});

const McpConnectionRpcError = Schema.Union([McpConnectionError, EnvironmentAuthorizationError]);

const WsMcpConnectionsListRpc = Rpc.make(FORK_WS_METHODS.mcpConnectionsList, {
  payload: McpConnectionListInput,
  success: McpConnectionListResult,
  error: McpConnectionRpcError,
});
const WsMcpConnectionsCreateRpc = Rpc.make(FORK_WS_METHODS.mcpConnectionsCreate, {
  payload: McpConnectionCreateInput,
  success: McpConnectionSummary,
  error: McpConnectionRpcError,
});
const WsMcpConnectionsUpdateRpc = Rpc.make(FORK_WS_METHODS.mcpConnectionsUpdate, {
  payload: McpConnectionUpdateInput,
  success: McpConnectionSummary,
  error: McpConnectionRpcError,
});
const WsMcpConnectionsRemoveRpc = Rpc.make(FORK_WS_METHODS.mcpConnectionsRemove, {
  payload: McpConnectionRemoveInput,
  success: McpConnectionRemoveResult,
  error: McpConnectionRpcError,
});
const WsMcpConnectionsRefreshRpc = Rpc.make(FORK_WS_METHODS.mcpConnectionsRefresh, {
  payload: McpConnectionRefreshInput,
  success: McpConnectionListResult,
  error: McpConnectionRpcError,
});
const MacCalendarRpcError = Schema.Union([MacCalendarError, EnvironmentAuthorizationError]);
const WsMcpConnectionsCalendarInspectRpc = Rpc.make(FORK_WS_METHODS.mcpConnectionsCalendarInspect, {
  payload: Schema.Struct({}),
  success: MacCalendarInspectResult,
  error: MacCalendarRpcError,
});
/** Raises the macOS Calendar prompt on the host Mac when access was never decided. */
const WsMcpConnectionsCalendarSetupRpc = Rpc.make(FORK_WS_METHODS.mcpConnectionsCalendarSetup, {
  payload: Schema.Struct({}),
  success: MacCalendarSetupResult,
  error: MacCalendarRpcError,
});
const WsMcpConnectionsCalendarUpdateRpc = Rpc.make(FORK_WS_METHODS.mcpConnectionsCalendarUpdate, {
  payload: MacCalendarUpdateInput,
  success: MacCalendarSummary,
  error: MacCalendarRpcError,
});
const McpConnectionOAuthRpcError = Schema.Union([
  McpConnectionOAuthError,
  EnvironmentAuthorizationError,
]);
const WsMcpConnectionsOAuthStartRpc = Rpc.make(FORK_WS_METHODS.mcpConnectionsOAuthStart, {
  payload: McpConnectionOAuthStartInput,
  success: McpConnectionOAuthStartResult,
  error: McpConnectionOAuthRpcError,
});
const WsMcpConnectionsOAuthCompleteRpc = Rpc.make(FORK_WS_METHODS.mcpConnectionsOAuthComplete, {
  payload: McpConnectionOAuthCompleteInput,
  success: McpConnectionOAuthState,
  error: McpConnectionOAuthRpcError,
});
const WsMcpConnectionsOAuthCancelRpc = Rpc.make(FORK_WS_METHODS.mcpConnectionsOAuthCancel, {
  payload: McpConnectionOAuthCancelInput,
  success: McpConnectionOAuthState,
  error: McpConnectionOAuthRpcError,
});
const WsMcpConnectionsOAuthDisconnectRpc = Rpc.make(FORK_WS_METHODS.mcpConnectionsOAuthDisconnect, {
  payload: McpConnectionOAuthConnectionInput,
  success: McpConnectionOAuthState,
  error: McpConnectionOAuthRpcError,
});
const WsMcpConnectionsOAuthSubscribeRpc = Rpc.make(FORK_WS_METHODS.mcpConnectionsOAuthSubscribe, {
  payload: McpConnectionOAuthConnectionInput,
  success: McpConnectionOAuthState,
  error: McpConnectionOAuthRpcError,
  stream: true,
});

/** The fork's RPCs, spread into `WsRpcGroup`. */
export const FORK_WS_RPCS = [
  WsBotsSubscribeRpc,
  WsBotsGetRpc,
  WsBotsGetContinuationRpc,
  WsBotsListContinuationRevisionsRpc,
  WsBotsSaveContinuationRpc,
  WsBotsGetMaintenanceRpc,
  WsBotsConfigureMaintenanceRpc,
  WsBotsRunMaintenanceRpc,
  WsBotsGetHomeCheckRpc,
  WsBotsConfigureHomeCheckRpc,
  WsBotsGetAttentionRpc,
  WsBotsConfigureAttentionRpc,
  WsBotsGetFailureDiagnosisRpc,
  WsBotsConfigureFailureDiagnosisRpc,
  WsBotsCreateRpc,
  WsBotsUpdateRpc,
  WsBotsSetArchivedRpc,
  WsBotsSetMcpGrantsRpc,
  WsBotsAttachProjectRpc,
  WsBotsUpdateProjectContextRpc,
  WsBotsDetachProjectRpc,
  WsBotsOpenHomeRpc,
  WsBotsRemoveHomeRpc,
  WsBotsSubscribeTasksRpc,
  WsBotsGetTaskResultRpc,
  WsBotsStartTaskRpc,
  WsBotsCancelTaskRpc,
  WsBotsGetWorktreePoolRpc,
  WsBotsClearWorktreePoolRpc,
  WsBotsRecordLearningRpc,
  WsBotsDecideLearningRpc,
  WsBotsRetireLearningRpc,
  WsBotsRestoreLearningRpc,
  WsBotsDecideLearningSuggestionRpc,
  WsBotsSubscribeLearningNoticesRpc,
  WsMcpConnectionsListRpc,
  WsMcpConnectionsCreateRpc,
  WsMcpConnectionsUpdateRpc,
  WsMcpConnectionsRemoveRpc,
  WsMcpConnectionsRefreshRpc,
  WsMcpConnectionsOAuthStartRpc,
  WsMcpConnectionsOAuthCompleteRpc,
  WsMcpConnectionsOAuthCancelRpc,
  WsMcpConnectionsOAuthDisconnectRpc,
  WsMcpConnectionsOAuthSubscribeRpc,
  WsMcpConnectionsCalendarInspectRpc,
  WsMcpConnectionsCalendarSetupRpc,
  WsMcpConnectionsCalendarUpdateRpc,
] as const;
