import {
  isOrchestrationV2WorkActive,
  ProviderDriverKind,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderRef,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Subagent,
  type ProviderTurnId,
  type ThreadId,
} from "@t3tools/contracts";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as CodexClient from "effect-codex-app-server/client";
import type * as CodexSchema from "effect-codex-app-server/schema";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as McpConnectionDelivery from "../../mcpConnections/McpConnectionDelivery.ts";
import {
  codexMcpGrantsPlatformSupported,
  codexMcpTransport,
  codexSealPlatformSupported,
  codexSealVersionSupported,
  codexThreadSealOf,
  type CodexBotThreadParams,
  type CodexMcpTransport,
  type CodexSeal,
  type CodexThreadSeal,
} from "./codexBotThreadConfig.ts";
import { codexMcpAppLoadDecision, makeKeyedLock } from "./codexMcpAppLoad.ts";

const CODEX_PROVIDER = ProviderDriverKind.make("codex");
const codexGrantedServerName = McpConnectionDelivery.grantedServerName;

/** Codex's result text when a server refused the call's token (measured on 0.167.0 and 0.167.1). */
const CODEX_MCP_AUTH_REQUIRED = "Authentication required";

/**
 * The granted connection whose credential a failed call shows refused. Codex passes the server's
 * `WWW-Authenticate` challenge in `_meta`, beside its fixed text; it starts no sign-in of its own.
 */
function refusedGrantedConnection(item: CodexSchema.V2ItemCompletedNotification__ThreadItem) {
  if (item.type !== "mcpToolCall" || item.status !== "failed" || item.result == null) {
    return undefined;
  }
  const meta = item.result._meta;
  const challenged =
    typeof meta === "object" &&
    meta !== null &&
    !Array.isArray(meta) &&
    "mcp/www_authenticate" in meta;
  const authRequired = item.result.content.some(
    (content) =>
      typeof content === "object" &&
      content !== null &&
      !Array.isArray(content) &&
      "text" in content &&
      content.text === CODEX_MCP_AUTH_REQUIRED,
  );
  return challenged || authRequired
    ? McpConnectionDelivery.grantedConnectionOf(item.server)
    : undefined;
}

/**
 * What a native thread was loaded with. `mcp` is the identity of its granted MCP connections and of
 * whether the user's own servers stay on beside them, or null where only the user's own MCP servers
 * apply. It derives from credentials: memory only, never logged.
 */
interface CodexThreadLoad {
  readonly seal: CodexThreadSeal;
  readonly mcp: string | null;
}
const ORDINARY_LOAD: CodexThreadLoad = { seal: "ordinary", mcp: null };
const isOrdinaryLoad = (load: CodexThreadLoad) => load.seal === "ordinary" && load.mcp === null;
const sameLoad = (a: CodexThreadLoad, b: CodexThreadLoad) => a.seal === b.seal && a.mcp === b.mcp;
/** A failed root turn's status when a sealed child it started could not be stopped. */
export const CODEX_SEALED_CHILD_NOT_STOPPED = {
  status: "failed",
  failureMessage: "A subagent this turn started could not be stopped.",
} as const;

/** The parts of a Codex turn a Bot's load reads. */
interface CodexBotTurn {
  readonly input: ProviderAdapter.ProviderAdapterV2TurnInput;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly subagent: object | null;
  readonly nativeTurnId: string;
  readonly projectionThreadId: ThreadId;
  readonly projectionRunId: ProviderAdapter.ProviderAdapterV2TurnInput["runId"] | null;
  readonly providerNodeId: OrchestrationV2ExecutionNode["id"];
  readonly providerTurnId: ProviderTurnId;
}

interface CodexBotChild<Turn> {
  readonly parentContext: Turn;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly task: Pick<OrchestrationV2Subagent, "status">;
}

/** A Bot's load as checked before a thread starts, for its start params and confirmation. */
interface CodexPreparedLoad {
  readonly load: CodexThreadLoad;
  readonly granted: ReadonlyArray<McpConnectionDelivery.DeliveredMcpConnection> | undefined;
  readonly turnsOffUserServers: boolean;
  readonly cwd: string | null;
  readonly userMcpServers: Readonly<Record<string, CodexMcpTransport>>;
  /** None for an exclusive load, which gets no per-thread server overrides. */
  readonly stdioMcpServers: ReadonlyArray<string>;
  readonly params: CodexBotThreadParams;
}

export interface CodexBotLoadsOptions<
  Turn extends CodexBotTurn,
  Child extends CodexBotChild<Turn>,
  EInit,
  EStdio,
  EUnsubscribe,
> {
  readonly client: CodexClient.CodexAppServerClient["Service"];
  readonly scope: Scope.Scope;
  readonly delivery: McpConnectionDelivery.McpConnectionDelivery["Service"] | undefined;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly codexVersion: Ref.Ref<string | undefined>;
  readonly ensureInitialized: Effect.Effect<unknown, EInit>;
  readonly readStdioMcpServers: (
    cwd: string | null,
  ) => Effect.Effect<ReadonlyArray<string>, EStdio>;
  readonly settledTurns: Ref.Ref<Map<string, Turn>>;
  readonly subagentThreads: Ref.Ref<Map<string, Child>>;
  readonly interruptingNativeTurns: Ref.Ref<Set<string>>;
  readonly sessionApprovals: { readonly delete: (nativeThreadId: string) => unknown };
  readonly rootProviderThreadOf: (turn: Turn) => OrchestrationV2ProviderThread["id"];
  readonly nativeItemRef: (nativeItemId: string) => OrchestrationV2ProviderRef;
  // Defined later in the session, so each is read when called.
  readonly awaitActiveTurn: (nativeTurnId: string) => Effect.Effect<Turn | undefined>;
  readonly findActiveTurn: (nativeThreadId: string) => Effect.Effect<Turn | undefined>;
  readonly resolveItemOrdinal: (turn: Turn, nativeItemId: string) => Effect.Effect<number>;
  readonly emitProviderEvent: (
    event: ProviderAdapter.ProviderAdapterV2Event,
  ) => Effect.Effect<void>;
  readonly unsubscribeNativeThread: (
    nativeThreadId: string,
  ) => Effect.Effect<unknown, EUnsubscribe>;
}

/** The seals and grants one Codex app-server's threads are loaded with, and their checks. */
export const makeCodexBotLoads = <
  Turn extends CodexBotTurn,
  Child extends CodexBotChild<Turn>,
  EInit,
  EStdio,
  EUnsubscribe,
>(
  options: CodexBotLoadsOptions<Turn, Child, EInit, EStdio, EUnsubscribe>,
) => {
  const { client, delivery } = options;
  /**
   * What each native thread was last loaded with, written only after a load succeeds.
   * "unknown" follows a release whose load failed. A child keeps its parent's load.
   */
  const threadLoads = new Map<string, CodexThreadLoad | "unknown">();
  const sealOfThread = (nativeThreadId: string) => {
    const load = threadLoads.get(nativeThreadId);
    return load === undefined || load === "unknown" ? load : load.seal;
  };
  /**
   * The granted connections each native thread was loaded with: the accounts its turns name
   * to the model, and the labels a failed start is named by.
   */
  const grantedConnectionsByThread = new Map<
    string,
    ReadonlyArray<Pick<McpConnectionDelivery.DeliveredMcpConnection, "id" | "label">>
  >();
  /** Granted servers that failed to start before their thread had a turn to report it in. */
  const failedGrantedServers = new Map<string, Set<string>>();
  const rememberGrantedServers = (
    nativeThreadId: string,
    granted: ReadonlyArray<McpConnectionDelivery.DeliveredMcpConnection> | undefined,
  ) => {
    if (granted === undefined) grantedConnectionsByThread.delete(nativeThreadId);
    else
      grantedConnectionsByThread.set(
        nativeThreadId,
        granted.map(({ id, label }) => ({ id, label })),
      );
  };
  /** A sealed child turn's stop, true once its turn ended. Its root turn waits for it. */
  const sealedChildStops = new Map<
    string,
    {
      readonly rootProviderThreadId: OrchestrationV2ProviderThread["id"];
      readonly stopped: Deferred.Deferred<boolean>;
    }
  >();
  const withMcpAppLoadLock = makeKeyedLock();
  const sealLocks = new Map<string, Semaphore.Semaphore>();
  const withSealLock = <A, E, R>(nativeThreadId: string, effect: Effect.Effect<A, E, R>) => {
    let lock = sealLocks.get(nativeThreadId);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      sealLocks.set(nativeThreadId, lock);
    }
    return lock.withPermit(effect);
  };
  const refuseSeal = (
    seal: CodexSeal,
    reason: ProviderAdapter.ProviderAdapterSealRefusedError["reason"],
    cause?: unknown,
  ) =>
    new ProviderAdapter.ProviderAdapterSealRefusedError({
      driver: CODEX_PROVIDER,
      seal,
      reason,
      ...(cause === undefined ? {} : { cause }),
    });
  /** Declines a server request whose thread or originating run is sealed. */
  const isSealedRequest = Effect.fnUntraced(function* (
    nativeThreadId: string,
    nativeTurnId: string | null | undefined,
  ) {
    const seal = sealOfThread(nativeThreadId);
    if (seal !== undefined && seal !== "ordinary") return true;
    if (nativeTurnId == null) return false;
    const context =
      (yield* Ref.get(options.settledTurns)).get(nativeTurnId) ??
      (yield* options.awaitActiveTurn(nativeTurnId));
    return codexThreadSealOf(context?.input.runtimePolicy) !== "ordinary";
  });
  /** What a seal needs before any thread loads with it: a supported version and platform. */
  const refuseUnmeasuredSeal = Effect.fn("CodexAdapterV2.refuseUnmeasuredSeal")(function* (
    seal: CodexSeal,
    mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
  ) {
    if (seal === "t3BotOnly" && mcpSession === undefined)
      return yield* refuseSeal(seal, "unavailable");
    if (!codexSealPlatformSupported(yield* HostProcess.Platform))
      return yield* refuseSeal(seal, "platform");
    if (!codexSealVersionSupported(yield* Ref.get(options.codexVersion)))
      return yield* refuseSeal(seal, "version");
  });
  const refuseMcp = (reason: ProviderAdapter.ProviderAdapterMcpConnectionsRefusedError["reason"]) =>
    new ProviderAdapter.ProviderAdapterMcpConnectionsRefusedError({
      driver: CODEX_PROVIDER,
      reason,
    });
  /** Refused in the words of the seal when there is one, else of the grants. */
  const refuseLoad = (load: CodexThreadLoad, cause?: unknown) =>
    load.seal !== "ordinary" ? refuseSeal(load.seal, "seal", cause) : refuseMcp("load");
  /**
   * Codex keeps a finished child loaded for messages, and a message after a seal or grant
   * change would wake it with its old config. Archived, it is not found; `resume_agent`
   * reopens it under its caller's current config (measured on 0.166.0). A live child keeps
   * acting with the config it started with, so the change waits for it.
   */
  const releaseChildren = Effect.fn("CodexAdapterV2.releaseChildren")(function* (
    providerThread: OrchestrationV2ProviderThread,
    next: CodexThreadLoad,
  ) {
    const children = [...(yield* Ref.get(options.subagentThreads)).values()].filter(
      (subagent) => options.rootProviderThreadOf(subagent.parentContext) === providerThread.id,
    );
    if (children.some((subagent) => isOrchestrationV2WorkActive(subagent.task.status)))
      return yield* next.seal !== "ordinary"
        ? refuseSeal(next.seal, "children")
        : refuseMcp("children");
    if (children.length === 0) return;
    const loaded = yield* client
      .request("thread/loaded/list", {})
      .pipe(Effect.mapError((cause) => refuseLoad(next, cause)));
    for (const subagent of children) {
      const nativeThreadId = subagent.providerThread.nativeThreadRef?.nativeId;
      if (nativeThreadId == null) continue;
      if (loaded.data.includes(nativeThreadId)) {
        yield* client
          .request("thread/archive", { threadId: nativeThreadId })
          .pipe(Effect.mapError((cause) => refuseLoad(next, cause)));
      }
      if (!isOrdinaryLoad(next)) threadLoads.set(nativeThreadId, next);
    }
  });
  const prepareSeal = Effect.fn("CodexAdapterV2.prepareSeal")(function* (
    seal: CodexSeal,
    providerThread: OrchestrationV2ProviderThread,
    mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
  ) {
    yield* refuseUnmeasuredSeal(seal, mcpSession);
    yield* releaseChildren(providerThread, { seal, mcp: null });
  });
  /**
   * The load a policy asks for. A grant load resolves its connections now, after the same
   * version and platform gate as a seal; nothing native runs before that succeeds.
   */
  const resolveLoad = Effect.fn("CodexAdapterV2.resolveLoad")(function* (
    policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy | undefined,
  ) {
    const seal = codexThreadSealOf(policy);
    const ids = policy?.mcpConnections;
    if (ids === undefined)
      return {
        load: { seal, mcp: null },
        granted: undefined,
        turnsOffUserServers: seal !== "ordinary",
      };
    if (delivery === undefined) return yield* refuseMcp("unavailable");
    if (!codexMcpGrantsPlatformSupported(yield* HostProcess.Platform))
      return yield* refuseMcp("platform");
    if (!codexSealVersionSupported(yield* Ref.get(options.codexVersion)))
      return yield* refuseMcp("version");
    const delivered = yield* delivery
      .resolve(ids, policy?.macCalendarWrite === true)
      .pipe(
        Effect.mapError((error) => McpConnectionDelivery.deliveryRefusal(CODEX_PROVIDER, error)),
      );
    // The switch is part of the identity, so turning it either way reloads the thread.
    const keepsUserServers = seal === "ordinary" && policy?.userMcpServers === "enabled";
    return {
      load: {
        seal,
        mcp: keepsUserServers ? `${delivered.identity}+user-servers` : delivered.identity,
      },
      granted: delivered.connections,
      turnsOffUserServers: !keepsUserServers,
    };
  });
  /** A turn runs only on a thread loaded with exactly its run's seal and grants. */
  const requireLoadedSeal = Effect.fn("CodexAdapterV2.requireLoadedSeal")(function* (
    turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
  ) {
    const nativeThreadId = turnInput.providerThread.nativeThreadRef?.nativeId;
    // A load in flight, such as an MCP App request's, is unknown until its check passes.
    const loaded =
      nativeThreadId == null
        ? undefined
        : yield* withSealLock(
            nativeThreadId,
            Effect.sync(() => threadLoads.get(nativeThreadId)),
          );
    const loadedSeal = loaded === undefined || loaded === "unknown" ? loaded : loaded.seal;
    const seal = codexThreadSealOf(turnInput.runtimePolicy);
    // An ordinary turn is refused in the words of the seal its thread is held in.
    const held =
      seal !== "ordinary"
        ? seal
        : loadedSeal === "readOnly" || loadedSeal === "readOnlyT3Bot"
          ? loadedSeal
          : "t3BotOnly";
    if ((loadedSeal ?? "ordinary") !== seal) return yield* refuseSeal(held, "seal");
    const loadedMcp = loaded === undefined || loaded === "unknown" ? null : loaded.mcp;
    const wanted =
      turnInput.runtimePolicy?.mcpConnections === undefined
        ? null
        : (yield* resolveLoad(turnInput.runtimePolicy)).load.mcp;
    if (loadedMcp !== wanted) return yield* refuseMcp("load");
  });
  const readUserMcpServers = (load: CodexThreadLoad, cwd: string | null) =>
    client.request("config/read", { includeLayers: false, cwd }).pipe(
      Effect.map((response): Record<string, CodexMcpTransport> => {
        const servers: unknown = response.config["mcp_servers"];
        return typeof servers === "object" && servers !== null
          ? Object.fromEntries(
              Object.entries(servers)
                .filter(([name]) => name !== "t3-code")
                .map(([name, server]) => [name, codexMcpTransport(server)]),
            )
          : {};
      }),
      Effect.mapError((cause) => refuseLoad(load, cause)),
    );
  /** The user's servers, which an exclusive load turns off, or expects where a Bot keeps them. */
  const readExclusiveLoadUserMcpServers = (load: CodexThreadLoad, cwd: string | null) =>
    isOrdinaryLoad(load)
      ? Effect.succeed<Readonly<Record<string, CodexMcpTransport>>>({})
      : readUserMcpServers(load, cwd);
  /**
   * A server added to the user's config between the read and the load is loaded but not
   * turned off. Reading again after the load finds it, and the thread is released before
   * any turn can call it.
   */
  const requireUnchangedUserMcpServers = Effect.fn("CodexAdapterV2.requireUnchangedUserMcpServers")(
    function* (
      load: CodexThreadLoad,
      nativeThreadId: string,
      cwd: string | null,
      turnedOff: Readonly<Record<string, CodexMcpTransport>>,
    ) {
      const current = yield* readUserMcpServers(load, cwd);
      if (Object.keys(current).every((name) => Object.hasOwn(turnedOff, name))) return;
      yield* options
        .unsubscribeNativeThread(nativeThreadId)
        .pipe(Effect.mapError((cause) => refuseLoad(load, cause)));
      return yield* refuseLoad(load);
    },
    (effect, _load, nativeThreadId) =>
      effect.pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            threadLoads.set(nativeThreadId, "unknown");
            options.sessionApprovals.delete(nativeThreadId);
          }),
        ),
      ),
  );
  /**
   * A Bot's load, confirmed against what Codex reports the thread has. A disabled server is
   * off, and one listed without a runtime status was added to the config after the load and
   * is not in the thread (measured on 0.166.0 and 0.172.0). Anything else, even a granted
   * server still starting or one Codex starts lazily, is in it.
   */
  const requireOnlyExpectedMcpServers = Effect.fn("CodexAdapterV2.requireOnlyExpectedMcpServers")(
    function* (load: CodexThreadLoad, nativeThreadId: string, expected: ReadonlySet<string>) {
      let cursor: string | null | undefined;
      do {
        const page = yield* client
          .request("mcpServerStatus/list", {
            threadId: nativeThreadId,
            detail: "toolsAndAuthOnly",
            ...(cursor == null ? {} : { cursor }),
          })
          .pipe(Effect.mapError((cause) => refuseLoad(load, cause)));
        const unexpected = page.data.find(
          (server) =>
            server.runtimeStatus != null &&
            server.runtimeStatus !== "disabled" &&
            !expected.has(server.name),
        );
        if (unexpected !== undefined) {
          yield* options
            .unsubscribeNativeThread(nativeThreadId)
            .pipe(Effect.mapError((cause) => refuseLoad(load, cause)));
          return yield* new ProviderAdapter.ProviderAdapterMcpConnectionsRefusedError({
            driver: CODEX_PROVIDER,
            reason: "unexpected",
            serverName: unexpected.name,
          });
        }
        cursor = page.nextCursor;
      } while (cursor != null);
    },
    (effect, _load, nativeThreadId) =>
      effect.pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            threadLoads.set(nativeThreadId, "unknown");
            options.sessionApprovals.delete(nativeThreadId);
          }),
        ),
      ),
  );
  /**
   * What every exclusive load checks once it is loaded: a Bot's against the servers Codex
   * reports, any other seal against the user's config read again.
   */
  const confirmLoad = (
    load: CodexThreadLoad,
    nativeThreadId: string,
    cwd: string | null,
    resolved: {
      readonly granted: ReadonlyArray<McpConnectionDelivery.DeliveredMcpConnection> | undefined;
      readonly turnsOffUserServers: boolean;
    },
    userMcpServers: Readonly<Record<string, CodexMcpTransport>>,
  ) => {
    if (resolved.granted !== undefined)
      return requireOnlyExpectedMcpServers(
        load,
        nativeThreadId,
        new Set([
          "t3-code",
          "t3-code-direct",
          ...resolved.granted.map(({ id }) => codexGrantedServerName(id)),
          ...(resolved.turnsOffUserServers ? [] : Object.keys(userMcpServers)),
        ]),
      );
    return resolved.turnsOffUserServers
      ? requireUnchangedUserMcpServers(load, nativeThreadId, cwd, userMcpServers)
      : Effect.void;
  };
  const threadParams = (
    resolved: {
      readonly granted: ReadonlyArray<McpConnectionDelivery.DeliveredMcpConnection> | undefined;
      readonly turnsOffUserServers: boolean;
    },
    userMcpServers: Readonly<Record<string, CodexMcpTransport>>,
  ): CodexBotThreadParams => ({
    userMcpServers: resolved.turnsOffUserServers ? userMcpServers : {},
    ...(resolved.granted === undefined ? {} : { grantedConnections: resolved.granted }),
  });

  /** A sealed Home run only continues an existing conversation, never a fresh one. */
  const refuseFreshHomeThread = (policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy) =>
    codexThreadSealOf(policy) === "t3BotOnly"
      ? Effect.fail(refuseSeal("t3BotOnly", "unavailable"))
      : Effect.void;

  /** A new thread's load, checked before anything native starts; `confirmStart` follows it. */
  const prepareStart = Effect.fnUntraced(function* (
    policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy | undefined,
    mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
  ) {
    const seal = codexThreadSealOf(policy);
    if (seal !== "ordinary") yield* refuseUnmeasuredSeal(seal, mcpSession);
    const resolved = yield* resolveLoad(policy);
    const cwd = policy?.cwd ?? null;
    const userMcpServers = yield* readExclusiveLoadUserMcpServers(resolved.load, cwd);
    const stdioMcpServers = isOrdinaryLoad(resolved.load)
      ? yield* options.readStdioMcpServers(cwd)
      : [];
    return {
      ...resolved,
      cwd,
      userMcpServers,
      stdioMcpServers,
      params: threadParams(resolved, userMcpServers),
    } satisfies CodexPreparedLoad;
  });
  const confirmStart = (prepared: CodexPreparedLoad, nativeThreadId: string) => {
    rememberGrantedServers(nativeThreadId, prepared.granted);
    if (!isOrdinaryLoad(prepared.load)) threadLoads.set(nativeThreadId, prepared.load);
    return confirmLoad(
      prepared.load,
      nativeThreadId,
      prepared.cwd,
      prepared,
      prepared.userMcpServers,
    );
  };

  /** Loads a stored thread with exactly the given policy's seal and grants. */
  const loadThread = <A, E, R>(
    thread: {
      readonly nativeThreadId: string;
      readonly providerThread: OrchestrationV2ProviderThread;
      readonly runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy | undefined;
      readonly mcpSession: McpProviderSession.McpProviderSessionConfig | undefined;
    },
    resume: (load: {
      readonly stdioMcpServers: ReadonlyArray<string>;
      readonly params: CodexBotThreadParams;
    }) => Effect.Effect<A, E, R>,
  ) => {
    const { nativeThreadId, providerThread, runtimePolicy } = thread;
    const seal = codexThreadSealOf(runtimePolicy);
    return withSealLock(
      nativeThreadId,
      Effect.gen(function* () {
        yield* options.ensureInitialized;
        if (seal !== "ordinary") yield* prepareSeal(seal, providerThread, thread.mcpSession);
        const resolved = yield* resolveLoad(runtimePolicy);
        const { load: wanted, granted } = resolved;
        // Codex ignores a resume's config while the thread is loaded, so a seal or grant
        // change releases it first. Unknown state is released before any exclusive load.
        const current = threadLoads.get(nativeThreadId) ?? ORDINARY_LOAD;
        if (current === "unknown" || !sameLoad(current, wanted)) {
          if (seal === "ordinary" && wanted.mcp !== null)
            yield* releaseChildren(providerThread, wanted);
          threadLoads.set(nativeThreadId, "unknown");
          options.sessionApprovals.delete(nativeThreadId);
          yield* options.unsubscribeNativeThread(nativeThreadId);
        }
        const cwd = runtimePolicy?.cwd ?? null;
        const userMcpServers = yield* readExclusiveLoadUserMcpServers(wanted, cwd);
        // An exclusive load gets none of the per-thread server overrides.
        const stdioMcpServers = isOrdinaryLoad(wanted)
          ? yield* options.readStdioMcpServers(cwd)
          : [];
        failedGrantedServers.delete(nativeThreadId);
        rememberGrantedServers(nativeThreadId, granted);
        // Unchecked until confirmed, so an interrupted load never passes for a verified one.
        if (!isOrdinaryLoad(wanted)) threadLoads.set(nativeThreadId, "unknown");
        const resumed = yield* resume({
          stdioMcpServers,
          params: threadParams(resolved, userMcpServers),
        });
        yield* confirmLoad(wanted, nativeThreadId, cwd, resolved, userMcpServers);
        threadLoads.set(nativeThreadId, wanted);
        return resumed;
      }),
    );
  };

  /** A load that must be redone before the thread's next resume, such as a removed server's. */
  const forgetLoad = (nativeThreadId: string) => {
    threadLoads.set(nativeThreadId, "unknown");
  };

  /**
   * A load still checking what Codex loaded holds the lock, and one whose check failed leaves
   * the thread loaded but unknown; neither may serve an MCP App request. Nor may a load whose
   * seal or grants the thread's policy no longer asks for. `turnActive` is read only if needed.
   */
  const requireMcpAppLoad = Effect.fnUntraced(function* <E, R>(
    nativeThreadId: string,
    policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy | undefined,
    turnActive: Effect.Effect<boolean>,
    load: Effect.Effect<unknown, E, R>,
  ) {
    const decide = Effect.gen(function* () {
      yield* withSealLock(nativeThreadId, Effect.void);
      return codexMcpAppLoadDecision(
        threadLoads.get(nativeThreadId) ?? ORDINARY_LOAD,
        policy?.mcpConnections === undefined
          ? { seal: codexThreadSealOf(policy), mcp: null }
          : (yield* resolveLoad(policy)).load,
        yield* turnActive,
      );
    });
    let decision = yield* decide;
    if (decision !== "serve")
      decision = yield* withMcpAppLoadLock(
        nativeThreadId,
        decide.pipe(Effect.tap((next) => (next === "reload" ? load : Effect.void))),
      );
    if (decision === "refuse") return yield* refuseMcp("turn");
  });

  /** From the thread's load, so an account left out of it is never named to the model. */
  const withGrantedAccounts = (
    applicationInstructions: string | undefined,
    nativeThreadId: string,
  ) => {
    const accounts = McpConnectionDelivery.grantedConnectionsInstructions(
      grantedConnectionsByThread.get(nativeThreadId) ?? [],
      "codex",
    );
    return applicationInstructions === undefined || accounts === undefined
      ? (applicationInstructions ?? accounts)
      : `${applicationInstructions}\n\n${accounts}`;
  };

  /**
   * A granted server whose process or endpoint failed leaves its tools out of the turn, which
   * otherwise runs on. The notice names the connection, never Codex's own error text.
   */
  const noticeGrantedServerFailure = Effect.fn("CodexAdapterV2.noticeGrantedServerFailure")(
    function* (context: Turn, server: string) {
      const nativeThreadId = context.providerThread.nativeThreadRef?.nativeId ?? "";
      const label = grantedConnectionsByThread
        .get(nativeThreadId)
        ?.find(({ id }) => codexGrantedServerName(id) === server)?.label;
      const message = McpConnectionDelivery.grantedServerFailureNotice(label);
      const nativeItemId = `mcp-startup-failed:${context.nativeTurnId}:${server}`;
      const now = yield* DateTime.now;
      yield* options.emitProviderEvent({
        type: "turn_item.updated",
        driver: CODEX_PROVIDER,
        turnItem: {
          id: options.idAllocator.derive.turnItemFromProviderItem({
            driver: CODEX_PROVIDER,
            nativeItemId,
          }),
          threadId: context.projectionThreadId,
          runId: context.projectionRunId,
          nodeId: context.providerNodeId,
          providerThreadId: context.providerThread.id,
          providerTurnId: context.providerTurnId,
          nativeItemRef: options.nativeItemRef(nativeItemId),
          parentItemId: null,
          ordinal: yield* options.resolveItemOrdinal(context, nativeItemId),
          type: "system_notice",
          status: "completed",
          title: message,
          message,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
        },
      });
    },
  );
  /** Reports the granted servers that failed before the turn opened. */
  const reportFailedGrantedServers = Effect.fnUntraced(function* (context: Turn) {
    const nativeThreadId = context.providerThread.nativeThreadRef?.nativeId;
    const failed = nativeThreadId == null ? undefined : failedGrantedServers.get(nativeThreadId);
    if (nativeThreadId != null && failed !== undefined) {
      failedGrantedServers.delete(nativeThreadId);
      for (const server of failed) yield* noticeGrantedServerFailure(context, server);
    }
  });
  /** Handles a granted server's startup status, and says whether the server was a granted one. */
  const grantedServerStatus = Effect.fnUntraced(function* (payload: {
    readonly threadId?: string | null | undefined;
    readonly name: string;
    readonly status: string;
  }) {
    const connectionId = McpConnectionDelivery.grantedConnectionOf(payload.name);
    if (connectionId === undefined) return false;
    const nativeThreadId = payload.threadId;
    // A start's status can arrive before its thread id is known, so the name decides.
    if (payload.status !== "failed" || nativeThreadId == null) return true;
    // A refused token fails the start too; the next load refreshes it before reloading.
    if (delivery !== undefined) {
      yield* delivery.markRefused(connectionId, "startup");
    }
    const grantedContext = yield* options.findActiveTurn(nativeThreadId);
    if (grantedContext !== undefined && grantedContext.subagent === null) {
      yield* noticeGrantedServerFailure(grantedContext, payload.name);
      return true;
    }
    const failed = failedGrantedServers.get(nativeThreadId) ?? new Set<string>();
    failedGrantedServers.set(nativeThreadId, failed.add(payload.name));
    return true;
  });
  /** Any thread on this app-server, child work included: the raw item names the server. */
  const markRefusedCall = (item: CodexSchema.V2ItemCompletedNotification__ThreadItem) => {
    const refused = refusedGrantedConnection(item);
    return refused !== undefined && delivery !== undefined
      ? delivery.markRefused(refused, "call")
      : Effect.void;
  };

  /**
   * A child keeps its originating run's seal and grants even after a later parent turn adopts
   * it. Codex gives a spawned child its parent's load (measured on 0.166.0, 0.167.0).
   */
  const inheritParentLoad = (parent: Turn, childNativeThreadId: string) => {
    const parentPolicy = parent.input.runtimePolicy;
    const parentSeal = codexThreadSealOf(parentPolicy);
    if (parentSeal === "ordinary" && parentPolicy?.mcpConnections === undefined) return;
    const parentNativeId = parent.providerThread.nativeThreadRef?.nativeId;
    const parentLoad = parentNativeId == null ? undefined : threadLoads.get(parentNativeId);
    threadLoads.set(
      childNativeThreadId,
      parentLoad === undefined || parentLoad === "unknown"
        ? parentPolicy?.mcpConnections === undefined
          ? { seal: parentSeal, mcp: null }
          : "unknown"
        : { seal: parentSeal, mcp: parentLoad.mcp },
    );
  };
  /** A resume with no config would load an unloaded sealed or granted child as ordinary. */
  const childResumable = (nativeThreadId: string) => {
    const childLoad = threadLoads.get(nativeThreadId);
    return childLoad === undefined || (childLoad !== "unknown" && isOrdinaryLoad(childLoad));
  };

  /**
   * A child of a sealed run, or one a sealed turn reaches, must not outlive its run's seal, so
   * it is stopped as it starts. Its root turn settles once that stop is confirmed.
   */
  const stopSealedChild = Effect.fnUntraced(function* (
    subagent: Child,
    nativeThreadId: string,
    nativeTurnId: string,
  ) {
    const childSeal = sealOfThread(nativeThreadId);
    const sealed =
      (childSeal !== undefined && childSeal !== "ordinary") ||
      codexThreadSealOf(subagent.parentContext.input.runtimePolicy) !== "ordinary";
    if (!sealed) return false;
    const stopped = yield* Deferred.make<boolean>();
    sealedChildStops.set(nativeTurnId, {
      rootProviderThreadId: options.rootProviderThreadOf(subagent.parentContext),
      stopped,
    });
    yield* Ref.update(options.interruptingNativeTurns, (current) =>
      new Set(current).add(nativeTurnId),
    );
    // Fork requests off the notification reader so it can read their responses.
    yield* client
      .request("turn/interrupt", { threadId: nativeThreadId, turnId: nativeTurnId })
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("orchestration-v2.codex-late-subagent-interrupt-failed", {
            nativeThreadId,
            nativeTurnId,
            cause,
          }).pipe(Effect.andThen(Deferred.succeed(stopped, false))),
        ),
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () =>
            Effect.logWarning("orchestration-v2.codex-late-subagent-interrupt-timeout", {
              nativeThreadId,
              nativeTurnId,
            }).pipe(Effect.andThen(Deferred.succeed(stopped, false))),
        }),
        Effect.forkIn(options.scope),
      );
    return true;
  });
  /**
   * A sealed child's ended turn confirms its stop. A root turn settles only once the sealed
   * children it started stopped; `finalize` learns whether all of them did.
   */
  const finalizeAfterSealedChildren = Effect.fnUntraced(function* <A, E, R>(
    context: Turn,
    nativeTurnId: string,
    finalize: (childrenStopped: boolean) => Effect.Effect<A, E, R>,
  ) {
    const childStop = sealedChildStops.get(nativeTurnId);
    if (childStop !== undefined) {
      yield* finalize(true);
      yield* Ref.update(options.interruptingNativeTurns, (current) => {
        const updated = new Set(current);
        updated.delete(nativeTurnId);
        return updated;
      });
      yield* Deferred.succeed(childStop.stopped, true);
      return;
    }
    const childStops = [...sealedChildStops].filter(
      ([, stop]) =>
        context.subagent === null && stop.rootProviderThreadId === context.providerThread.id,
    );
    if (childStops.length === 0) {
      yield* finalize(true);
      return;
    }
    // Settling releases a restricted Home to ordinary work, so it waits off the reader.
    yield* Effect.forEach(childStops, ([, stop]) => Deferred.await(stop.stopped)).pipe(
      Effect.flatMap((stopped) => {
        for (const [childTurnId] of childStops) sealedChildStops.delete(childTurnId);
        return finalize(stopped.every(Boolean));
      }),
      Effect.forkIn(options.scope),
    );
  });

  return {
    isSealedRequest,
    requireLoadedSeal,
    refuseFreshHomeThread,
    prepareStart,
    confirmStart,
    loadThread,
    forgetLoad,
    requireMcpAppLoad,
    withGrantedAccounts,
    reportFailedGrantedServers,
    grantedServerStatus,
    markRefusedCall,
    inheritParentLoad,
    childResumable,
    stopSealedChild,
    finalizeAfterSealedChildren,
  };
};
