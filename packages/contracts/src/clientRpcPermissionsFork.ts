import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
} from "./auth.ts";
import { FORK_WS_METHODS } from "./rpcFork.ts";

/** The fork's guarded methods, spread into `CLIENT_GUARDED_RPC_SCOPES`. */
export const FORK_CLIENT_GUARDED_RPC_SCOPES = {
  // Bot instructions steer provider turns, so editing a Bot is operating it.
  [FORK_WS_METHODS.botsCreate]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsUpdate]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsSetArchived]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsAttachProject]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsUpdateProjectContext]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsDetachProject]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsOpenHome]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsRemoveHome]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsStartTask]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsCancelTask]: AuthOrchestrationOperateScope,
  // Clearing removes worktrees, as removing one by hand does.
  [FORK_WS_METHODS.botsClearWorktreePool]: AuthSourceControlWriteScope,
  [FORK_WS_METHODS.botsRecordLearning]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsDecideLearning]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsRetireLearning]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsRestoreLearning]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsDecideLearningSuggestion]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsSaveContinuation]: AuthOrchestrationOperateScope,
  // MCP connection definitions hold credential bindings, like other settings secrets.
  [FORK_WS_METHODS.mcpConnectionsCreate]: AuthSettingsWriteScope,
  [FORK_WS_METHODS.mcpConnectionsUpdate]: AuthSettingsWriteScope,
  [FORK_WS_METHODS.mcpConnectionsRemove]: AuthSettingsWriteScope,
  // A grant hands a Bot those credentials, so it needs the authority that manages them.
  [FORK_WS_METHODS.botsSetMcpGrants]: AuthSettingsWriteScope,
  // Refreshing may read secrets from a secret provider, which can prompt an unlock.
  [FORK_WS_METHODS.mcpConnectionsRefresh]: AuthSettingsWriteScope,
  // Signing in or out changes which account the connection's credentials reach.
  [FORK_WS_METHODS.mcpConnectionsOAuthStart]: AuthSettingsWriteScope,
  [FORK_WS_METHODS.mcpConnectionsOAuthComplete]: AuthSettingsWriteScope,
  [FORK_WS_METHODS.mcpConnectionsOAuthCancel]: AuthSettingsWriteScope,
  [FORK_WS_METHODS.mcpConnectionsOAuthDisconnect]: AuthSettingsWriteScope,
  // The calendar list names accounts; setup raises a macOS prompt; the selection is what Bots read.
  [FORK_WS_METHODS.mcpConnectionsCalendarInspect]: AuthSettingsWriteScope,
  [FORK_WS_METHODS.mcpConnectionsCalendarSetup]: AuthSettingsWriteScope,
  [FORK_WS_METHODS.mcpConnectionsCalendarUpdate]: AuthSettingsWriteScope,
  [FORK_WS_METHODS.botsConfigureMaintenance]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsRunMaintenance]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsConfigureHomeCheck]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsConfigureAttention]: AuthOrchestrationOperateScope,
  [FORK_WS_METHODS.botsConfigureFailureDiagnosis]: AuthOrchestrationOperateScope,
} as const;
