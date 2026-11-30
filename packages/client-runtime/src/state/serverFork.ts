import {
  type BotAttentionInput,
  type BotAttentionView,
  type BotContinuationHistory,
  type BotContinuationReadInput,
  type BotContinuationScope,
  type BotContinuationView,
  type BotFailureDiagnosisView,
  type BotHomeCheckView,
  type BotId,
  type BotMaintenanceView,
  type BotSummary,
  type BotTaskResult,
  type BotTaskResultInput,
  type BotTaskSummary,
  type BotWorktreePool,
  type BotWorktreePoolInput,
  type EnvironmentId,
  type McpConnectionListResult,
  type ServerConfig,
  mayBeBotWorkThreadId,
  ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { botOfWorkThread, isBotHomeActive } from "../bots.ts";
import type * as EnvironmentRegistry from "../connection/registry.ts";
import type * as Persistence from "../platform/persistence.ts";
import {
  type AtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/**
 * A work thread's task restriction: "none" for No changes, null for none, and "unknown" until
 * its task loads, which must not be shown as unrestricted.
 */
export type WorkThreadChanges = "none" | "unknown" | null;

/**
 * A Bot work thread's standing-watch outcome as its task reports it, "unknown" until the task
 * loads, and null for a thread that is no unattended watch run.
 */
export type WorkThreadWatch = NonNullable<BotTaskSummary["watch"]> | "unknown" | null;

/** The fork's Bot and MCP connection atoms, spread into `createServerEnvironmentAtoms`. */
export function createServerForkAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry.EnvironmentRegistry | Persistence.EnvironmentCacheStore | R,
    E
  >,
  {
    configValueAtom,
    settingsValueAtom,
    configScheduler,
    configConcurrency,
  }: {
    readonly configValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
    readonly settingsValueAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<ServerConfig["settings"] | null>;
    readonly configScheduler: AtomCommandScheduler;
    readonly configConcurrency: {
      readonly mode: "serial";
      readonly key: (input: { readonly environmentId: string }) => string;
    };
  },
) {
  const botsLive = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:server:bots:live",
    tag: WS_METHODS.botsSubscribe,
  });
  /** Bot summaries of the environments in the JSON key, archived ones included; one subscription each. */
  const botsAcrossEnvironmentsFamily = Atom.family((environmentIdsJson: string) =>
    Atom.make((get) =>
      (JSON.parse(environmentIdsJson) as EnvironmentId[]).flatMap((environmentId) =>
        (
          AsyncResult.getOrElse(get(botsLive({ environmentId, input: {} })), () => null)?.bots ?? []
        ).map((bot) => ({ environmentId, bot })),
      ),
    ).pipe(Atom.withLabel(`environment-data:server:bots:across:${environmentIdsJson}`)),
  );
  const botTasksLive = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:server:bots:tasks:live",
    tag: WS_METHODS.botsSubscribeTasks,
  });
  const botTaskResultQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:bots:task-result",
    tag: WS_METHODS.botsGetTaskResult,
    staleTimeMs: 0,
    idleTtlMs: 0,
  });
  const botTaskResultFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, BotTaskResultInput];
    const query = botTaskResultQuery({ environmentId, input });
    return Atom.readable(
      (get): AsyncResult.AsyncResult<BotTaskResult | null, unknown> => {
        const config = get(configValueAtom(environmentId));
        if (config === null) return AsyncResult.initial(true);
        if (config.environment.capabilities.botTaskResults !== true)
          return AsyncResult.success(null);
        return get(query);
      },
      (refresh) => refresh(query),
    ).pipe(Atom.withLabel(`environment-data:server:bots:task-result-view:${key}`));
  });
  const botContinuationActiveFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, BotContinuationScope];
    return Atom.make((get) => {
      const result = get(botsLive({ environmentId, input: {} }));
      const list = AsyncResult.getOrElse(result, () => null);
      if (list === null) return null;
      const bot = list.bots.find((entry) => entry.id === input.botId);
      return bot !== undefined && isBotHomeActive(bot, input.projectId);
    });
  });
  /**
   * The Bot's model and archive state as its live summary reports them; a detail's capabilities
   * and an open editor's read-only state follow from them.
   */
  const botDetailSignalFamily = Atom.family((key: string) => {
    const [environmentId, botId] = JSON.parse(key) as [EnvironmentId, BotId];
    return Atom.make((get) => {
      const list = AsyncResult.getOrElse(get(botsLive({ environmentId, input: {} })), () => null);
      const bot = list?.bots.find((entry) => entry.id === botId);
      return bot === undefined ? null : JSON.stringify([bot.modelSelection, bot.archivedAt]);
    });
  });
  /** Write availability and the newest saved revision, so open notes follow a save elsewhere. */
  const botNotesSignalFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, BotContinuationScope];
    return Atom.make((get) => {
      const active = get(botContinuationActiveFamily(key));
      const list = AsyncResult.getOrElse(get(botsLive({ environmentId, input: {} })), () => null);
      const bot = list?.bots.find((entry) => entry.id === input.botId);
      const home =
        bot?.projects.find((entry) => entry.projectId === input.projectId) ??
        (bot?.home?.projectId === input.projectId ? bot.home : undefined);
      return JSON.stringify([active, home?.notesRevision ?? null]);
    });
  });
  const botContinuationQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:bots:botContinuation",
    tag: WS_METHODS.botsGetContinuation,
    staleTimeMs: 0,
    idleTtlMs: 0,
    refreshTrigger: (target) =>
      botNotesSignalFamily(JSON.stringify([target.environmentId, target.input])),
  });
  const botContinuationFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, BotContinuationReadInput];
    const query = botContinuationQuery({ environmentId, input });
    return Atom.readable(
      (get): AsyncResult.AsyncResult<BotContinuationView | null, unknown> => {
        const config = get(configValueAtom(environmentId));
        if (config === null) return AsyncResult.initial(true);
        if (config.environment.capabilities.botContinuation !== true)
          return AsyncResult.success(null);
        const active = get(botContinuationActiveFamily(key));
        const result = get(query);
        return active === false
          ? AsyncResult.map(result, (view) => (view.writable ? { ...view, writable: false } : view))
          : result;
      },
      (refresh) => refresh(query),
    );
  });
  const botContinuationHistoryQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:bots:botContinuationHistory",
    tag: WS_METHODS.botsListContinuationRevisions,
    staleTimeMs: 0,
    idleTtlMs: 0,
    refreshTrigger: (target) =>
      botNotesSignalFamily(JSON.stringify([target.environmentId, target.input])),
  });
  const botContinuationHistoryFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, BotContinuationScope];
    const query = botContinuationHistoryQuery({ environmentId, input });
    return Atom.readable(
      (get): AsyncResult.AsyncResult<BotContinuationHistory | null, unknown> => {
        const config = get(configValueAtom(environmentId));
        if (config === null) return AsyncResult.initial(true);
        if (config.environment.capabilities.botContinuation !== true)
          return AsyncResult.success(null);
        return get(query);
      },
      (refresh) => refresh(query),
    );
  });
  // A maintenance pass can save a new note revision. Unread views stay lazy.
  const refreshBotNotes = (
    {
      environmentId,
      input,
    }: { readonly environmentId: EnvironmentId; readonly input: BotContinuationScope },
    registry: AtomRegistry.AtomRegistry,
  ) => {
    const key = JSON.stringify([environmentId, { botId: input.botId, projectId: input.projectId }]);
    return Effect.sync(() => {
      registry.refresh(botContinuationFamily(key));
      registry.refresh(botContinuationHistoryFamily(key));
    });
  };
  // Each saved edit advances a revision in the settings snapshot, from this client or another.
  const mcpConnectionRevisionsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const settings = get(settingsValueAtom(environmentId));
      return JSON.stringify([
        settings?.macCalendar.revision,
        Object.entries(settings?.mcpConnections ?? {}).map(([id, definition]) => [
          id,
          definition.revision,
        ]),
      ]);
    }).pipe(Atom.withLabel(`environment-data:server:mcp-connections:revisions:${environmentId}`)),
  );
  // Listing reads no secret provider on the server, so following every revision is cheap.
  const mcpConnectionsQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:mcp-connections",
    tag: WS_METHODS.mcpConnectionsList,
    staleTimeMs: 0,
    idleTtlMs: 0,
    refreshTrigger: (target) => mcpConnectionRevisionsAtom(target.environmentId),
  });
  const mcpConnectionsFamily = Atom.family((environmentId: EnvironmentId) => {
    const query = mcpConnectionsQuery({ environmentId, input: {} });
    return Atom.readable(
      (get): AsyncResult.AsyncResult<McpConnectionListResult | null, unknown> => {
        const config = get(configValueAtom(environmentId));
        if (config === null) return AsyncResult.initial(true);
        if (config.environment.capabilities.mcpConnections !== true)
          return AsyncResult.success(null);
        return get(query);
      },
      (refresh) => refresh(query),
    ).pipe(Atom.withLabel(`environment-data:server:mcp-connections:view:${environmentId}`));
  });
  const refreshMcpConnections = (
    target: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
  ) => Effect.sync(() => registry.refresh(mcpConnectionsFamily(target.environmentId)));

  const botMaintenanceQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:bots:botMaintenance",
    tag: WS_METHODS.botsGetMaintenance,
    staleTimeMs: 0,
    idleTtlMs: 0,
    refreshTrigger: (target) =>
      botContinuationActiveFamily(JSON.stringify([target.environmentId, target.input])),
  });
  const botMaintenanceFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, BotContinuationScope];
    const query = botMaintenanceQuery({ environmentId, input });
    return Atom.readable(
      (get): AsyncResult.AsyncResult<BotMaintenanceView | null, unknown> => {
        const config = get(configValueAtom(environmentId));
        if (config === null) return AsyncResult.initial(true);
        if (config.environment.capabilities.botMaintenance !== true)
          return AsyncResult.success(null);
        return get(query);
      },
      (refresh) => refresh(query),
    );
  });
  const botHomeCheckQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:bots:botHomeCheck",
    tag: WS_METHODS.botsGetHomeCheck,
    staleTimeMs: 0,
    idleTtlMs: 0,
    refreshTrigger: (target) =>
      botContinuationActiveFamily(JSON.stringify([target.environmentId, target.input])),
  });
  const botHomeCheckFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, BotContinuationScope];
    const query = botHomeCheckQuery({ environmentId, input });
    return Atom.readable(
      (get): AsyncResult.AsyncResult<BotHomeCheckView | null, unknown> => {
        const config = get(configValueAtom(environmentId));
        if (config === null) return AsyncResult.initial(true);
        if (config.environment.capabilities.botHomeCheck !== true) return AsyncResult.success(null);
        return get(query);
      },
      (refresh) => refresh(query),
    );
  });
  // The live list carries each Bot's alert counts, so an open view follows a send, hold or digest.
  const botAlertCountsFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, BotAttentionInput];
    return Atom.make((get) => {
      const list = AsyncResult.getOrElse(get(botsLive({ environmentId, input: {} })), () => null);
      const alerts = list?.bots.find((bot) => bot.id === input.botId)?.alerts;
      return alerts === undefined ? null : `${alerts.sentToday}:${alerts.held}`;
    });
  });
  const botAttentionQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:bots:botAttention",
    tag: WS_METHODS.botsGetAttention,
    staleTimeMs: 0,
    idleTtlMs: 0,
    refreshTrigger: (target) =>
      botAlertCountsFamily(JSON.stringify([target.environmentId, target.input])),
  });
  const botAttentionFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, BotAttentionInput];
    const query = botAttentionQuery({ environmentId, input });
    return Atom.readable(
      (get): AsyncResult.AsyncResult<BotAttentionView | null, unknown> => {
        const config = get(configValueAtom(environmentId));
        if (config === null) return AsyncResult.initial(true);
        if (config.environment.capabilities.botAttention !== true) return AsyncResult.success(null);
        return get(query);
      },
      (refresh) => refresh(query),
    );
  });
  const botFailureDiagnosisQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:bots:botFailureDiagnosis",
    tag: WS_METHODS.botsGetFailureDiagnosis,
    staleTimeMs: 0,
    idleTtlMs: 0,
  });
  const botFailureDiagnosisFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, BotContinuationScope];
    const query = botFailureDiagnosisQuery({ environmentId, input });
    return Atom.readable(
      (get): AsyncResult.AsyncResult<BotFailureDiagnosisView | null, unknown> => {
        const config = get(configValueAtom(environmentId));
        if (config === null) return AsyncResult.initial(true);
        if (config.environment.capabilities.botFailureDiagnosis !== true)
          return AsyncResult.success(null);
        return get(query);
      },
      (refresh) => refresh(query),
    );
  });
  /** Changes when a task with a worktree starts or ends, which takes or frees one. */
  const botWorktreeTasksSignalFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, BotWorktreePoolInput];
    return Atom.make((get) => {
      const tasks = AsyncResult.getOrElse(
        get(botTasksLive({ environmentId, input: { projectId: input.projectId } })),
        () => null,
      );
      return tasks === null
        ? null
        : tasks.tasks
            .filter((task) => task.branch !== undefined)
            .map((task) => `${task.id}:${task.status}`)
            .join(",");
    });
  });
  const botWorktreePoolQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:bots:worktreePool",
    tag: WS_METHODS.botsGetWorktreePool,
    staleTimeMs: 0,
    idleTtlMs: 0,
    refreshTrigger: (target) =>
      botWorktreeTasksSignalFamily(JSON.stringify([target.environmentId, target.input])),
  });
  const botWorktreePoolFamily = Atom.family((key: string) => {
    const [environmentId, input] = JSON.parse(key) as [EnvironmentId, BotWorktreePoolInput];
    const query = botWorktreePoolQuery({ environmentId, input });
    return Atom.readable(
      (get): AsyncResult.AsyncResult<BotWorktreePool | null, unknown> => {
        const config = get(configValueAtom(environmentId));
        if (config === null) return AsyncResult.initial(true);
        if (config.environment.capabilities.botWorktreePool !== true)
          return AsyncResult.success(null);
        return get(query);
      },
      (refresh) => refresh(query),
    );
  });
  const workThreadBotFamily = Atom.family((key: string) => {
    const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, string];
    return Atom.make((get): BotSummary | null => {
      if (!mayBeBotWorkThreadId(threadId)) return null;
      if (get(configValueAtom(environmentId))?.environment.capabilities.bots !== true) return null;
      const bots = AsyncResult.getOrElse(get(botsLive({ environmentId, input: {} })), () => null);
      const tasks = AsyncResult.getOrElse(
        get(botTasksLive({ environmentId, input: { workThreadId: ThreadId.make(threadId) } })),
        () => null,
      );
      return bots === null || tasks === null
        ? null
        : botOfWorkThread(bots.bots, tasks.tasks, threadId);
    }).pipe(Atom.withLabel(`environment-data:server:bots:work-thread:${key}`));
  });

  // Reads only the admitted task, so an archived Bot or detached project keeps the restriction.
  const workThreadChangesFamily = Atom.family((key: string) => {
    const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, string];
    return Atom.make((get): WorkThreadChanges => {
      if (!mayBeBotWorkThreadId(threadId)) return null;
      const config = get(configValueAtom(environmentId));
      if (config === null) return "unknown";
      if (config.environment.capabilities.bots !== true) return null;
      const tasks = AsyncResult.value(
        get(botTasksLive({ environmentId, input: { workThreadId: ThreadId.make(threadId) } })),
      );
      if (Option.isNone(tasks)) return "unknown";
      return tasks.value.tasks.some((task) => task.changes === "none") ? "none" : null;
    }).pipe(Atom.withLabel(`environment-data:server:bots:work-thread-changes:${key}`));
  });

  const workThreadWatchFamily = Atom.family((key: string) => {
    const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, string];
    return Atom.make((get): WorkThreadWatch => {
      if (!mayBeBotWorkThreadId(threadId)) return null;
      if (get(configValueAtom(environmentId))?.environment.capabilities.bots !== true) return null;
      const result = get(
        botTasksLive({ environmentId, input: { workThreadId: ThreadId.make(threadId) } }),
      );
      const tasks = AsyncResult.value(result);
      if (Option.isNone(tasks)) return AsyncResult.isFailure(result) ? null : "unknown";
      return tasks.value.tasks[0]?.watch ?? null;
    }).pipe(Atom.withLabel(`environment-data:server:bots:work-thread-watch:${key}`));
  });

  return {
    /** Whether a Bot work thread's finished run may be announced yet. */
    workThreadWatch: (thread: { readonly environmentId: EnvironmentId; readonly id: string }) =>
      workThreadWatchFamily(JSON.stringify([thread.environmentId, thread.id])),
    workThreadBot: (thread: { readonly environmentId: EnvironmentId; readonly id: string }) =>
      workThreadBotFamily(JSON.stringify([thread.environmentId, thread.id])),
    /** "none" while the thread runs a No changes routine task; its mode cannot lift that. */
    workThreadChanges: (thread: { readonly environmentId: EnvironmentId; readonly id: string }) =>
      workThreadChangesFamily(JSON.stringify([thread.environmentId, thread.id])),
    // Summaries only; instructions and guidance load per Bot through botDetail.
    botsLive,
    botsAcrossEnvironments: (environmentIds: ReadonlyArray<EnvironmentId>) =>
      botsAcrossEnvironmentsFamily(JSON.stringify(environmentIds)),
    // The 50 newest tasks for the filter; statuses update as their work threads run.
    botTasksLive,
    // One Home's learning notices; only an open Home subscribes, so learning text stays there.
    botLearningNoticesLive: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:bots:learning-notices:live",
      tag: WS_METHODS.botsSubscribeLearningNotices,
      idleTtlMs: 0,
    }),
    botTaskResult: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: BotTaskResultInput;
    }) => botTaskResultFamily(JSON.stringify([target.environmentId, target.input])),
    botContinuation: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: BotContinuationReadInput;
    }) => botContinuationFamily(JSON.stringify([target.environmentId, target.input])),
    botContinuationHistory: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: BotContinuationScope;
    }) => botContinuationHistoryFamily(JSON.stringify([target.environmentId, target.input])),
    /** Safe statuses only; `null` when the server has no catalog. Definitions come from settings. */
    mcpConnections: mcpConnectionsFamily,
    createMcpConnection: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-connections:create",
      tag: WS_METHODS.mcpConnectionsCreate,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      onSuccess: refreshMcpConnections,
    }),
    updateMcpConnection: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-connections:update",
      tag: WS_METHODS.mcpConnectionsUpdate,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      onSuccess: refreshMcpConnections,
    }),
    removeMcpConnection: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-connections:remove",
      tag: WS_METHODS.mcpConnectionsRemove,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      onSuccess: refreshMcpConnections,
    }),
    // Off the config lane: a secret provider may wait for an unlock.
    refreshMcpConnections: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-connections:refresh",
      tag: WS_METHODS.mcpConnectionsRefresh,
      onSuccess: refreshMcpConnections,
    }),
    mcpConnectionOAuthState: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:mcp-connections:oauth-state",
      tag: WS_METHODS.mcpConnectionsOAuthSubscribe,
      idleTtlMs: 0,
    }),
    startMcpConnectionOAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-connections:oauth-start",
      tag: WS_METHODS.mcpConnectionsOAuthStart,
    }),
    completeMcpConnectionOAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-connections:oauth-complete",
      tag: WS_METHODS.mcpConnectionsOAuthComplete,
    }),
    cancelMcpConnectionOAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-connections:oauth-cancel",
      tag: WS_METHODS.mcpConnectionsOAuthCancel,
    }),
    disconnectMcpConnectionOAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-connections:oauth-disconnect",
      tag: WS_METHODS.mcpConnectionsOAuthDisconnect,
    }),
    // Calendar (this Mac): each launches the helper, so they run only when asked.
    inspectMacCalendar: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-connections:calendar-inspect",
      tag: WS_METHODS.mcpConnectionsCalendarInspect,
    }),
    setupMacCalendar: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-connections:calendar-setup",
      tag: WS_METHODS.mcpConnectionsCalendarSetup,
    }),
    updateMacCalendar: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-connections:calendar-update",
      tag: WS_METHODS.mcpConnectionsCalendarUpdate,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      onSuccess: refreshMcpConnections,
    }),
    botMaintenance: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: BotContinuationScope;
    }) => botMaintenanceFamily(JSON.stringify([target.environmentId, target.input])),
    botHomeCheck: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: BotContinuationScope;
    }) => botHomeCheckFamily(JSON.stringify([target.environmentId, target.input])),
    botAttention: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: BotAttentionInput;
    }) => botAttentionFamily(JSON.stringify([target.environmentId, target.input])),
    botFailureDiagnosis: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: BotContinuationScope;
    }) => botFailureDiagnosisFamily(JSON.stringify([target.environmentId, target.input])),
    /** Null when the server keeps no worktrees for Bot tasks. */
    botWorktreePool: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: BotWorktreePoolInput;
    }) => botWorktreePoolFamily(JSON.stringify([target.environmentId, target.input])),
    botDetail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:bots:detail",
      tag: WS_METHODS.botsGet,
      // Agents edit Bots too, so an editor that opens must not start from a cached copy.
      staleTimeMs: 0,
      // A model switched or an archive on another client changes what an open form offers.
      refreshTrigger: ({ environmentId, input }) =>
        botDetailSignalFamily(JSON.stringify([environmentId, input.botId])),
    }),
    createBot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:create",
      tag: WS_METHODS.botsCreate,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    updateBot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:update",
      tag: WS_METHODS.botsUpdate,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    setBotArchived: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:set-archived",
      tag: WS_METHODS.botsSetArchived,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    setBotMcpGrants: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:set-mcp-grants",
      tag: WS_METHODS.botsSetMcpGrants,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    attachBotProject: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:attach-project",
      tag: WS_METHODS.botsAttachProject,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    updateBotProjectContext: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:update-project-context",
      tag: WS_METHODS.botsUpdateProjectContext,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    detachBotProject: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:detach-project",
      tag: WS_METHODS.botsDetachProject,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    /** Opens or restores the Bot's own Home; with `access`, also sets its access. */
    openBotHome: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:open-home",
      tag: WS_METHODS.botsOpenHome,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    removeBotHome: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:remove-home",
      tag: WS_METHODS.botsRemoveHome,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    // Off the config lane: starting a task launches a thread.
    startBotTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:start-task",
      tag: WS_METHODS.botsStartTask,
    }),
    cancelBotTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:cancel-task",
      tag: WS_METHODS.botsCancelTask,
    }),
    // Off the config lane: removing worktrees can take a while.
    clearBotWorktreePool: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:clear-worktree-pool",
      tag: WS_METHODS.botsClearWorktreePool,
    }),
    saveBotContinuation: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:save-continuation",
      tag: WS_METHODS.botsSaveContinuation,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    configureBotMaintenance: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:configure-maintenance",
      tag: WS_METHODS.botsConfigureMaintenance,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    // Off the config lane: it answers when the whole pass ends, which can take minutes.
    runBotMaintenance: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:run-maintenance",
      tag: WS_METHODS.botsRunMaintenance,
      onSuccess: refreshBotNotes,
    }),
    configureBotHomeCheck: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:configure-home-check",
      tag: WS_METHODS.botsConfigureHomeCheck,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    configureBotAttention: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:configure-attention",
      tag: WS_METHODS.botsConfigureAttention,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    configureBotFailureDiagnosis: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:configure-failure-diagnosis",
      tag: WS_METHODS.botsConfigureFailureDiagnosis,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    recordBotLearning: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:record-learning",
      tag: WS_METHODS.botsRecordLearning,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    decideBotLearning: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:decide-learning",
      tag: WS_METHODS.botsDecideLearning,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    retireBotLearning: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:retire-learning",
      tag: WS_METHODS.botsRetireLearning,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    decideBotLearningSuggestion: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:decide-learning-suggestion",
      tag: WS_METHODS.botsDecideLearningSuggestion,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    restoreBotLearning: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bots:restore-learning",
      tag: WS_METHODS.botsRestoreLearning,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
  };
}
