import type {
  HookCallback,
  HookCallbackMatcher,
  McpServerStatus as ClaudeMcpServerStatus,
  Options as ClaudeQueryOptions,
  PermissionResult,
  Settings as ClaudeSdkSettings,
} from "@anthropic-ai/claude-agent-sdk";
import { ProviderDriverKind, type McpConnectionId, type ProviderTurnId } from "@t3tools/contracts";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpConnectionDelivery from "../../mcpConnections/McpConnectionDelivery.ts";
import type { ClaudeAgentSdkQuerySession, ClaudeRuntimeQueryPolicy } from "./ClaudeAdapterV2.ts";
import {
  claudeBotInstructionHooks,
  claudeBotInstructionsForLoad,
  claudeBotInstructionsOf,
  makeClaudeBotInstructionDelivery,
  prepareClaudeBotInstructions,
  withClaudeGrantedAccounts,
  type ClaudeBotInstructionDelivery,
} from "./claudeBotInstructions.ts";

export { observeClaudeBotInstructionMessage } from "./claudeBotInstructions.ts";

const CLAUDE_PROVIDER = ProviderDriverKind.make("claudeAgent");

// Its refusal of --strict-mcp-config under an organization's managed-mcp.json (2.1.326).
const CLAUDE_STRICT_MCP_REFUSAL =
  "You cannot use --strict-mcp-config when an enterprise MCP config is present";

export const claudeRefusedStrictMcp = (stderrTail: string) =>
  stderrTail.includes(CLAUDE_STRICT_MCP_REFUSAL);

export class ClaudeStrictMcpRefusalError extends Schema.TaggedError<ClaudeStrictMcpRefusalError>()(
  "ClaudeStrictMcpRefusalError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Claude refused to limit this Bot thread to T3 Code's tools because your organization's managed MCP configuration (managed-mcp.json) controls MCP servers on this computer, so nothing ran.";
  }
}

/** A Bot thread runs only with T3 Code's own server, so a failed registration fails the turn. */
class ClaudeIsolatedMcpRegistrationError extends Schema.TaggedError<ClaudeIsolatedMcpRegistrationError>()(
  "ClaudeIsolatedMcpRegistrationError",
  { servers: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return "Claude could not connect T3 Code's tools for this Bot thread, so nothing ran. Retry the turn; if it keeps failing, check the server logs.";
  }
}

/** A Bot's granted servers are optional: the turn runs on without them. Any other must connect. */
export const claudeIsolatedRegistrationFailed = (
  strictMcpConfig: boolean | undefined,
  failed: ReadonlyArray<string>,
) =>
  strictMcpConfig === true &&
  failed.some((name) => McpConnectionDelivery.grantedConnectionOf(name) === undefined);

/** A CLI that refused strict mode at startup explains why on stderr. */
export const claudeIsolatedRegistrationError = (stderrTail: string, failed: Array<string>) =>
  claudeRefusedStrictMcp(stderrTail)
    ? new ClaudeStrictMcpRefusalError({ cause: failed })
    : new ClaudeIsolatedMcpRegistrationError({ servers: failed });

/**
 * The only built-in tools of a No changes load: reading and web search, as a Codex No changes run
 * has. `tools` sets which exist, so no permission rule, skill or hook can add a shell or subagents.
 */
export const CLAUDE_SEALED_TOOLS = ["Read", "Glob", "Grep", "WebSearch"] as const;

/** Launch flags that would load MCP servers, agents or plugins beside an isolated load. */
const CLAUDE_ISOLATION_DROPPED_FLAGS: ReadonlySet<string> = new Set([
  "mcp-config",
  "agents",
  "plugin-dir",
  "plugin-dir-no-mcp",
  "plugin-url",
]);
/** Launch flags a No changes load keeps; any other could add tools (`--tools` does on 2.1.326). */
const CLAUDE_SEALED_KEPT_FLAGS: ReadonlySet<string> = new Set([
  "thinking-display",
  "fallback-model",
  "betas",
]);
/** Read on their own by the query options, outside its tools and permission mode. */
const CLAUDE_SEALED_READ_FLAGS: ReadonlySet<string> = new Set([
  "add-dir",
  "append-system-prompt",
  "append-system-prompt-file",
  "settings",
]);

/** What a Bot or No changes load changes in Claude's query options. */
export interface ClaudeBotQueryInput {
  /** A Bot thread: only the MCP servers passed here load, and no launch flag adds any. */
  readonly isolated: boolean;
  /** A No changes load: no launch flag may change its tools or permission mode. */
  readonly sealed: ClaudeSealedToolGuard | undefined;
  readonly botInstructions: ClaudeBotInstructionDelivery | undefined;
}

/** The launch flags a Bot or No changes load keeps; plugins go with their flags. */
export function claudeBotLaunchFlags<Flags extends Record<string, unknown>>(
  flags: Flags,
  bot: ClaudeBotQueryInput | undefined,
): Flags {
  if (bot?.sealed !== undefined)
    return Object.fromEntries(
      Object.entries(flags).filter(
        ([flag]) => CLAUDE_SEALED_KEPT_FLAGS.has(flag) || CLAUDE_SEALED_READ_FLAGS.has(flag),
      ),
    ) as Flags;
  if (bot?.isolated === true)
    return Object.fromEntries(
      Object.entries(flags).filter(([flag]) => !CLAUDE_ISOLATION_DROPPED_FLAGS.has(flag)),
    ) as Flags;
  return flags;
}

/** A Bot or No changes load drops plugins with their flags: each can bring tools and MCP servers. */
export const claudeBotDropsPlugins = (bot: ClaudeBotQueryInput | undefined) =>
  bot !== undefined && (bot.isolated || bot.sealed !== undefined);

export const claudeBotQueryStrictMcp = (bot: ClaudeBotQueryInput | undefined) =>
  bot?.isolated === true ? { strictMcpConfig: true } : {};

type ClaudeHooks = Partial<
  Record<"PreToolUse" | "UserPromptSubmit" | "SessionStart", Array<HookCallbackMatcher>>
>;

/** The sealed load's tool guard and the Bot's instruction hooks, when either applies. */
export function claudeBotHooks(bot: ClaudeBotQueryInput | undefined): ClaudeHooks | undefined {
  if (bot === undefined || (bot.sealed === undefined && bot.botInstructions === undefined))
    return undefined;
  const botHooks =
    bot.botInstructions === undefined ? undefined : claudeBotInstructionHooks(bot.botInstructions);
  return {
    ...(bot.sealed === undefined
      ? {}
      : {
          // A failed or timed-out guard blocks the call; Claude Code that can't, won't start.
          PreToolUse: [{ hooks: [claudeSealedToolHook(bot.sealed)], onFailure: "block" as const }],
        }),
    ...(botHooks === undefined
      ? {}
      : {
          UserPromptSubmit: [{ hooks: botHooks }],
          SessionStart: [{ matcher: "compact", hooks: botHooks }],
        }),
  };
}

/**
 * Flag settings for an isolated load. They outrank user, project and local settings: claude.ai
 * connectors stay off, synced plugins hidden, every installed plugin disabled by id (Claude has
 * no switch for all of them; measured on 2.1.326), and env-listed plugin folders cleared.
 * Organization-managed settings still win, as they do for everything else.
 */
function claudeIsolatedSettings(
  settings: ClaudeSdkSettings | undefined,
  pluginIds: ReadonlyArray<string>,
  sealed: boolean,
): ClaudeSdkSettings {
  return {
    ...settings,
    // Settings and plugin hooks, and skills' inline shell. T3's own hook callbacks still run
    // (measured on 2.1.326); organization-managed hooks do too.
    ...(sealed ? { disableAllHooks: true, disableSkillShellExecution: true } : {}),
    disableClaudeAiConnectors: true,
    syncClaudeAiPlugins: false,
    enabledPlugins: {
      ...settings?.enabledPlugins,
      ...Object.fromEntries(pluginIds.map((id) => [id, false])),
    },
    env: { ...settings?.env, CLAUDE_CODE_PLUGIN_DIRS: "" },
  } as ClaudeSdkSettings;
}

/** The settings a load opens with: native memory off when the policy asks, then isolation. */
export function claudeBotQuerySettings(
  load: ClaudeBotLoad,
  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
  sdkSettings: ClaudeSdkSettings | undefined,
  pluginIds: ReadonlyArray<string>,
): ClaudeSdkSettings | undefined {
  const memorySettings =
    runtimePolicy.nativeMemory === "disabled"
      ? {
          ...sdkSettings,
          autoMemoryEnabled: false,
          env: { ...sdkSettings?.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
        }
      : sdkSettings;
  return load.isolated
    ? claudeIsolatedSettings(memorySettings, pluginIds, load.sealed)
    : memorySettings;
}

const PluginIdRecord = Schema.Record(Schema.String, Schema.Unknown);
const decodeClaudePluginSettings = Schema.decodeUnknownEffect(
  fromLenientJson(Schema.Struct({ enabledPlugins: Schema.optionalKey(PluginIdRecord) })),
);
const decodeClaudeInstalledPlugins = Schema.decodeUnknownEffect(
  fromLenientJson(Schema.Struct({ plugins: Schema.optionalKey(PluginIdRecord) })),
);

/** Every plugin this home installed or a settings file names, for an isolated load to disable. */
export const claudeBotPluginIds = <E>(
  load: ClaudeBotLoad,
  input: {
    readonly fileSystem: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly homePath: string;
    readonly settingsFiles: Effect.Effect<ReadonlyArray<string>, E>;
    readonly launchArgSettings: ClaudeSdkSettings | undefined;
  },
): Effect.Effect<ReadonlyArray<string>, E> =>
  load.isolated
    ? Effect.gen(function* () {
        const { fileSystem, path } = input;
        const namedIn = (filePath: string) =>
          fileSystem.readFileString(filePath).pipe(
            Effect.flatMap(decodeClaudePluginSettings),
            Effect.map((decoded) => Object.keys(decoded.enabledPlugins ?? {})),
            Effect.orElseSucceed((): ReadonlyArray<string> => []),
          );
        const installed = yield* fileSystem
          .readFileString(path.join(input.homePath, "plugins", "installed_plugins.json"))
          .pipe(
            Effect.flatMap(decodeClaudeInstalledPlugins),
            Effect.map((decoded) => Object.keys(decoded.plugins ?? {})),
            Effect.orElseSucceed((): ReadonlyArray<string> => []),
          );
        const named = yield* Effect.forEach(yield* input.settingsFiles, namedIn);
        return [
          ...new Set([
            ...installed,
            ...named.flat(),
            ...Object.keys(input.launchArgSettings?.enabledPlugins ?? {}),
          ]),
        ];
      }).pipe(Effect.withSpan("ClaudeAdapterV2.resolveClaudePluginIds"))
    : Effect.succeed([]);

// Registration already waited for the servers; the status read only names the failed ones.
const CLAUDE_GRANTED_MCP_STATUS_TIMEOUT = "10 seconds";

/** Where a Bot thread's granted servers were measured natively alongside strict MCP. */
export const claudeMcpGrantsPlatformSupported = (platform: NodeJS.Platform) =>
  platform === "darwin";

/** Where the No changes and Home seals were measured natively. */
export const claudeSealPlatformSupported = (platform: NodeJS.Platform) => platform === "darwin";
export type ClaudeSeal = NonNullable<ProviderAdapter.ProviderAdapterV2RuntimePolicy["nativeTools"]>;

/**
 * The oldest Claude Code whose sealed load was measured natively. A newer one is accepted: a tool
 * it adds by default is still outside `tools`.
 */
const CLAUDE_SEAL_MIN_VERSION: Record<ClaudeSeal, string> = {
  readOnly: "2.1.326",
  readOnlyT3Bot: "2.1.332",
  t3BotOnly: "2.1.327",
};
const claudeSealVersionSupported = (seal: ClaudeSeal, version: string | undefined) =>
  version !== undefined &&
  parseSemver(version) !== null &&
  compareSemverVersions(version, CLAUDE_SEAL_MIN_VERSION[seal]) >= 0;

/**
 * Claude seals only where that was measured, has none of the user's own Codex servers, and loads
 * grants only where that was measured: a Bot thread asking for more is refused before anything
 * native starts.
 */
function claudeBotPolicyRefusal(
  policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
  platform: NodeJS.Platform,
):
  | ProviderAdapter.ProviderAdapterSealRefusedError
  | ProviderAdapter.ProviderAdapterMcpConnectionsRefusedError
  | undefined {
  if (policy.nativeTools !== undefined && !claudeSealPlatformSupported(platform))
    return new ProviderAdapter.ProviderAdapterSealRefusedError({
      driver: CLAUDE_PROVIDER,
      seal: policy.nativeTools,
      reason: "platform",
    });
  if (policy.userMcpServers !== undefined)
    return new ProviderAdapter.ProviderAdapterMcpConnectionsRefusedError({
      driver: CLAUDE_PROVIDER,
      reason: "provider",
    });
  if ((policy.mcpConnections?.length ?? 0) > 0 && !claudeMcpGrantsPlatformSupported(platform))
    return new ProviderAdapter.ProviderAdapterMcpConnectionsRefusedError({
      driver: CLAUDE_PROVIDER,
      reason: "platform",
    });
  return undefined;
}

/** A turn whose Bot policy Claude cannot honor here is refused before anything native starts. */
export const refuseClaudeBotTurn = Effect.fnUntraced(function* (
  turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
  platform: NodeJS.Platform,
) {
  const refusal = claudeBotPolicyRefusal(turnInput.runtimePolicy, platform);
  if (refusal !== undefined) return yield* refusal;
  // Claude continues an interrupted turn as it starts, before its version is checked.
  if (turnInput.resume && turnInput.runtimePolicy.nativeTools !== undefined)
    return yield* new ProviderAdapter.ProviderAdapterSealRefusedError({
      driver: CLAUDE_PROVIDER,
      seal: turnInput.runtimePolicy.nativeTools,
      reason: "seal",
    });
});

type ClaudeGrantServer = NonNullable<ClaudeQueryOptions["mcpServers"]>[string];

/** A Bot thread's granted connections as one Claude process loads them. */
export interface ClaudeGrantLoad {
  /** Ids and catalog revisions: names the load, holds no credential. */
  readonly key: string;
  /**
   * The delivery's identity, which changes with any credential, so a rotated secret or token
   * reopens Claude. Derived from credentials: memory only, never logged or keyed.
   */
  readonly credentials: string;
  readonly servers: Record<string, NonNullable<ClaudeQueryOptions["mcpServers"]>[string]>;
  readonly connections: ReadonlyArray<
    Pick<McpConnectionDelivery.DeliveredMcpConnection, "id" | "label">
  >;
}

export function claudeGrantLoad(
  load: McpConnectionDelivery.McpConnectionLoad,
  mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
): ClaudeGrantLoad {
  return {
    key: load.connections.map(({ id, revision }) => `${id}@${revision}`).join(","),
    credentials: load.identity,
    servers: Object.fromEntries(
      load.connections.flatMap(({ id, transport }): ReadonlyArray<[string, ClaudeGrantServer]> => {
        const name = McpConnectionDelivery.grantedServerName(id);
        if (transport.type === "t3") {
          return mcpSession === undefined
            ? []
            : [
                [
                  name,
                  {
                    type: "http" as const,
                    ...McpConnectionDelivery.t3ServedEndpoint(transport.toolset, mcpSession),
                  },
                ],
              ];
        }
        return [
          [
            name,
            transport.type === "stdio"
              ? {
                  type: "stdio" as const,
                  command: transport.command,
                  args: [...transport.args],
                  env: { ...Redacted.value(transport.env) },
                }
              : {
                  type: "http" as const,
                  url: transport.url,
                  headers: { ...Redacted.value(transport.headers) },
                },
          ],
        ];
      }),
    ),
    connections: load.connections.map(({ id, label }) => ({ id, label })),
  };
}

/**
 * A sealed load's guard. `readOnly` says whether a No changes load may call an MCP tool other than
 * T3 Code's, and refuses until the load is open.
 */
export interface ClaudeSealedToolGuard {
  readonly seal: ClaudeSeal;
  readOnly: (tool: string) => Promise<boolean>;
}

/** Tells T3 Code's server that a Home seal's load narrows its tools. */
export const claudeHomeSealHeaders = (homeSeal: boolean | undefined) =>
  homeSeal === true ? { [McpInvocationContext.SEALED_LOAD_HEADER]: "1" } : {};

/** A Home seal's only tools: T3 Code's sealed set, which its server also enforces. */
export const CLAUDE_HOME_SEAL_TOOLS: ReadonlyArray<string> =
  McpInvocationContext.SEALED_LOAD_TOOLS.map((tool) => `mcp__t3-code__${tool}`);

type ClaudeMcpToolMatch =
  | { readonly server: string; readonly tool: NonNullable<ClaudeMcpServerStatus["tools"]>[number] }
  | undefined;

/** A tool Claude routes to exactly one connected granted server, which marks it read-only now. */
function claudeSealedToolAllowed(match: ClaudeMcpToolMatch, grantedServers: ReadonlySet<string>) {
  return (
    match !== undefined &&
    grantedServers.has(match.server) &&
    match.tool.annotations?.readOnly === true
  );
}

const CLAUDE_T3_MCP_TOOL_PREFIX = "mcp__t3-code__";

/**
 * As on Codex, a No changes load calls another server's tool only when that server marks it
 * read-only. T3's hook decides each call from Claude's current server status, above a user's
 * allow rules, and still runs under disableAllHooks (measured on 2.1.326). T3 Code's own tools
 * refuse changes server-side.
 */
function claudeSealedToolHook(guard: ClaudeSealedToolGuard): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const tool = input.tool_name;
    if (guard.seal === "t3BotOnly")
      return CLAUDE_HOME_SEAL_TOOLS.includes(tool)
        ? {}
        : {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason:
                "This Bot Home turn may only read T3 Code and use the t3_bot tool, so this tool is refused.",
            },
          };
    if (!tool.startsWith("mcp__") || tool.startsWith(CLAUDE_T3_MCP_TOOL_PREFIX)) return {};
    const readOnly = await guard.readOnly(tool);
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: readOnly ? "allow" : "deny",
        permissionDecisionReason: readOnly
          ? "Its server marks this tool read-only."
          : guard.seal === "readOnlyT3Bot"
            ? "This Bot's Home has read access, and this tool's server does not mark it read-only, so it is refused. Start a task with `t3_bot` action `start_task` for the change."
            : "This task is set to No changes, and this tool's server does not mark it read-only, so it is refused. Report what you found, or describe the change you propose, in your result.",
      },
    };
  };
}

/** A sealed turn's query policy; dontAsk refuses whatever is not pre-approved. */
export function claudeSealedQueryPolicy(
  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
): ClaudeRuntimeQueryPolicy | undefined {
  if (runtimePolicy.nativeTools === "readOnly")
    return {
      permissionMode: "dontAsk",
      tools: CLAUDE_SEALED_TOOLS,
      allowedTools: CLAUDE_SEALED_TOOLS,
      installPermissionCallback: false,
    };
  // T3 Code's server decides which of t3_bot's writes the read Home may make.
  if (runtimePolicy.nativeTools === "readOnlyT3Bot")
    return {
      permissionMode: "dontAsk",
      tools: CLAUDE_SEALED_TOOLS,
      allowedTools: [
        ...CLAUDE_SEALED_TOOLS,
        ...McpInvocationContext.READ_HOME_T3_TOOLS.map(
          (tool) => `${CLAUDE_T3_MCP_TOOL_PREFIX}${tool}`,
        ),
      ],
      installPermissionCallback: false,
    };
  // No built-in tool at all: no shell, files, web, subagents or skills.
  if (runtimePolicy.nativeTools === "t3BotOnly")
    return {
      permissionMode: "dontAsk",
      tools: [],
      allowedTools: CLAUDE_HOME_SEAL_TOOLS,
      installPermissionCallback: false,
    };
  return undefined;
}

/** dontAsk already refuses what is not pre-approved; anything Claude still asks is refused. */
export function claudeSealedPermissionDenial(
  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
  toolUseID: string,
): PermissionResult | undefined {
  if (runtimePolicy.nativeTools === undefined) return undefined;
  return {
    behavior: "deny",
    message:
      runtimePolicy.nativeTools === "readOnly"
        ? "This task is set to No changes, so tools that change things are refused. Report what you found, or describe the change you propose, in your result."
        : runtimePolicy.nativeTools === "readOnlyT3Bot"
          ? "This Bot's Home has read access, so tools that change things are refused. Start a task with `t3_bot` action `start_task` for the change."
          : "This Bot Home turn may only read T3 Code and use the t3_bot tool, so this tool is refused.",
    toolUseID,
  };
}

/**
 * An app call skips the sealed load's tool hook, and a mark checked here could change before
 * Claude runs it. T3 Code's own tools refuse changes server-side.
 */
export const refuseClaudeSealedAppCall = (seal: ClaudeSeal | undefined, tool: string) => {
  if (seal === "t3BotOnly" && !CLAUDE_HOME_SEAL_TOOLS.includes(tool))
    return Effect.fail(
      new ProviderAdapter.ProviderAdapterProtocolError({
        driver: CLAUDE_PROVIDER,
        detail: `This Bot Home turn may only read T3 Code and use the t3_bot tool, so app calls to ${tool} are refused.`,
      }),
    );
  if (
    (seal === "readOnly" || seal === "readOnlyT3Bot") &&
    !tool.startsWith(CLAUDE_T3_MCP_TOOL_PREFIX)
  )
    return Effect.fail(
      new ProviderAdapter.ProviderAdapterProtocolError({
        driver: CLAUDE_PROVIDER,
        detail:
          seal === "readOnly"
            ? `This task is set to No changes, so app calls to ${tool} are refused.`
            : `This Bot's Home has read access, so app calls to ${tool} are refused.`,
      }),
    );
  return Effect.void;
};

/**
 * A sealed process runs a Claude Code whose seal was measured, or is closed before any prompt
 * reaches it. The version is the process's own, not a probe of the binary.
 */
export const verifyClaudeSealedProcess = (
  session: ClaudeAgentSdkQuerySession,
  seal: ClaudeSeal | undefined,
) => (seal === undefined ? Effect.void : verifySealedProcess(session, seal));

const verifySealedProcess = Effect.fn("ClaudeAdapterV2.verifySealedProcess")(function* (
  session: ClaudeAgentSdkQuerySession,
  seal: ClaudeSeal,
) {
  const version =
    session.claudeCodeVersion === undefined
      ? undefined
      : yield* session.claudeCodeVersion.pipe(Effect.orElseSucceed(() => undefined));
  if (claudeSealVersionSupported(seal, version)) return;
  yield* session.close.pipe(Effect.ignore);
  return yield* new ProviderAdapter.ProviderAdapterSealRefusedError({
    driver: CLAUDE_PROVIDER,
    seal,
    reason: "version",
  });
});

type McpConnectionDeliveryService = McpConnectionDelivery.McpConnectionDelivery["Service"];

/** What a turn's Bot policy asks one Claude process to load. */
export interface ClaudeBotLoad {
  readonly seal: ClaudeSeal | undefined;
  readonly sealed: boolean;
  /** T3 Code's server and its grants only, no plugins, and its instructions per prompt. */
  readonly isolated: boolean;
  readonly grants: ClaudeGrantLoad | undefined;
  readonly botThread: boolean;
  readonly botInstructions: ProviderAdapter.ApplicationInstructionParts | undefined;
  /** Prefixes the query policy key. Grants are keyed by id and revision, never credentials. */
  readonly key: string;
  readonly mcpOverrides: { readonly homeSeal?: true; readonly isolated?: true };
}

/** Credentials are read at each turn, so a changed secret or a renewed token reopens Claude. */
const resolveClaudeGrants = Effect.fn("ClaudeAdapterV2.resolveGrants")(function* (
  delivery: McpConnectionDeliveryService | undefined,
  ids: ReadonlyArray<McpConnectionId>,
  mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
  macCalendarWrite: boolean,
) {
  if (delivery === undefined)
    return yield* new ProviderAdapter.ProviderAdapterMcpConnectionsRefusedError({
      driver: CLAUDE_PROVIDER,
      reason: "unavailable",
    });
  const load = yield* delivery
    .resolve(ids, macCalendarWrite)
    .pipe(
      Effect.mapError((error) => McpConnectionDelivery.deliveryRefusal(CLAUDE_PROVIDER, error)),
    );
  return claudeGrantLoad(load, mcpSession);
});

export const resolveClaudeBotLoad = Effect.fnUntraced(function* (
  turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
  mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
  delivery: McpConnectionDeliveryService | undefined,
) {
  const seal = turnInput.runtimePolicy.nativeTools;
  const sealed = seal !== undefined;
  // As on Codex, a Home turn without T3 Code's server could not save what it found.
  if (seal === "t3BotOnly" && mcpSession === undefined)
    return yield* new ProviderAdapter.ProviderAdapterSealRefusedError({
      driver: CLAUDE_PROVIDER,
      seal,
      reason: "unavailable",
    });
  const isolated = sealed || turnInput.runtimePolicy.mcpConnections !== undefined;
  // A Home seal reaches T3 Code's tools only, whatever grants it is handed.
  const grantIds = seal === "t3BotOnly" ? [] : (turnInput.runtimePolicy.mcpConnections ?? []);
  const grants =
    grantIds.length === 0
      ? undefined
      : yield* resolveClaudeGrants(
          delivery,
          grantIds,
          mcpSession,
          turnInput.runtimePolicy.macCalendarWrite === true,
        );
  const botThread = turnInput.applicationInstructions !== undefined;
  const botInstructions = yield* claudeBotInstructionsForLoad(turnInput, grants);
  return {
    seal,
    sealed,
    isolated,
    grants,
    botThread,
    botInstructions,
    key: `${turnInput.runtimePolicy.nativeMemory ?? "default"}:${seal === undefined ? "unsealed" : `sealed[${seal}]`}:${isolated ? `isolated[${grants?.key ?? ""}]` : "open"}:${botThread ? "bot" : "plain"}`,
    mcpOverrides: {
      ...(seal === "t3BotOnly" ? { homeSeal: true as const } : {}),
      ...(isolated ? { isolated: true as const } : {}),
    },
  } satisfies ClaudeBotLoad;
});

/** What one Claude process was opened with for its Bot policy. */
export interface ClaudeBotProcess {
  /** Opened with only T3 Code's MCP server, its grants and no plugins, as a Bot thread needs. */
  readonly isolated: boolean;
  /** The seal it was opened with; only a turn with the same seal may run in it. */
  readonly seal: ClaudeSeal | undefined;
  readonly grants: ClaudeGrantLoad | undefined;
  /** Granted servers that did not connect, until a turn of this process reports them. */
  readonly unreportedGrantFailures: Set<string>;
  readonly botInstructions: ClaudeBotInstructionDelivery;
  readonly query: ClaudeBotQueryInput;
}

export function makeClaudeBotProcess(load: ClaudeBotLoad): ClaudeBotProcess {
  const botInstructions = makeClaudeBotInstructionDelivery();
  // A resumed interrupted turn starts from Claude's own empty prompt, before any offer.
  if (load.botInstructions !== undefined)
    prepareClaudeBotInstructions(botInstructions, load.botInstructions);
  return {
    isolated: load.isolated,
    seal: load.seal,
    grants: load.grants,
    unreportedGrantFailures: new Set(),
    botInstructions,
    query: {
      isolated: load.isolated,
      sealed:
        load.seal === undefined ? undefined : { seal: load.seal, readOnly: async () => false },
      botInstructions: load.botThread ? botInstructions : undefined,
    },
  };
}

/** The process's grants on top of T3 Code's servers; a load without grants keeps the base ones. */
export const claudeBotMcpServers = (
  process: ClaudeBotProcess,
  mcpServers: ClaudeQueryOptions["mcpServers"],
) =>
  process.grants === undefined ? {} : { mcpServers: { ...mcpServers, ...process.grants.servers } };

/** Same grant set (ids and revisions) and, for `credentials`, the same credentials too. */
export const claudeSameGrants = (
  process: ClaudeBotProcess | undefined,
  load: ClaudeBotLoad,
  credentials: boolean,
) =>
  process?.grants?.key === load.grants?.key &&
  (!credentials || process?.grants?.credentials === load.grants?.credentials);

/**
 * Whether a continuation may run in the live process. A seal change is refused; another grant
 * set on an isolated load waits for the next turn, since replacing the process would drop the
 * output this continuation drains. An isolation change opens a new process.
 */
export const claudeContinuationKeepsProcess = Effect.fnUntraced(function* (
  process: ClaudeBotProcess,
  load: ClaudeBotLoad,
) {
  if (process.seal !== load.seal)
    return yield* new ProviderAdapter.ProviderAdapterSealRefusedError({
      driver: CLAUDE_PROVIDER,
      seal: load.seal ?? process.seal ?? "readOnly",
      reason: "seal",
    });
  if (process.isolated !== load.isolated) return false;
  if (claudeSameGrants(process, load, false)) return true;
  if (load.isolated)
    return yield* new ProviderAdapter.ProviderAdapterMcpConnectionsRefusedError({
      driver: CLAUDE_PROVIDER,
      reason: "load",
    });
  return false;
});

/**
 * Wires a freshly opened process: its granted servers that did not connect, and the sealed
 * guard's read-only check. The turn runs without failed grants' tools, as on Codex, and a refused
 * token renews at the next load. Statuses can echo headers: names only.
 */
export const connectClaudeBotProcess = (
  process: ClaudeBotProcess,
  session: ClaudeAgentSdkQuerySession,
  deps: ClaudeBotProcessDeps,
) =>
  process.grants === undefined
    ? Effect.void
    : connectGrantedServers(process, process.grants, session, deps);

interface ClaudeBotProcessDeps {
  readonly delivery: McpConnectionDeliveryService | undefined;
  readonly runPromise: (effect: Effect.Effect<boolean>) => Promise<boolean>;
  readonly findTool: (
    statuses: ReadonlyArray<ClaudeMcpServerStatus>,
    tool: string,
  ) => ClaudeMcpToolMatch;
}

const connectGrantedServers = Effect.fn("ClaudeAdapterV2.failedGrantedServers")(function* (
  process: ClaudeBotProcess,
  grants: ClaudeGrantLoad,
  session: ClaudeAgentSdkQuerySession,
  deps: ClaudeBotProcessDeps,
) {
  const statuses = yield* session.mcpServerStatus.pipe(
    Effect.timeout(CLAUDE_GRANTED_MCP_STATUS_TIMEOUT),
    Effect.tapError(() =>
      Effect.logWarning("orchestration-v2.claude-granted-mcp-status-unavailable"),
    ),
    Effect.orElseSucceed(() => undefined),
  );
  if (statuses !== undefined) {
    for (const name of Object.keys(grants.servers)) {
      const status = statuses.find((server) => server.name === name)?.status;
      if (status !== "connected" && status !== "pending") process.unreportedGrantFailures.add(name);
    }
    for (const name of process.unreportedGrantFailures) {
      const id = McpConnectionDelivery.grantedConnectionOf(name);
      if (id !== undefined && deps.delivery !== undefined)
        yield* deps.delivery.markRefused(id, "startup");
    }
  }
  const guard = process.query.sealed;
  if (guard !== undefined) {
    const grantedServers = new Set(Object.keys(grants.servers));
    guard.readOnly = (tool) =>
      deps.runPromise(
        session.mcpServerStatus.pipe(
          Effect.timeout(CLAUDE_GRANTED_MCP_STATUS_TIMEOUT),
          Effect.map((current) =>
            claudeSealedToolAllowed(deps.findTool(current, tool), grantedServers),
          ),
          Effect.orElseSucceed(() => false),
        ),
      );
  }
});

/** The hooks read these when Claude takes this prompt; one turn offers at a time. */
export function offerClaudeBotInstructions(
  process: ClaudeBotProcess,
  turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
): void {
  const botInstructions = claudeBotInstructionsOf(turnInput);
  if (botInstructions !== undefined)
    prepareClaudeBotInstructions(
      process.botInstructions,
      withClaudeGrantedAccounts(botInstructions, process.grants),
    );
}

/** A Bot thread's message goes only into a process loaded as narrowly as its turn. */
export const requireClaudeProcessCarriesTurn = (
  process: ClaudeBotProcess,
  turn: {
    readonly input: ProviderAdapter.ProviderAdapterV2TurnInput;
    readonly grantKey: string | undefined;
  },
  providerTurnId: string,
) => {
  const turnSeal = turn.input.runtimePolicy.nativeTools;
  return process.seal !== turnSeal ||
    process.isolated !==
      (turnSeal !== undefined || turn.input.runtimePolicy.mcpConnections !== undefined) ||
    process.grants?.key !== turn.grantKey
    ? Effect.fail(
        new ProviderAdapter.ProviderAdapterProtocolError({
          driver: CLAUDE_PROVIDER,
          detail: `Claude provider turn ${providerTurnId} runs in a process loaded for another policy.`,
        }),
      )
    : Effect.void;
};

/** Each granted server that failed to connect, reported once in the next turn of its process. */
export const emitClaudeGrantFailureNotices = Effect.fnUntraced(function* (
  process: ClaudeBotProcess,
  deps: {
    readonly turnInput: ProviderAdapter.ProviderAdapterV2TurnInput;
    readonly providerTurnId: ProviderTurnId;
    readonly startedAt: DateTime.Utc;
    readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
    readonly ordinal: (nativeItemId: string) => Effect.Effect<number>;
    readonly emit: (event: ProviderAdapter.ProviderAdapterV2Event) => Effect.Effect<void>;
  },
) {
  const { turnInput, providerTurnId, startedAt } = deps;
  for (const server of process.unreportedGrantFailures) {
    process.unreportedGrantFailures.delete(server);
    const nativeItemId = `mcp-startup-failed:${providerTurnId}:${server}`;
    const notice = McpConnectionDelivery.grantedServerFailureNotice(
      process.grants?.connections.find(
        ({ id }) => McpConnectionDelivery.grantedServerName(id) === server,
      )?.label,
    );
    yield* deps.emit({
      type: "turn_item.updated",
      driver: CLAUDE_PROVIDER,
      turnItem: {
        id: deps.idAllocator.derive.turnItemFromProviderItem({
          driver: CLAUDE_PROVIDER,
          nativeItemId,
        }),
        threadId: turnInput.threadId,
        runId: turnInput.runId,
        nodeId: turnInput.rootNodeId,
        providerThreadId: turnInput.providerThread.id,
        providerTurnId,
        nativeItemRef: {
          driver: CLAUDE_PROVIDER,
          nativeId: nativeItemId,
          strength: "weak",
        },
        parentItemId: null,
        ordinal: yield* deps.ordinal(nativeItemId),
        type: "system_notice",
        status: "completed",
        title: notice,
        message: notice,
        startedAt,
        completedAt: startedAt,
        updatedAt: startedAt,
      },
    });
  }
});
