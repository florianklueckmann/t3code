import * as Schema from "effect/Schema";

import {
  CommandId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import {
  MCP_CONNECTIONS_MAX,
  MacCalendarChoice,
  McpConnectionId,
  McpGrantLevel,
} from "./mcpConnection.ts";
import { ModelSelection, ModelSelectionInput } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

/** No colons: the server derives home thread ids from the Bot and project ids. */
export const BotId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/),
).pipe(Schema.brand("BotId"));
export type BotId = typeof BotId.Type;

export const BOT_HOME_THREAD_ID_PREFIX = "bot-home:";

/**
 * A cheap check before loading Bot data for a thread. It is not membership:
 * only a matching Bot project context proves the thread is a home conversation.
 */
export function mayBeBotHomeThreadId(threadId: string): boolean {
  return threadId.startsWith(BOT_HOME_THREAD_ID_PREFIX);
}

const BOT_HOME_PROJECT_ID_PREFIX = "bot-home-";

/**
 * The server-owned project that holds a Bot's own Home, above its attached projects. It is
 * hidden: project lists leave it out, while a lookup by id still finds it.
 */
export function botHomeProjectId(botId: BotId): ProjectId {
  return ProjectId.make(`${BOT_HOME_PROJECT_ID_PREFIX}${botId}`);
}

export function isBotHomeProjectId(projectId: string): boolean {
  return projectId.startsWith(BOT_HOME_PROJECT_ID_PREFIX);
}

export const BOT_WORK_THREAD_ID_PREFIX = "bot-work:";

/** Like `mayBeBotHomeThreadId`: only the Bot's task list proves which Bot it belongs to. */
export function mayBeBotWorkThreadId(threadId: string): boolean {
  return threadId.startsWith(BOT_WORK_THREAD_ID_PREFIX);
}

const BOT_NAME_MAX_CHARS = 80;
const BOT_INSTRUCTIONS_MAX_CHARS = 16_000;
const BOT_SOURCE_PREFERENCES_MAX = 50;

/** How learning becomes active: on its own, or only after the user adopts it. */
export const BotLearningPolicy = Schema.Literals(["automatic", "after_adoption"]);
export type BotLearningPolicy = typeof BotLearningPolicy.Type;

export const BotName = TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_NAME_MAX_CHARS));
const BotInstructions = TrimmedString.check(Schema.isMaxLength(BOT_INSTRUCTIONS_MAX_CHARS));

/**
 * A source the Bot prefers for a project. It is guidance for research and
 * answers, not an allowlist: the Bot may use other sources when these do not
 * answer the question.
 */
export const BotSourcePreference = Schema.Struct({
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  /** A path, URL or tool name, as the user wrote it. */
  location: TrimmedNonEmptyString.check(Schema.isMaxLength(2_000)),
});
export type BotSourcePreference = typeof BotSourcePreference.Type;

const BotSourcePreferences = Schema.Array(BotSourcePreference).check(
  Schema.isMaxLength(BOT_SOURCE_PREFERENCES_MAX),
);

export const BOT_APPEARANCE_COLORS = [
  "teal",
  "sky",
  "violet",
  "pink",
  "orange",
  "amber",
  "lime",
  "gray",
] as const;
export const BOT_APPEARANCE_FACES = [
  "happy",
  "sleepy",
  "wink",
  "curious",
  "joy",
  "focused",
] as const;
export const BOT_APPEARANCE_TOPPERS = ["none", "antenna", "ears", "sprout", "bow"] as const;
/** The first entry is the body every Bot had before shapes existed. */
export const BOT_APPEARANCE_SHAPES = ["rounded", "round", "square", "capsule", "squircle"] as const;
export const BOT_APPEARANCE_EYES = ["dot", "wide", "closed", "caret", "bar", "wink"] as const;
export const BOT_APPEARANCE_MOUTHS = ["smile", "soft", "open", "grin", "flat"] as const;
export const BOT_APPEARANCE_ACCESSORIES = ["none", "glasses", "headset", "visor"] as const;

/**
 * How a Bot looks in clients. Presentation only: it never reaches the model.
 * `eyes` and `mouth` override the face's own; absent follows the face. Clients that know
 * `shape` always send it, so a look without it comes from an older client.
 */
export const BotAppearance = Schema.Struct({
  color: Schema.Literals(BOT_APPEARANCE_COLORS),
  face: Schema.Literals(BOT_APPEARANCE_FACES),
  topper: Schema.Literals(BOT_APPEARANCE_TOPPERS),
  shape: Schema.optionalKey(Schema.Literals(BOT_APPEARANCE_SHAPES)),
  eyes: Schema.optionalKey(Schema.Literals(BOT_APPEARANCE_EYES)),
  mouth: Schema.optionalKey(Schema.Literals(BOT_APPEARANCE_MOUTHS)),
  accessory: Schema.optionalKey(Schema.Literals(BOT_APPEARANCE_ACCESSORIES)),
});
export type BotAppearance = typeof BotAppearance.Type;

const BotAppearanceValue = Schema.String.check(Schema.isMaxLength(32));

/**
 * A stored look as read back. Values stay plain strings so a client older than a
 * newly added option still decodes the Bot, then falls back per field.
 */
export const ReceivedBotAppearance = Schema.Struct({
  color: BotAppearanceValue,
  face: BotAppearanceValue,
  topper: BotAppearanceValue,
  shape: Schema.optionalKey(BotAppearanceValue),
  eyes: Schema.optionalKey(BotAppearanceValue),
  mouth: Schema.optionalKey(BotAppearanceValue),
  accessory: Schema.optionalKey(BotAppearanceValue),
});
export type ReceivedBotAppearance = typeof ReceivedBotAppearance.Type;

export const BotProjectContextSummary = Schema.Struct({
  projectId: ProjectId,
  homeThreadId: ThreadId,
  attachedAt: IsoDateTime,
  detachedAt: Schema.NullOr(IsoDateTime),
});
export type BotProjectContextSummary = typeof BotProjectContextSummary.Type;

/** read: the Bot-level Home reads its Bot's projects and changes nothing. full: as a project Home. */
export const BotHomeAccess = Schema.Literals(["read", "full"]);
export type BotHomeAccess = typeof BotHomeAccess.Type;

/** The Bot's own Home, in its hidden project. `detachedAt` is set while it is removed. */
export const BotHome = Schema.Struct({
  ...BotProjectContextSummary.fields,
  access: BotHomeAccess,
  /** The newest working-notes revision, null before the first save. */
  notesRevision: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
});
export type BotHome = typeof BotHome.Type;

export const BotLearningEntryId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/),
).pipe(Schema.brand("BotLearningEntryId"));
export type BotLearningEntryId = typeof BotLearningEntryId.Type;

export const BotLearningRevisionRef = Schema.Struct({
  entryId: BotLearningEntryId,
  revision: PositiveInt,
});
export type BotLearningRevisionRef = typeof BotLearningRevisionRef.Type;

/** How much active learning one Bot turn includes. */
export const BOT_TURN_LEARNING_LIMITS = { entries: 40, chars: 16_000 } as const;

/**
 * When the Bot suggests retiring a lesson it inferred: after this many days in which the lesson
 * neither changed nor came up again, and for at most `perScope` lessons of one project at a time.
 */
export const BOT_LEARNING_RETIRE_SUGGESTIONS = { idleDays: 60, perScope: 3 } as const;

/**
 * The active learning the next turn in a project would include, by the selector that builds
 * the turn. A preview from saved learning, not a record of what an earlier turn received.
 */
export const BotTurnLearning = Schema.Struct({
  /** Entries in the turn's context; the project's other eligible entries are read on demand. */
  selected: Schema.Array(BotLearningEntryId),
  /** Active entries of this project and of all projects. */
  eligible: NonNegativeInt,
  /** Characters the selected entries use of `BOT_TURN_LEARNING_LIMITS.chars`. */
  chars: NonNegativeInt,
});
export type BotTurnLearning = typeof BotTurnLearning.Type;

export const BotProjectContext = Schema.Struct({
  ...BotProjectContextSummary.fields,
  guidance: BotInstructions,
  sources: BotSourcePreferences,
  updatedAt: IsoDateTime,
  /** Absent on servers that do not report it. */
  turnLearning: Schema.optionalKey(BotTurnLearning),
});
export type BotProjectContext = typeof BotProjectContext.Type;

/**
 * fact: factual knowledge, refreshed when it changes. preference: how the user
 * wants work done. procedure: reusable steps for later work.
 */
export const BotLearningKind = Schema.Literals(["fact", "preference", "procedure"]);
export type BotLearningKind = typeof BotLearningKind.Type;

/**
 * instruction: the user's own standing instruction, active at once under either policy.
 * correction: a lesson inferred from the user correcting the Bot, governed by its policy.
 */
export const BotLearningOrigin = Schema.Literals(["instruction", "correction"]);
export type BotLearningOrigin = typeof BotLearningOrigin.Type;

/** project: only the project it was learned in. bot: every project the Bot serves. */
export const BotLearningScope = Schema.Literals(["project", "bot"]);
export type BotLearningScope = typeof BotLearningScope.Type;

/**
 * pending waits for the user, or for the task that proposed it to complete; active is in use;
 * superseded was replaced by a later revision; stale was proposed against a revision that has
 * since changed; diagnostic came from a task that did not complete, so it is not eligible.
 */
export const BotLearningStatus = Schema.Literals([
  "pending",
  "active",
  "rejected",
  "retired",
  "superseded",
  "stale",
  "diagnostic",
]);
export type BotLearningStatus = typeof BotLearningStatus.Type;

export const BotTaskId = TrimmedNonEmptyString.pipe(Schema.brand("BotTaskId"));
export type BotTaskId = typeof BotTaskId.Type;

/** Who recorded a revision, resolved by the server rather than claimed by the caller. */
export const BotLearningSource = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({ kind: Schema.Literal("thread"), threadId: ThreadId }),
  Schema.Struct({ kind: Schema.Literal("agent"), label: Schema.String }),
  /** A Bot's work thread; eligible only once that task completed. */
  Schema.Struct({ kind: Schema.Literal("task"), taskId: BotTaskId }),
]);
export type BotLearningSource = typeof BotLearningSource.Type;

const BotLearningText = TrimmedNonEmptyString.check(Schema.isMaxLength(1_000));
const BotLearningNote = TrimmedString.check(Schema.isMaxLength(2_000));

export const BotLearningRevision = Schema.Struct({
  revision: PositiveInt,
  /** The scope this revision gives its entry once in use; null for all projects. */
  projectId: Schema.NullOr(ProjectId),
  text: BotLearningText,
  rationale: BotLearningNote,
  evidence: BotLearningNote,
  origin: BotLearningOrigin,
  source: BotLearningSource,
  learnedInProjectId: ProjectId,
  status: BotLearningStatus,
  /** The revision this one was proposed to replace; null for an entry's first revision. */
  baseRevision: Schema.NullOr(PositiveInt),
  /** An inferred revision that would override a standing instruction waits for the user. */
  conflictsWithInstruction: Schema.Boolean,
  createdAt: IsoDateTime,
  decidedAt: Schema.NullOr(IsoDateTime),
  /**
   * When the user last brought the lesson up again unchanged, which ranks it for a turn like a
   * newer one. Absent on servers that do not track it.
   */
  reinforcedAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});
export type BotLearningRevision = typeof BotLearningRevision.Type;

export const BotLearningEntry = Schema.Struct({
  id: BotLearningEntryId,
  /** Null when the entry is shared across all of the Bot's projects. */
  projectId: Schema.NullOr(ProjectId),
  kind: BotLearningKind,
  /** Oldest first. */
  revisions: Schema.Array(BotLearningRevision),
});
export type BotLearningEntry = typeof BotLearningEntry.Type;

/**
 * A project's lesson the Bot also keeps in another project, offered to the user for all
 * projects. Never applied on its own, and listed only while both lessons are in use.
 */
export const BotLearningSuggestion = Schema.Struct({
  entryId: BotLearningEntryId,
  revision: PositiveInt,
  /** The other project's lesson; accepting retires it. */
  matchedEntryId: BotLearningEntryId,
  matchedRevision: PositiveInt,
  /** A dismissed suggestion stays dismissed for its lesson until the user shows it again. */
  dismissedAt: Schema.NullOr(IsoDateTime),
});
export type BotLearningSuggestion = typeof BotLearningSuggestion.Type;

/**
 * The environment's MCP connections a Bot's threads may use. Only these load, with their
 * credentials resolved at each load; the user's own Codex MCP servers load only when switched on.
 */
export const BotMcpGrants = Schema.Struct({
  /** Advances on every change to the set or the switch. */
  revision: NonNegativeInt,
  connectionIds: Schema.Array(McpConnectionId),
  /** Absent on servers without the switch. */
  ownCodexMcpServers: Schema.optionalKey(Schema.Boolean),
  /**
   * The level of each granted connection that has levels (Calendar (this Mac)), an
   * `McpGrantLevel`. A string, so a level a newer server adds still decodes.
   */
  levels: Schema.optionalKey(Schema.Record(McpConnectionId, Schema.String)),
  /** The selected Calendar (this Mac) calendars this Bot may use. Absent: all of them. */
  calendarIds: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type BotMcpGrants = typeof BotMcpGrants.Type;

/** Tasks the user or the Bot start that one Bot runs at the same time, across its projects. */
export const BOT_TASK_LIMIT_DEFAULT = 5;
export const BOT_TASK_LIMIT_MAX = 20;
export const BotTaskLimit = PositiveInt.check(Schema.isLessThanOrEqualTo(BOT_TASK_LIMIT_MAX));

export const BotSummary = Schema.Struct({
  id: BotId,
  name: BotName,
  modelSelection: ModelSelection,
  learningPolicy: BotLearningPolicy,
  /** Absent on servers without a task limit. */
  taskLimit: Schema.optionalKey(BotTaskLimit),
  /** Null uses the default derived from the Bot id; absent on servers without appearance. */
  appearance: Schema.optionalKey(Schema.NullOr(ReceivedBotAppearance)),
  /** Absent on servers without grants: the feature is unavailable, not an empty grant set. */
  mcpGrants: Schema.optionalKey(BotMcpGrants),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
  projects: Schema.Array(
    Schema.Struct({
      ...BotProjectContextSummary.fields,
      /** The newest working-notes revision, null before the first save; absent on older servers. */
      notesRevision: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
    }),
  ),
  /** Null until the Bot-level Home is first opened; absent on servers without it. */
  home: Schema.optionalKey(Schema.NullOr(BotHome)),
  /** Learning revisions waiting for the user to adopt or reject them. */
  pendingLearning: NonNegativeInt,
  /** Proactive alerts sent today and held for the digest; absent on servers without alerts. */
  alerts: Schema.optionalKey(Schema.Struct({ sentToday: NonNegativeInt, held: NonNegativeInt })),
});
export type BotSummary = typeof BotSummary.Type;

/**
 * What the Bot's model supports, derived by the server: null where available, else a reason
 * string, so new reasons stay decodable. Platform, sign-in and the Home's own model are decided
 * per project by each feature's own view.
 */
const BotCapability = Schema.NullOr(Schema.String);
export const BotCapabilities = Schema.Struct({
  mcpGrants: BotCapability,
  ownMcpServers: BotCapability,
  noChangesRoutines: BotCapability,
  maintenance: BotCapability,
  homeCheck: BotCapability,
  failureDiagnosis: BotCapability,
  /** The Bot-level Home with read access; full access runs on every Bot model. Absent on older servers. */
  home: Schema.optionalKey(BotCapability),
});
export type BotCapabilities = typeof BotCapabilities.Type;

export const BotDetail = Schema.Struct({
  ...BotSummary.fields,
  /** Absent on servers that only run Bots on Codex. */
  capabilities: Schema.optionalKey(BotCapabilities),
  instructions: BotInstructions,
  projects: Schema.Array(BotProjectContext),
  learning: Schema.Array(BotLearningEntry),
  /** Absent on servers without suggestions. */
  learningSuggestions: Schema.optionalKey(Schema.Array(BotLearningSuggestion)),
  /**
   * Lessons in use the Bot suggests retiring, see `BOT_LEARNING_RETIRE_SUGGESTIONS`. Never
   * retired on their own. Absent on servers without these suggestions.
   */
  learningRetireSuggestions: Schema.optionalKey(Schema.Array(BotLearningRevisionRef)),
});
export type BotDetail = typeof BotDetail.Type;

export const BotListInput = Schema.Struct({});
export type BotListInput = typeof BotListInput.Type;

export const BotListResult = Schema.Struct({
  bots: Schema.Array(BotSummary),
});
export type BotListResult = typeof BotListResult.Type;

export const BotGetInput = Schema.Struct({ botId: BotId });
export type BotGetInput = typeof BotGetInput.Type;

export const BotCreateInput = Schema.Struct({
  /** Chosen by the client so a retried create is idempotent. */
  botId: BotId,
  name: BotName,
  instructions: BotInstructions,
  modelSelection: ModelSelection,
  learningPolicy: BotLearningPolicy,
  appearance: Schema.optional(Schema.NullOr(BotAppearance)),
});
export type BotCreateInput = typeof BotCreateInput.Type;

export const BotUpdateInput = Schema.Struct({
  botId: BotId,
  name: Schema.optional(BotName),
  instructions: Schema.optional(BotInstructions),
  modelSelection: Schema.optional(ModelSelection),
  learningPolicy: Schema.optional(BotLearningPolicy),
  taskLimit: Schema.optional(BotTaskLimit),
  /** Null returns the Bot to its default look. */
  appearance: Schema.optional(Schema.NullOr(BotAppearance)),
});
export type BotUpdateInput = typeof BotUpdateInput.Type;

/** Replaces the whole grant set. Only connections currently in the catalog can be granted. */
export const BotSetMcpGrantsInput = Schema.Struct({
  botId: BotId,
  expectedRevision: NonNegativeInt,
  connectionIds: Schema.Array(McpConnectionId).check(Schema.isMaxLength(MCP_CONNECTIONS_MAX)),
  /** Absent keeps the saved choice. */
  ownCodexMcpServers: Schema.optionalKey(Schema.Boolean),
  /** Levels for granted connections that have them; a connection left out gets "read". */
  levels: Schema.optionalKey(Schema.Record(McpConnectionId, McpGrantLevel)),
  /**
   * The Bot's choice from the selected Calendar (this Mac) calendars. Absent keeps the saved
   * choice, so an older client cannot widen it; null returns to all of them.
   */
  calendarIds: Schema.optionalKey(Schema.NullOr(MacCalendarChoice)),
});
export type BotSetMcpGrantsInput = typeof BotSetMcpGrantsInput.Type;

export const BotSetArchivedInput = Schema.Struct({
  botId: BotId,
  archived: Schema.Boolean,
});
export type BotSetArchivedInput = typeof BotSetArchivedInput.Type;

/** Attaches a project, or reattaches a detached one with its earlier conversation. */
export const BotAttachProjectInput = Schema.Struct({
  botId: BotId,
  projectId: ProjectId,
  guidance: Schema.optional(BotInstructions),
  sources: Schema.optional(BotSourcePreferences),
});
export type BotAttachProjectInput = typeof BotAttachProjectInput.Type;

export const BotUpdateProjectContextInput = Schema.Struct({
  botId: BotId,
  projectId: ProjectId,
  guidance: Schema.optional(BotInstructions),
  sources: Schema.optional(BotSourcePreferences),
});
export type BotUpdateProjectContextInput = typeof BotUpdateProjectContextInput.Type;

export const BotDetachProjectInput = Schema.Struct({
  botId: BotId,
  projectId: ProjectId,
});
export type BotDetachProjectInput = typeof BotDetachProjectInput.Type;

/** Opens the Bot-level Home, or reopens a removed one with its earlier conversation. */
export const BotOpenHomeInput = Schema.Struct({
  botId: BotId,
  /**
   * Absent keeps the saved access: read until it is set. On a Home that exists it only changes the
   * access, and a removed Home is refused rather than reopened.
   */
  access: Schema.optional(BotHomeAccess),
});
export type BotOpenHomeInput = typeof BotOpenHomeInput.Type;

export const BotRemoveHomeInput = Schema.Struct({ botId: BotId });
export type BotRemoveHomeInput = typeof BotRemoveHomeInput.Type;

/** A standing instruction the user records directly; it is active at once. */
export const BotRecordLearningInput = Schema.Struct({
  botId: BotId,
  /** The project it was learned in; also its scope unless `scope` is "bot". */
  projectId: ProjectId,
  scope: Schema.optional(BotLearningScope),
  kind: BotLearningKind,
  text: BotLearningText,
  rationale: Schema.optional(BotLearningNote),
  evidence: Schema.optional(BotLearningNote),
  /** The current revision of the entry this one revises. */
  replaces: Schema.optional(BotLearningRevisionRef),
});
export type BotRecordLearningInput = typeof BotRecordLearningInput.Type;

/**
 * adopt and reject settle a waiting revision. confirm keeps the revision in use: it counts as
 * brought up again today, which also answers a suggestion to retire it.
 */
export const BotDecideLearningInput = Schema.Struct({
  botId: BotId,
  ...BotLearningRevisionRef.fields,
  decision: Schema.Literals(["adopt", "reject", "confirm"]),
});
export type BotDecideLearningInput = typeof BotDecideLearningInput.Type;

export const BotRetireLearningInput = Schema.Struct({
  botId: BotId,
  entryId: BotLearningEntryId,
});
export type BotRetireLearningInput = typeof BotRetireLearningInput.Type;

/** Makes an earlier revision current again, as a new revision. */
export const BotRestoreLearningInput = Schema.Struct({
  botId: BotId,
  ...BotLearningRevisionRef.fields,
});
export type BotRestoreLearningInput = typeof BotRestoreLearningInput.Type;

/**
 * accept: moves the lesson to all projects as "Apply to all projects" does and retires the
 * matched lesson. undismiss: shows a dismissed suggestion again.
 */
export const BotDecideLearningSuggestionInput = Schema.Struct({
  botId: BotId,
  /** The pair the user was shown; a suggestion that changed since is refused. */
  entryId: BotLearningEntryId,
  revision: PositiveInt,
  matchedEntryId: BotLearningEntryId,
  matchedRevision: PositiveInt,
  decision: Schema.Literals(["accept", "dismiss", "undismiss"]),
});
export type BotDecideLearningSuggestionInput = typeof BotDecideLearningSuggestionInput.Type;

/**
 * added: an entry's first revision. adopted: a waiting revision came into use later. retired: the
 * entry stopped being in use.
 */
export const BotLearningNoticeChange = Schema.Literals([
  "added",
  "changed",
  "restored",
  "adopted",
  "retired",
]);
export type BotLearningNoticeChange = typeof BotLearningNoticeChange.Type;

/**
 * One committed learning change, shown in the Home it came from. The server derives it from the
 * stored revision, so it exists once per change and never for a write that failed.
 */
export const BotLearningNotice = Schema.Struct({
  entryId: BotLearningEntryId,
  revision: PositiveInt,
  change: BotLearningNoticeChange,
  at: IsoDateTime,
  kind: BotLearningKind,
  /** Null when the revision applies to all of the Bot's projects. */
  projectId: Schema.NullOr(ProjectId),
  text: BotLearningText,
  origin: BotLearningOrigin,
  source: BotLearningSource,
  /** The revision's status now, so a proposal reads as adopted or rejected once decided. */
  status: BotLearningStatus,
  /** The revision waited for the user, or for its task, instead of applying when recorded. */
  proposed: Schema.Boolean,
  /** The revision a change or restore replaced, when its text or scope differs. */
  previous: Schema.optionalKey(
    Schema.Struct({
      revision: PositiveInt,
      text: BotLearningText,
      projectId: Schema.NullOr(ProjectId),
    }),
  ),
  /** The earlier revision a restore made current again. */
  restoredFrom: Schema.optionalKey(PositiveInt),
  /** The entry's revision in use now; null when nothing is, such as after retirement. */
  currentRevision: Schema.NullOr(PositiveInt),
  /** The revision in use has an open suggestion to apply it to all projects. */
  suggestedForAllProjects: Schema.optionalKey(Schema.Boolean),
});
export type BotLearningNotice = typeof BotLearningNotice.Type;

/** A Home's notices: its project's entries, plus shared changes, each shown in one Home only. */
export const BotLearningNoticesInput = Schema.Struct({ botId: BotId, projectId: ProjectId });
export type BotLearningNoticesInput = typeof BotLearningNoticesInput.Type;

export const BotLearningNoticesResult = Schema.Struct({
  /** Newest first. */
  notices: Schema.Array(BotLearningNotice),
});
export type BotLearningNoticesResult = typeof BotLearningNoticesResult.Type;

export class BotError extends Schema.TaggedError<BotError>()("BotError", {
  message: Schema.String,
  botId: Schema.optional(BotId),
  cause: Schema.optional(Schema.Defect()),
}) {}

/**
 * Derived from the work thread's persisted runs, not from schedule acknowledgement or the
 * settled flag. `accepted` covers admitted work whose run has not started yet.
 */
export const BotTaskStatus = Schema.Literals([
  "accepted",
  "running",
  "waiting",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "skipped",
]);
export type BotTaskStatus = typeof BotTaskStatus.Type;

/** Starts the command id of a Bot task's Stop; the run it reaches keeps it across later Stops. */
export const BOT_TASK_CANCEL_COMMAND_PREFIX = "bot-task-cancel:";

export const BOT_TASK_TERMINAL_STATUSES: ReadonlySet<BotTaskStatus> = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "skipped",
]);

/**
 * `direct` was asked for; `routine` comes from one of the Bot's scheduled routines or diagnoses a
 * failed run of one, which its `diagnosis` names.
 */
export const BotTaskOrigin = Schema.Literals(["direct", "routine"]);
export type BotTaskOrigin = typeof BotTaskOrigin.Type;

export const BotTaskReportStatus = Schema.Literals(["done", "partial", "blocked"]);
export type BotTaskReportStatus = typeof BotTaskReportStatus.Type;

/**
 * Whether the server found what one evidence item names: a branch, commit or file, or a reply
 * quoted from the result, is `found` or `missing`; a `link` is accepted as given; anything else
 * is `unchecked`.
 */
export const BotTaskEvidenceCheck = Schema.Literals(["found", "missing", "link", "unchecked"]);
export type BotTaskEvidenceCheck = typeof BotTaskEvidenceCheck.Type;

/** The fixed shape a direct task's work thread reports its result in. */
export const BotTaskReport = Schema.Struct({
  result: Schema.String,
  status: BotTaskReportStatus,
  evidence: Schema.Array(Schema.Struct({ text: Schema.String, check: BotTaskEvidenceCheck })),
  openQuestions: Schema.Array(Schema.String),
});
export type BotTaskReport = typeof BotTaskReport.Type;

/**
 * The server's check of a completed direct task's result. It reads the report and checks that its
 * evidence exists, never the content. `done` needs a done status, evidence with nothing missing,
 * and no open questions; anything else waits for the user.
 */
export const BotTaskAcceptance = Schema.Struct({
  state: Schema.Literals(["done", "needs_you"]),
  /** Why the result is not done, one short sentence each; empty when only questions are open. */
  missing: Schema.Array(Schema.String),
  /** Null when the final message had no readable report. */
  report: Schema.NullOr(BotTaskReport),
});
export type BotTaskAcceptance = typeof BotTaskAcceptance.Type;

export const BotTaskSummary = Schema.Struct({
  id: BotTaskId,
  botId: BotId,
  projectId: ProjectId,
  /** The project's title, kept after the project is removed. Absent from older servers. */
  projectTitle: Schema.optional(TrimmedNonEmptyString),
  homeThreadId: ThreadId,
  /** Null when the task never started, such as a skipped occurrence. */
  workThreadId: Schema.NullOr(ThreadId),
  origin: BotTaskOrigin,
  title: TrimmedNonEmptyString,
  scheduledTaskId: Schema.NullOr(ScheduledTaskId),
  occurrenceDueAt: Schema.NullOr(IsoDateTime),
  sessionAt: Schema.NullOr(IsoDateTime),
  runtimeMode: RuntimeMode,
  status: BotTaskStatus,
  /** Why a task was skipped or failed to start. */
  detail: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  completedAt: Schema.NullOr(IsoDateTime),
  returnToHome: Schema.optional(Schema.Boolean),
  /**
   * What a direct task runs on: its own selection, or the Bot's when it was started. Absent for
   * routines, which follow the Bot, and for tasks started before this was recorded.
   */
  modelSelection: Schema.optional(ModelSelection),
  /**
   * "none" when the task was admitted as a No changes routine run, which no thread mode lifts.
   * Absent from servers that predate enforcement, where nothing restricted the task.
   */
  changes: Schema.optional(Schema.NullOr(Schema.Literal("none"))),
  /**
   * Set on an unattended run of a standing watch: "pending" until the server settled the finished
   * run, then "shown" when its result shows or "quiet" when it had nothing new, with the run that
   * outcome is about. Absent on other tasks and on watch runs the user started, which always show.
   */
  watch: Schema.optional(
    Schema.Struct({
      state: Schema.Literals(["pending", "shown", "quiet"]),
      runId: Schema.NullOr(RunId),
    }),
  ),
  /**
   * Set on a task that diagnoses a failed routine run: the run it was started for. Such a task
   * reads as origin "routine" so clients that predate diagnoses still decode it.
   */
  diagnosis: Schema.optional(
    Schema.Struct({
      taskId: BotTaskId,
      runId: RunId,
      title: TrimmedNonEmptyString,
      workThreadId: ThreadId,
      workThreadDeleted: Schema.optional(Schema.Boolean),
    }),
  ),
  /** The branch a task that may write works on, in a worktree of its own. */
  branch: Schema.optional(TrimmedNonEmptyString),
  /** The branch the task's branch started from, when one was named. */
  baseBranch: Schema.optional(TrimmedNonEmptyString),
  /** The work thread left uncommitted changes, saved as a WIP commit on `branch`. */
  unfinishedWork: Schema.optional(Schema.Literal(true)),
  /** Set on a completed direct task. Absent on routines, watches, diagnoses and older tasks. */
  acceptance: Schema.optional(BotTaskAcceptance),
});
export type BotTaskSummary = typeof BotTaskSummary.Type;

export const BotTaskListInput = Schema.Struct({
  botId: Schema.optional(BotId),
  projectId: Schema.optional(ProjectId),
  workThreadId: Schema.optional(ThreadId),
  /** The cards of one Home: the tasks it started, across projects for the Bot's own Home. */
  homeThreadId: Schema.optional(ThreadId),
});
export type BotTaskListInput = typeof BotTaskListInput.Type;

export const BotTaskListResult = Schema.Struct({
  tasks: Schema.Array(BotTaskSummary),
});
export type BotTaskListResult = typeof BotTaskListResult.Type;

export const BotStartTaskInput = Schema.Struct({
  botId: BotId,
  projectId: ProjectId,
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_INSTRUCTIONS_MAX_CHARS)),
  title: Schema.optional(BotName),
  /** Runs only this task on that model and options; omitted follows the Bot. */
  modelSelection: Schema.optional(ModelSelectionInput),
  /** Starts the task's branch from this branch instead of the default branch. */
  baseBranch: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(255))),
  /** Makes a retried start return the same task. */
  commandId: Schema.optional(CommandId),
});
export type BotStartTaskInput = typeof BotStartTaskInput.Type;

export const BotWorktreePoolInput = Schema.Struct({ projectId: ProjectId });
export type BotWorktreePoolInput = typeof BotWorktreePoolInput.Type;

/** The worktrees Bot tasks of one project keep for reuse. */
export const BotWorktreePool = Schema.Struct({
  projectId: ProjectId,
  /** Free worktrees waiting for the next task. */
  parked: NonNegativeInt,
  /** Worktrees a task or a follow-up works in now. */
  inUse: NonNegativeInt,
  /**
   * Worktrees kept out of the pool: one holding work it could not save, or a free one that changed
   * after it was parked. Absent from servers before it existed.
   */
  kept: Schema.optional(NonNegativeInt),
  /** Why they are kept, each once, such as "has a terminal open in it". */
  keptReasons: Schema.optional(Schema.Array(Schema.String)),
  /** Disk use of all of them; null when it could not be measured. */
  bytes: Schema.NullOr(NonNegativeInt),
});
export type BotWorktreePool = typeof BotWorktreePool.Type;

export const BotClearWorktreePoolResult = Schema.Struct({
  removed: NonNegativeInt,
  pool: BotWorktreePool,
});
export type BotClearWorktreePoolResult = typeof BotClearWorktreePoolResult.Type;

export const BotCancelTaskInput = Schema.Struct({ taskId: BotTaskId });
export type BotCancelTaskInput = typeof BotCancelTaskInput.Type;

export const BotTaskResultInput = Schema.Struct({ taskId: BotTaskId });
export type BotTaskResultInput = typeof BotTaskResultInput.Type;

export const BotTaskResult = Schema.Struct({
  task: BotTaskSummary,
  result: Schema.Union([
    Schema.Struct({ state: Schema.Literal("available"), runId: RunId, text: Schema.String }),
    Schema.Struct({ state: Schema.Literal("empty"), runId: RunId }),
    // A reason, not a state of its own, so clients that predate it still decode the result.
    Schema.Struct({
      state: Schema.Literal("unavailable"),
      reason: Schema.optional(Schema.Literal("thread_deleted")),
    }),
    Schema.Struct({ state: Schema.Literal("not_completed") }),
  ]),
});
export type BotTaskResult = typeof BotTaskResult.Type;
