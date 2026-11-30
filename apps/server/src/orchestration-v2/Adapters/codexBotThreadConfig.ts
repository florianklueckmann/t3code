import type { ThreadId } from "@t3tools/contracts";
import * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import type * as CodexClient from "effect-codex-app-server/client";
import type * as CodexSchema from "effect-codex-app-server/schema";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type * as Schema from "effect/Schema";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpConnectionDelivery from "../../mcpConnections/McpConnectionDelivery.ts";
import * as PortScanner from "../../preview/PortScanner.ts";

// What a Bot's seal and grants put in a Codex thread's and turn's config.

export const CODEX_SEALED_TURN = {
  approvalPolicy: "never",
  approvalsReviewer: "user",
  sandboxPolicy: { type: "readOnly", networkAccess: false },
} as const satisfies {
  readonly approvalPolicy: CodexSchema.V2TurnStartParams__AskForApproval;
  readonly approvalsReviewer: CodexSchema.V2TurnStartParams__ApprovalsReviewer;
  readonly sandboxPolicy: CodexSchema.V2TurnStartParams__SandboxPolicy;
};

// `use_memories` and the feature flag stop injection; `generate_memories` stores a new thread
// as memory_mode "disabled", which Codex's extraction skips.
const CODEX_NATIVE_MEMORY_DISABLED_CONFIG = {
  "features.memories": false,
  "memories.use_memories": false,
  "memories.generate_memories": false,
} as const;

export const codexNativeMemoryConfig = (
  policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy | undefined,
) => (policy?.nativeMemory === "disabled" ? CODEX_NATIVE_MEMORY_DISABLED_CONFIG : {});

/**
 * Resume does not rewrite a stored thread's memory_mode, so a thread that began with memory on
 * would otherwise stay eligible for extraction.
 */
export const keepCodexNativeMemoryOff = (
  client: CodexClient.CodexAppServerClient["Service"],
  policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy | undefined,
  nativeThreadId: string,
) =>
  policy?.nativeMemory === "disabled"
    ? client.raw.request("thread/memoryMode/set", { threadId: nativeThreadId, mode: "disabled" })
    : Effect.void;

/**
 * The oldest Codex whose sealed tool inventory and grant loads were measured natively. A newer
 * Codex is accepted, so a tool or MCP source it adds by default is not turned off by name.
 */
const CODEX_SEAL_MIN_VERSION = "0.166.0";
export const codexSealVersionSupported = (version: string | undefined) =>
  version !== undefined &&
  parseSemver(version) !== null &&
  compareSemverVersions(version, CODEX_SEAL_MIN_VERSION) >= 0;
/** Where seals and grant loads were measured natively; Linux covers grant loads only. */
export const codexSealPlatformSupported = (platform: NodeJS.Platform) => platform === "darwin";
export const codexMcpGrantsPlatformSupported = (platform: NodeJS.Platform) =>
  platform === "darwin" || platform === "linux";
const codexFeaturesOff = (names: ReadonlyArray<string>) =>
  Object.fromEntries(names.map((name) => [`features.${name}`, false]));
/** Each adds tools, or acts outside the read-only sandbox, so no seal keeps it. */
const CODEX_SEALED_FEATURES = [
  "multi_agent",
  "multi_agent_v2",
  "goals",
  "apps",
  "plugins",
  "remote_plugin",
  "hooks",
  "browser_use",
  "browser_use_external",
  "computer_use",
  "in_app_browser",
  "in_app_local_automation",
  "image_generation",
  "tool_suggest",
  "skill_mcp_dependency_install",
  "memories",
];
const CODEX_SEAL_THREAD_CONFIG = {
  t3BotOnly: {
    ...codexFeaturesOff([...CODEX_SEALED_FEATURES, "shell_tool", "unified_exec", "view_image"]),
    web_search: "disabled",
  },
  // The shell stays for reading; the read-only, no-network turn sandbox bounds it.
  readOnly: codexFeaturesOff(CODEX_SEALED_FEATURES),
  readOnlyT3Bot: codexFeaturesOff(CODEX_SEALED_FEATURES),
} satisfies Record<CodexSeal, Readonly<Record<string, Schema.Json>>>;
const CODEX_HOME_SEAL_T3_TOOLS = [...McpInvocationContext.SEALED_LOAD_TOOLS];

export type CodexSeal = NonNullable<ProviderAdapter.ProviderAdapterV2RuntimePolicy["nativeTools"]>;
export type CodexThreadSeal = "ordinary" | CodexSeal;
export const codexThreadSealOf = (
  policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy | undefined,
): CodexThreadSeal => policy?.nativeTools ?? "ordinary";

/** Grant-only loads turn these off too: each can bring MCP servers the user configured. */
const CODEX_GRANT_ONLY_FEATURES = [
  "apps",
  "plugins",
  "remote_plugin",
  "skill_mcp_dependency_install",
];
const codexGrantedServerName = McpConnectionDelivery.grantedServerName;

const codexGrantedServers = (
  connections: ReadonlyArray<McpConnectionDelivery.DeliveredMcpConnection>,
  mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
): Record<string, Schema.Json> =>
  Object.fromEntries(
    connections.flatMap(({ id, transport }): ReadonlyArray<[string, Schema.Json]> => {
      if (transport.type === "t3") {
        if (mcpSession === undefined) return [];
        const { url, headers } = McpConnectionDelivery.t3ServedEndpoint(
          transport.toolset,
          mcpSession,
        );
        return [[codexGrantedServerName(id), { url, http_headers: headers }]];
      }
      return [
        [
          codexGrantedServerName(id),
          transport.type === "stdio"
            ? {
                command: transport.command,
                args: [...transport.args],
                env: { ...Redacted.value(transport.env) },
              }
            : { url: transport.url, http_headers: { ...Redacted.value(transport.headers) } },
        ],
      ];
    }),
  );

/**
 * Codex refuses the whole load for a server entry with no transport, and a launch-argument
 * server's entry has none unless restated. It also reads a reported `null` back as "", so a
 * disabled entry restates only the transport (measured on 0.166.0 and 0.167.0).
 */
export type CodexMcpTransport = { readonly command?: string; readonly url?: string };
export const codexMcpTransport = (server: unknown): CodexMcpTransport => {
  if (typeof server !== "object" || server === null) return {};
  if ("url" in server && typeof server.url === "string") return { url: server.url };
  if ("command" in server && typeof server.command === "string") return { command: server.command };
  return {};
};

/** What a Bot's load adds to a thread's start, resume or fork. */
export interface CodexBotThreadParams {
  /** The user's own MCP servers, which a sealed or grant load turns off unless the Bot keeps them. */
  readonly userMcpServers?: Readonly<Record<string, CodexMcpTransport>>;
  /** Set for a grant load: these are the only external MCP servers it gets. */
  readonly grantedConnections?: ReadonlyArray<McpConnectionDelivery.DeliveredMcpConnection>;
}

/** What a sealed load sets beside a thread's ordinary params. */
export interface CodexSealedThreadParams {
  readonly sandbox?: "read-only";
  readonly approvalPolicy?: "never";
  readonly approvalsReviewer?: "user";
}

/** T3 Code's own thread config and MCP registration, as the adapter builds them. */
interface CodexT3Registration {
  readonly threadConfig: Readonly<Record<string, Schema.Json>>;
  readonly t3Server:
    | {
        readonly url: string;
        readonly tool_timeout_sec: number;
        readonly http_headers: { readonly Authorization: string };
      }
    | undefined;
  readonly t3ServerName: string;
  readonly t3DirectServerName: string;
  readonly directOnlyTools: Array<string>;
}

/**
 * A sealed or grant load's thread params, or undefined for an ordinary load. Its MCP servers go
 * in one object, not dotted keys, since server names can contain dots.
 */
export function codexExclusiveThreadParams(
  input: {
    readonly threadId: ThreadId | null;
    readonly mcpSession: McpProviderSession.McpProviderSessionConfig | undefined;
    readonly modelSelection?: { readonly model: string };
    readonly runtimePolicy?: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
    readonly bot?: CodexBotThreadParams;
  },
  t3: CodexT3Registration,
):
  | (CodexSealedThreadParams & {
      readonly cwd?: string;
      readonly model?: string;
      readonly config: Readonly<Record<string, Schema.Json>>;
    })
  | undefined {
  const seal = codexThreadSealOf(input.runtimePolicy);
  const grantedConnections = input.bot?.grantedConnections;
  if (seal === "ordinary" && grantedConnections === undefined) return undefined;
  const { mcpSession } = input;
  const { t3Server } = t3;
  const selection = {
    ...(input.runtimePolicy?.cwd == null ? {} : { cwd: input.runtimePolicy.cwd }),
    ...(input.modelSelection === undefined ? {} : { model: input.modelSelection.model }),
  };
  const threadEnvironment =
    input.threadId === null
      ? {}
      : { [`shell_environment_policy.set.${PortScanner.AGENT_THREAD_ENV}`]: input.threadId };
  // The same two registrations an ordinary load gets.
  const t3Servers =
    t3Server === undefined
      ? {}
      : {
          [t3.t3ServerName]: { ...t3Server, disabled_tools: t3.directOnlyTools },
          [t3.t3DirectServerName]: {
            ...t3Server,
            enabled_tools: t3.directOnlyTools,
            omit_tools_from: ["code_mode", "deferred"],
          },
        };
  const userServersOff = Object.fromEntries(
    Object.entries(input.bot?.userMcpServers ?? {}).map(([name, transport]) => [
      name,
      { ...transport, enabled: false },
    ]),
  );
  const granted =
    grantedConnections === undefined ? {} : codexGrantedServers(grantedConnections, mcpSession);
  if (seal !== "ordinary") {
    return {
      ...selection,
      sandbox: "read-only",
      approvalPolicy: "never",
      approvalsReviewer: "user",
      config: {
        ...t3.threadConfig,
        ...CODEX_NATIVE_MEMORY_DISABLED_CONFIG,
        ...CODEX_SEAL_THREAD_CONFIG[seal],
        notify: [],
        ...threadEnvironment,
        mcp_servers: {
          ...userServersOff,
          ...granted,
          ...(seal === "readOnly" || t3Server === undefined
            ? t3Servers
            : seal === "readOnlyT3Bot"
              ? {
                  ...t3Servers,
                  [t3.t3ServerName]: {
                    ...t3Server,
                    disabled_tools: t3.directOnlyTools,
                    // As below: approval "never" would refuse t3_bot's writes before T3 sees them.
                    tools: Object.fromEntries(
                      McpInvocationContext.READ_HOME_T3_TOOLS.map((name) => [
                        name,
                        { approval_mode: "approve" },
                      ]),
                    ),
                  },
                }
              : {
                  [t3.t3ServerName]: {
                    ...t3Server,
                    http_headers: {
                      ...t3Server.http_headers,
                      [McpInvocationContext.SEALED_LOAD_HEADER]: "1",
                    },
                    enabled_tools: CODEX_HOME_SEAL_T3_TOOLS,
                    // Approval "never" in a read-only sandbox refuses an MCP write Codex can't see
                    // is safe.
                    tools: Object.fromEntries(
                      CODEX_HOME_SEAL_T3_TOOLS.map((name) => [name, { approval_mode: "approve" }]),
                    ),
                  },
                }),
        },
      },
    };
  }
  const tools = mcpSession?.tools ?? McpProviderSession.EMPTY_MCP_PROVIDER_SESSION_TOOLS;
  const disabledSkills =
    tools.disabledSkills.length === 0
      ? {}
      : { skills: { config: tools.disabledSkills.map((name) => ({ name, enabled: false })) } };
  // The thread's mode still governs approvals and the sandbox; only MCP access is exclusive,
  // so T3's managed servers stay out like the user's own.
  return {
    ...selection,
    config: {
      ...t3.threadConfig,
      ...codexNativeMemoryConfig(input.runtimePolicy),
      ...codexFeaturesOff(CODEX_GRANT_ONLY_FEATURES),
      ...threadEnvironment,
      ...disabledSkills,
      mcp_servers: { ...userServersOff, ...granted, ...t3Servers },
    },
  };
}
