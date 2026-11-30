import * as Schema from "effect/Schema";

/** The fork's Bot and MCP connection capabilities, spread into `ExecutionEnvironmentCapabilities`. */
export const BotEnvironmentCapabilityFields = {
  /** Server answers the `bots.*` RPCs. Older servers have no Bots. */
  bots: Schema.optionalKey(Schema.Boolean),
  /** Provider drivers a Bot may run on. Servers without it run Bots on Codex only. */
  botProviders: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Server stores Bot appearance; clients send it only when this is set. */
  botAppearance: Schema.optionalKey(Schema.Boolean),
  /** Server stores a Bot's shape, eyes, mouth and accessory; older servers drop them. */
  botAppearanceParts: Schema.optionalKey(Schema.Boolean),
  /** Server runs Bot tasks and routines (`bots.*Task*`, scheduled tasks with a `bot` target). */
  botRoutines: Schema.optionalKey(Schema.Boolean),
  /** Server runs a Bot's routines in its own Home; older servers refuse that destination. */
  botHomeRoutines: Schema.optionalKey(Schema.Boolean),
  /** Server reads a Bot task's saved final result on demand. */
  botTaskResults: Schema.optionalKey(Schema.Boolean),
  /** Server starts Bot conversations from `launchThread` with `botId`; older servers ignore it. */
  botConversations: Schema.optionalKey(Schema.Boolean),
  botContinuation: Schema.optionalKey(Schema.Boolean),
  /** Serves `mcpConnections.*`; older servers have no MCP connection catalog. */
  mcpConnections: Schema.optionalKey(Schema.Boolean),
  /** Serves `mcpConnections.oauth*` and OAuth connections; older servers read them as plain HTTP. */
  mcpConnectionsOAuth: Schema.optionalKey(Schema.Boolean),
  /** Server answers bots.getMaintenance and bots.configureMaintenance. */
  botMaintenance: Schema.optionalKey(Schema.Boolean),
  /** Server answers bots.runMaintenance. */
  botMaintenanceRun: Schema.optionalKey(Schema.Boolean),
  /** Server answers bots.getHomeCheck and bots.configureHomeCheck. */
  botHomeCheck: Schema.optionalKey(Schema.Boolean),
  /** Server answers bots.getAttention and bots.configureAttention. */
  botAttention: Schema.optionalKey(Schema.Boolean),
  /** Server answers bots.getFailureDiagnosis and bots.configureFailureDiagnosis. */
  botFailureDiagnosis: Schema.optionalKey(Schema.Boolean),
  /** Server answers bots.subscribeLearningNotices. */
  botLearningNotices: Schema.optionalKey(Schema.Boolean),
  /** Server runs writing Bot tasks in pooled worktrees and answers bots.getWorktreePool and bots.clearWorktreePool. */
  botWorktreePool: Schema.optionalKey(Schema.Boolean),
};
