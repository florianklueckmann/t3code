import {
  MAC_CALENDAR_CONNECTION_ID,
  MAC_CALENDAR_LABEL,
  MacCalendarError,
  type MacCalendarErrorReason,
  macCalendarsForBot,
  type MacCalendarInspectResult,
  type MacCalendarSettings,
  type MacCalendarSetupResult,
  type MacCalendarSummary,
  type MacCalendarUpdateInput,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";

import * as BotTurnContext from "../bots/BotTurnContext.ts";
import * as McpCallerChanges from "../mcp/McpCallerChanges.ts";
import * as Settings from "../serverSettings.ts";
import * as MacCalendarHelper from "./MacCalendarHelper.ts";
import type { CalendarMutation, CreateEvent } from "./CalendarMutation.ts";
import * as CalendarWriteStore from "./CalendarWriteStore.ts";

/** Above the helper's own deadlines (30 s, setup 3 min), so its timeout answer still arrives. */
const READ_TIMEOUT = Duration.seconds(40);
const SETUP_TIMEOUT = Duration.minutes(4);

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WRITE_WINDOW_MS = 14 * DAY_MS;
const MAX_READ_WINDOW_MS = 92 * DAY_MS;
const DEFAULT_EVENT_LIMIT = 50;
const MAX_EVENT_LIMIT = 250;
/** A helper below `READ_PROTOCOL` reads at most this and ignores `details`. */
const LEGACY_READ_WINDOW_MS = 14 * DAY_MS;
const LEGACY_EVENT_LIMIT = 100;
const READ_PROTOCOL = 2;
/** The newest helper. Older ones ignore write fields and repeats, and refuse occurrences. */
const HELPER_PROTOCOL = 3;
const MAX_SERIES_SPAN_MS = 731 * DAY_MS;
/** Under Claude Code's default 25,000-token cap on one MCP tool result. */
const MAX_RESULT_BYTES = 80_000;

const HelperCalendar = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  sourceName: Schema.String,
  writable: Schema.optionalKey(Schema.Boolean),
});
const Person = {
  name: Schema.optionalKey(Schema.String),
  email: Schema.optionalKey(Schema.String),
};
const BasicCalendarEvent = Schema.Struct({
  title: Schema.String,
  calendar: Schema.Struct({ id: Schema.String, title: Schema.String }),
  start: Schema.String,
  end: Schema.String,
  allDay: Schema.Boolean,
  timeZone: Schema.String,
  reference: Schema.optionalKey(Schema.String),
  revision: Schema.optionalKey(Schema.String),
});
const basicEvent = Schema.decodeUnknownSync(BasicCalendarEvent);
export const CalendarEventSchema = Schema.Struct({
  ...BasicCalendarEvent.fields,
  location: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  organizer: Schema.optionalKey(Schema.Struct(Person)),
  attendees: Schema.optionalKey(Schema.Array(Schema.Struct({ ...Person, status: Schema.String }))),
  attendeesTruncated: Schema.optionalKey(Schema.Boolean),
  notes: Schema.optionalKey(Schema.String),
  notesTruncated: Schema.optionalKey(Schema.Boolean),
  reminders: Schema.optionalKey(Schema.Array(Schema.Number)),
});
export const CalendarWriteResult = Schema.Struct({
  event: Schema.optionalKey(BasicCalendarEvent),
  deleted: Schema.Boolean,
});

/** Every response of a current helper states its protocol; older helpers send none. */
const Protocol = { protocol: Schema.optionalKey(Schema.Number) };
const HelperResponse = Schema.Union([
  Schema.Struct({ ...Protocol, status: Schema.Struct({ authorization: Schema.String }) }),
  Schema.Struct({
    ...Protocol,
    calendars: Schema.Struct({ items: Schema.Array(HelperCalendar) }),
  }),
  Schema.Struct({
    ...Protocol,
    events: Schema.Struct({
      items: Schema.Array(CalendarEventSchema),
      truncated: Schema.optionalKey(Schema.Boolean),
    }),
  }),
  Schema.Struct({
    ...Protocol,
    mutation: Schema.Struct({ event: Schema.optionalKey(BasicCalendarEvent) }),
  }),
  Schema.Struct({ ...Protocol, error: Schema.Struct({ code: Schema.String }) }),
]);
type HelperResponse = typeof HelperResponse.Type;
const decodeResponse = Schema.decodeUnknownOption(Schema.fromJsonString(HelperResponse));
const encodeRequest = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export type CalendarEvent = typeof CalendarEventSchema.Type;

export interface ListEventsInput {
  readonly start: string;
  readonly end: string;
  readonly calendar_ids?: ReadonlyArray<string> | undefined;
  readonly limit?: number | undefined;
  readonly details?: boolean | undefined;
}

export interface ListEventsResult {
  readonly timeZone: string;
  /** The calendars searched, from the user's selection. */
  readonly calendars: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly writable?: boolean;
  }>;
  readonly events: ReadonlyArray<CalendarEvent>;
  readonly truncated: boolean;
}

/** The thread an MCP read comes from, as its credential authenticated it. */
export interface CalendarCaller {
  readonly threadId: ThreadId;
  /** Sent from a load sealed for a restricted run, such as a Home check. */
  readonly sealedLoad: boolean;
  readonly subagent?: boolean;
}

/** A calendar tool call that was refused or failed; the message is for the model. */
export class MacCalendarToolError extends Schema.TaggedError<MacCalendarToolError>()(
  "MacCalendarToolError",
  {
    code: Schema.Literals(["capability_denied", "invalid_request", "orchestration_error"]),
    message: Schema.String,
  },
) {}

const decodeWrite = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([CalendarWriteResult, MacCalendarToolError])),
);

const toolError = (code: MacCalendarToolError["code"], message: string) =>
  new MacCalendarToolError({ code, message });

const NOT_GRANTED = `${MAC_CALENDAR_LABEL} is not granted to this Bot. The user can grant it in the Bot's settings.`;

/** One helper exchange's failure, before it is mapped for a client or a model. */
class HelperFailure extends Schema.TaggedError<HelperFailure>()("HelperFailure", {
  reason: Schema.Literals([
    "not-authorized",
    "unknown-calendar",
    "invalid-request",
    "read-only-calendar",
    "event-not-found",
    "event-changed",
    "unsupported-event",
    "event-not-owned",
    "failed",
  ]),
  protocol: Schema.optional(Schema.Number),
}) {}

export class MacCalendar extends Context.Service<
  MacCalendar,
  {
    /** Settings and whether the helper is installed; never launches the helper. */
    readonly summary: Effect.Effect<MacCalendarSummary, MacCalendarError>;
    /** The helper's permission and, with Full Access, every calendar to choose from. */
    readonly inspect: Effect.Effect<MacCalendarInspectResult, MacCalendarError>;
    /** The only path to the helper's `setup`, which may raise the macOS prompt. */
    readonly setup: Effect.Effect<MacCalendarSetupResult, MacCalendarError>;
    readonly update: (
      input: MacCalendarUpdateInput,
    ) => Effect.Effect<MacCalendarSummary, MacCalendarError>;
    /**
     * A model's read. Checked on every call against the caller's Bot grant now, the run it
     * belongs to and the selected calendars, so a tool name a provider kept cannot widen it.
     */
    readonly listEvents: (
      caller: CalendarCaller,
      input: ListEventsInput,
    ) => Effect.Effect<ListEventsResult, MacCalendarToolError>;
    readonly canWrite: (caller: CalendarCaller) => Effect.Effect<boolean>;
    readonly mutate: (
      caller: CalendarCaller,
      mutation: CalendarMutation,
    ) => Effect.Effect<typeof CalendarWriteResult.Type, MacCalendarToolError>;
  }
>()("t3/calendar/MacCalendar") {}

const RFC3339 =
  /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]+)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$/i;
const LOCAL_DATE = /^([0-9]{4})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;

/**
 * A bound the helper accepts: RFC 3339 with an offset as given, or a bare date as midnight on
 * this Mac. Undefined when it is neither.
 */
function calendarBound(value: string): { readonly text: string; readonly at: number } | undefined {
  if (RFC3339.test(value)) {
    const day = value.slice(0, 10);
    // Date.parse rolls impossible month days forward, even on an offset timestamp.
    // @effect-diagnostics-next-line globalDate:off
    if (!new Date(day).toISOString().startsWith(day)) return undefined;
    const at = Date.parse(value);
    return Number.isNaN(at) ? undefined : { text: value, at };
  }
  const date = LOCAL_DATE.exec(value);
  if (date === null) return undefined;
  // The host's own zone and DST rules, which the helper reads events in.
  // @effect-diagnostics-next-line globalDate:off
  const local = new Date(`${value}T00:00:00`);
  if (local.getDate() !== Number(date[3])) return undefined;
  const offset = -local.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const pad = (n: number) => String(Math.abs(n)).padStart(2, "0");
  return {
    text: `${value}T00:00:00${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`,
    at: local.getTime(),
  };
}

const NOT_OWNED = "Only an event created by this Bot can be changed in this turn.";

function calendarWriteRefusal(
  reason: Exclude<HelperFailure["reason"], "failed">,
  protocol: number | undefined,
) {
  switch (reason) {
    case "event-changed":
    case "event-not-found":
      return toolError(
        "invalid_request",
        "The event has changed or is missing. List events again.",
      );
    case "unsupported-event":
      // An older helper also refuses every occurrence of a series this way.
      return (protocol ?? 1) < HELPER_PROTOCOL
        ? toolError(
            "orchestration_error",
            "Events with guests cannot be changed, and the T3 Calendar Helper on this Mac is too old to change events in a series. Tell the user to update it.",
          )
        : toolError("invalid_request", "Events with guests cannot be changed.");
    case "event-not-owned":
      return toolError("capability_denied", NOT_OWNED);
    case "not-authorized":
    case "read-only-calendar":
    case "unknown-calendar":
      return toolError(
        "capability_denied",
        "The helper refused the calendar or event. No change was made.",
      );
    case "invalid-request":
      return toolError(
        "invalid_request",
        "The helper rejected the write. Check the input and that the helper is up to date.",
      );
  }
}

function eventBytes(event: CalendarEvent) {
  const text = encodeRequest(event);
  // structuredContent plus the same JSON inside content[0].text, excluding string delimiters.
  return Buffer.byteLength(text) + Buffer.byteLength(encodeRequest(text)) - 2;
}

/**
 * Fits a read into MAX_RESULT_BYTES: notes go first, then guest lists, each from the last event
 * back and marked as cut, then the last events, marked `truncated`.
 */
function withinResultBudget(result: ListEventsResult): ListEventsResult {
  const empty = { ...result, events: [] };
  const envelope = {
    isError: false,
    structuredContent: empty,
    content: [{ type: "text", text: encodeRequest(empty) }],
  };
  const events = [...result.events];
  const sizes = events.map(eventBytes);
  let total = Buffer.byteLength(encodeRequest(envelope)) + 2 * Math.max(0, events.length - 1);
  for (const size of sizes) total += size;
  if (total <= MAX_RESULT_BYTES) return result;
  const cut = (shrink: (event: CalendarEvent) => CalendarEvent) => {
    for (let index = events.length - 1; index >= 0 && total > MAX_RESULT_BYTES; index--) {
      const next = shrink(events[index]!);
      const size = eventBytes(next);
      total += size - sizes[index]!;
      events[index] = next;
      sizes[index] = size;
    }
  };
  cut(({ notes, ...event }) => (notes === undefined ? event : { ...event, notesTruncated: true }));
  cut(({ attendees, ...event }) =>
    attendees === undefined ? event : { ...event, attendeesTruncated: true },
  );
  let truncated = result.truncated;
  while (total > MAX_RESULT_BYTES && events.length > 0) {
    total -= sizes.pop()! + (events.length > 1 ? 2 : 0);
    if (!truncated) total -= 2;
    events.pop();
    truncated = true;
  }
  return { ...result, events, truncated };
}

function normalizeWriteRange(range: {
  readonly start: string;
  readonly end: string;
  readonly time_zone: string;
}) {
  const start = calendarBound(range.start);
  const end = calendarBound(range.end);
  const allDay = LOCAL_DATE.test(range.start);
  if (
    start === undefined ||
    end === undefined ||
    allDay !== LOCAL_DATE.test(range.end) ||
    end.at <= start.at ||
    end.at - start.at > MAX_WRITE_WINDOW_MS
  )
    return undefined;
  const hostZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    const zone = Intl.DateTimeFormat("en", { timeZone: range.time_zone }).resolvedOptions()
      .timeZone;
    if (allDay && zone !== hostZone) return undefined;
    return { start, end, allDay, timeZone: zone };
  } catch {
    return undefined;
  }
}

/** The optional fields to send. On a create an empty text is left out; on an update it clears. */
function writeFields(
  input: {
    readonly location?: string;
    readonly notes?: string;
    readonly reminders?: ReadonlyArray<number>;
  },
  create: boolean,
) {
  const text = (value: string | undefined) => {
    const trimmed = value?.trim();
    return trimmed === undefined || (create && trimmed === "") ? undefined : trimmed;
  };
  const location = text(input.location);
  const notes = text(input.notes);
  return {
    ...(location === undefined ? {} : { location }),
    ...(notes === undefined ? {} : { notes }),
    ...(input.reminders === undefined
      ? {}
      : { reminders: [...new Set(input.reminders)].toSorted((a, b) => a - b) }),
  };
}

/** The helper's `repeat`, or a message for the model. Every series ends. */
function seriesRule(
  repeat: NonNullable<typeof CreateEvent.Type.repeat>,
  start: number,
): { readonly rule: Record<string, unknown> } | { readonly error: string } {
  if ((repeat.count === undefined) === (repeat.until === undefined)) {
    return {
      error:
        "A series needs exactly one end: count or until. If the user named no end, ask them for one.",
    };
  }
  if (repeat.weekdays !== undefined && repeat.frequency !== "weekly") {
    return { error: "weekdays work only with a weekly series." };
  }
  if (repeat.until !== undefined) {
    const until = LOCAL_DATE.test(repeat.until) ? calendarBound(repeat.until) : undefined;
    if (
      until === undefined ||
      until.at + DAY_MS <= start ||
      until.at - start > MAX_SERIES_SPAN_MS
    ) {
      return {
        error:
          "until must be a date (YYYY-MM-DD) from the first event's day to two years after it.",
      };
    }
  }
  const { weekdays, ...rule } = repeat;
  return { rule: weekdays === undefined ? rule : { ...rule, weekdays: [...new Set(weekdays)] } };
}

const make = Effect.gen(function* () {
  const settings = yield* Settings.ServerSettingsService;
  const helper = yield* MacCalendarHelper.MacCalendarHelper;
  const turns = yield* BotTurnContext.BotTurnContext;
  const callerChanges = yield* McpCallerChanges.McpCallerChanges;
  const writes = yield* CalendarWriteStore.CalendarWriteStore;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const writeLock = yield* Semaphore.make(1);

  /** One request with its own deadline. A missing, empty or malformed response is a failure. */
  const call = Effect.fn("MacCalendar.call")(function* (
    request: Record<string, unknown>,
    timeout: Duration.Duration,
  ) {
    const response = yield* helper.exchange(encodeRequest(request)).pipe(
      Effect.timeoutOption(timeout),
      Effect.mapError(() => new HelperFailure({ reason: "failed" })),
    );
    const text = Option.getOrUndefined(response);
    if (text === undefined || text.trim() === "") {
      return yield* new HelperFailure({ reason: "failed" });
    }
    const decoded = decodeResponse(text);
    if (Option.isNone(decoded)) return yield* new HelperFailure({ reason: "failed" });
    const value: HelperResponse = decoded.value;
    if ("error" in value) {
      const reasons = new Map<string, HelperFailure["reason"]>(
        Object.entries({
          notAuthorized: "not-authorized",
          unknownCalendar: "unknown-calendar",
          invalidRequest: "invalid-request",
          readOnlyCalendar: "read-only-calendar",
          eventNotFound: "event-not-found",
          eventChanged: "event-changed",
          unsupportedEvent: "unsupported-event",
          eventNotOwned: "event-not-owned",
        } as const),
      );
      return yield* new HelperFailure({
        reason: reasons.get(value.error.code) ?? "failed",
        protocol: value.protocol,
      });
    }
    return value;
  });

  const clientError = (reason: MacCalendarErrorReason) => new MacCalendarError({ reason });
  const fromHelper = (failure: HelperFailure) =>
    clientError(
      failure.reason === "not-authorized"
        ? "not-authorized"
        : failure.reason === "unknown-calendar"
          ? "unknown-calendar"
          : "helper-failed",
    );

  const requireAvailable = Effect.gen(function* () {
    const availability = yield* helper.availability;
    if (availability !== "available") return yield* clientError(availability);
  });

  const readSettings = settings.getSettings.pipe(
    Effect.map((current) => current.macCalendar),
    Effect.mapError((cause) => new MacCalendarError({ reason: "settings-unavailable", cause })),
  );

  const summaryOf = (stored: MacCalendarSettings) =>
    helper.availability.pipe(
      Effect.map((availability): MacCalendarSummary => ({
        id: MAC_CALENDAR_CONNECTION_ID,
        label: MAC_CALENDAR_LABEL,
        availability,
        enabled: stored.enabled,
        revision: stored.revision,
        calendars: stored.calendars,
      })),
    );

  const summary = readSettings.pipe(
    Effect.flatMap(summaryOf),
    Effect.withSpan("MacCalendar.summary"),
  );

  const authorizationOf = (response: HelperResponse) =>
    "status" in response ? Effect.succeed(response.status.authorization) : Effect.fail(undefined);
  const statusOf = (response: HelperResponse) =>
    "status" in response ? Effect.succeed(response) : Effect.fail(undefined);

  const listCalendars = call({ command: "list-calendars" }, READ_TIMEOUT).pipe(
    Effect.flatMap((response) =>
      "calendars" in response
        ? Effect.succeed(response.calendars.items)
        : Effect.fail(new HelperFailure({ reason: "failed" })),
    ),
  );

  const inspect = Effect.gen(function* () {
    yield* requireAvailable;
    const status = yield* call({ command: "status" }, READ_TIMEOUT).pipe(
      Effect.flatMap(statusOf),
      Effect.mapError((failure) =>
        failure === undefined ? clientError("helper-failed") : fromHelper(failure),
      ),
    );
    const authorization = status.status.authorization;
    const outdated = (status.protocol ?? 1) < HELPER_PROTOCOL ? { helperOutdated: true } : {};
    if (authorization !== "fullAccess") return { authorization, calendars: [], ...outdated };
    const calendars = yield* listCalendars.pipe(Effect.mapError(fromHelper));
    return { authorization, calendars, ...outdated };
  }).pipe(Effect.withSpan("MacCalendar.inspect"));

  const setup = Effect.gen(function* () {
    yield* requireAvailable;
    const authorization = yield* call({ command: "setup" }, SETUP_TIMEOUT).pipe(
      Effect.flatMap(authorizationOf),
      Effect.mapError((failure) =>
        failure === undefined ? clientError("helper-failed") : fromHelper(failure),
      ),
    );
    return { authorization };
  }).pipe(Effect.withSpan("MacCalendar.setup"));

  const update = Effect.fn("MacCalendar.update")(function* (input: MacCalendarUpdateInput) {
    const changesSelection =
      input.calendarIds !== undefined || input.writableCalendarIds !== undefined;
    const needsCatalog =
      (input.calendarIds?.length ?? 0) > 0 || (input.writableCalendarIds?.length ?? 0) > 0;
    const catalog = needsCatalog
      ? yield* requireAvailable.pipe(
          Effect.andThen(listCalendars),
          Effect.mapError((error) => (error._tag === "HelperFailure" ? fromHelper(error) : error)),
        )
      : [];
    const byId = new Map(catalog.map((calendar) => [calendar.id, calendar]));
    const saved = yield* settings
      .updateMcpConnections((current) =>
        Effect.gen(function* () {
          const stored = current.macCalendar;
          if (stored.revision !== input.expectedRevision) {
            return yield* clientError("revision-conflict");
          }
          const selectedIds = [
            ...new Set(input.calendarIds ?? stored.calendars.map(({ id }) => id)),
          ];
          if (input.calendarIds?.some((id) => !byId.has(id))) {
            return yield* clientError("unknown-calendar");
          }
          const writableIds = new Set(
            input.writableCalendarIds ??
              stored.calendars.filter((entry) => entry.allowWrite === true).map(({ id }) => id),
          );
          if (
            input.writableCalendarIds?.some(
              (id) => !selectedIds.includes(id) || byId.get(id)?.writable !== true,
            )
          ) {
            return yield* clientError("calendar-read-only");
          }
          return {
            mcpConnections: current.mcpConnections,
            retiredMcpConnectionIds: current.retiredMcpConnectionIds,
            macCalendar: {
              enabled: input.enabled ?? stored.enabled,
              revision: stored.revision + 1,
              calendars: changesSelection
                ? selectedIds.map((id) => ({
                    id,
                    title:
                      byId.get(id)?.title ??
                      stored.calendars.find((entry) => entry.id === id)?.title ??
                      "",
                    ...(writableIds.has(id) && byId.get(id)?.writable === true
                      ? { allowWrite: true }
                      : {}),
                  }))
                : stored.calendars,
            },
          };
        }),
      )
      .pipe(
        Effect.catchTags({
          ServerSettingsError: (cause) =>
            Effect.fail(new MacCalendarError({ reason: "settings-unavailable", cause })),
        }),
      );
    return yield* summaryOf(saved.macCalendar);
  });

  const listEvents = Effect.fn("MacCalendar.listEvents")(function* (
    caller: CalendarCaller,
    input: ListEventsInput,
  ) {
    // Home checks load no connections; a sealed or restricted caller is one, whatever it names.
    if (caller.sealedLoad) {
      return yield* toolError(
        "capability_denied",
        `Home checks have no access to ${MAC_CALENDAR_LABEL}.`,
      );
    }
    const changes = yield* callerChanges.forThread(caller.threadId);
    if (changes === "botNote" || changes === "botWaiting") {
      return yield* toolError(
        "capability_denied",
        `Home checks have no access to ${MAC_CALENDAR_LABEL}.`,
      );
    }
    // The selection before the grant: a calendar selected again leaves every choice before it is
    // saved, so a choice read after a selection that has it no longer holds a stale entry.
    const stored = yield* settings.getSettings.pipe(
      Effect.map((current) => current.macCalendar),
      Effect.mapError(() =>
        toolError("orchestration_error", `${MAC_CALENDAR_LABEL} could not be read. Try again.`),
      ),
    );
    const access = yield* turns
      .mcpAccessForThreadId(caller.threadId)
      .pipe(
        Effect.mapError(() =>
          toolError("orchestration_error", "This Bot's grants could not be read. Try again."),
        ),
      );
    if (access._tag !== "bot" || !access.connectionIds.includes(MAC_CALENDAR_CONNECTION_ID)) {
      return yield* toolError("capability_denied", NOT_GRANTED);
    }
    if (!stored.enabled) {
      return yield* toolError(
        "capability_denied",
        `${MAC_CALENDAR_LABEL} is turned off in Settings → MCP connections.`,
      );
    }
    if (stored.calendars.length === 0) {
      return yield* toolError(
        "capability_denied",
        `No calendars are selected for ${MAC_CALENDAR_LABEL}. The user selects them in Settings → MCP connections.`,
      );
    }
    const shared = macCalendarsForBot(stored.calendars, access.calendarIds);
    if (shared.length === 0) {
      return yield* toolError(
        "capability_denied",
        `No calendars are chosen for this Bot. The user chooses them in the Bot's settings.`,
      );
    }
    const start = calendarBound(input.start);
    const end = calendarBound(input.end);
    if (start === undefined || end === undefined) {
      return yield* toolError(
        "invalid_request",
        "start and end must be dates (YYYY-MM-DD, midnight on this Mac) or RFC 3339 timestamps with seconds and an offset.",
      );
    }
    if (end.at <= start.at || end.at - start.at > MAX_READ_WINDOW_MS) {
      return yield* toolError(
        "invalid_request",
        "end must be after start, at most 92 days later. Split longer ranges.",
      );
    }
    const limit = input.limit ?? DEFAULT_EVENT_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_EVENT_LIMIT) {
      return yield* toolError("invalid_request", "limit must be an integer from 1 to 250.");
    }
    const details = input.details === true;
    const needsCurrentHelper =
      details || end.at - start.at > LEGACY_READ_WINDOW_MS || limit > LEGACY_EVENT_LIMIT;
    // An older helper refuses the longer bounds and ignores `details`; neither states a protocol.
    const outdated = (protocol: number | undefined) =>
      needsCurrentHelper && (protocol ?? 1) < READ_PROTOCOL;
    const helperOutdated = toolError(
      "orchestration_error",
      "The T3 Calendar Helper on this Mac is out of date: it reads at most 14 days and 100 events, without details. Tell the user to update it. Until then, stay within those limits.",
    );
    const selected = new Map(shared.map((calendar) => [calendar.id, calendar]));
    const requested =
      input.calendar_ids === undefined ? undefined : [...new Set(input.calendar_ids)];
    const outside = requested?.filter((id) => !selected.has(id)) ?? [];
    if (requested?.length === 0 || outside.length > 0) {
      return yield* toolError(
        "capability_denied",
        `Only the calendars the user shared with this Bot can be read: ${shared
          .map((calendar) => `"${calendar.title}" (${calendar.id})`)
          .join(", ")}.`,
      );
    }
    const calendars =
      requested === undefined
        ? shared
        : requested.flatMap((id) => {
            const calendar = selected.get(id);
            return calendar === undefined ? [] : [calendar];
          });
    const availability = yield* helper.availability;
    if (availability !== "available") {
      return yield* toolError(
        "orchestration_error",
        availability === "unsupported"
          ? `${MAC_CALENDAR_LABEL} needs macOS 14 or later.`
          : "The T3 Calendar Helper is not installed on this Mac. Tell the user.",
      );
    }
    const response = yield* call(
      {
        command: "list-events",
        start: start.text,
        end: end.text,
        calendarIds: calendars.map((calendar) => calendar.id),
        limit,
        ...(details ? { details } : {}),
      },
      READ_TIMEOUT,
    ).pipe(
      Effect.mapError((failure) =>
        failure.reason === "invalid-request" && outdated(failure.protocol)
          ? helperOutdated
          : failure.reason === "not-authorized"
            ? toolError(
                "orchestration_error",
                "T3 Calendar Helper has no Full Access to Calendars on this Mac. Tell the user to connect Calendar in Settings → MCP connections on the Mac.",
              )
            : failure.reason === "unknown-calendar"
              ? toolError(
                  "orchestration_error",
                  "A selected calendar is no longer on this Mac. Tell the user to review the selection in Settings → MCP connections.",
                )
              : failure.reason === "invalid-request"
                ? toolError("invalid_request", "The calendar helper refused these bounds.")
                : toolError(
                    "orchestration_error",
                    "The calendar helper did not answer. Try again later.",
                  ),
      ),
    );
    if (!("events" in response)) {
      return yield* toolError(
        "orchestration_error",
        "The calendar helper did not answer. Try again later.",
      );
    }
    if (outdated(response.protocol)) return yield* helperOutdated;
    const mayWrite =
      changes === "allowed" &&
      caller.subagent !== true &&
      access.direct !== undefined &&
      access.levels?.[MAC_CALENDAR_CONNECTION_ID] === "read-write";
    const permitted = new Map(
      calendars.map((calendar) => [calendar.id, calendar.allowWrite === true]),
    );
    return withinResultBudget({
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      calendars: calendars.map(({ id, title, allowWrite }) => ({
        id,
        title,
        ...(mayWrite && allowWrite === true ? { writable: true } : {}),
      })),
      events: response.events.items
        .filter((event) => permitted.has(event.calendar.id))
        .map((event) => (details ? event : basicEvent(event)))
        .map(({ reference, revision, ...event }) => ({
          ...event,
          ...(mayWrite &&
          permitted.get(event.calendar.id) === true &&
          reference !== undefined &&
          revision !== undefined
            ? { reference, revision }
            : {}),
        })),
      truncated: response.events.truncated === true,
    });
  });

  const writeUnavailable = () =>
    toolError(
      "orchestration_error",
      "Calendar write state could not be read. Check the calendar before retrying.",
    );
  const unknownOutcome = () =>
    toolError(
      "orchestration_error",
      "The write outcome is unknown. Check the calendar using list_events before trying a different change.",
    );

  const writeAccess = Effect.fn("MacCalendar.writeAccess")(function* (caller: CalendarCaller) {
    if (
      caller.sealedLoad ||
      caller.subagent === true ||
      (yield* callerChanges.forThread(caller.threadId)) !== "allowed"
    ) {
      return yield* toolError("capability_denied", "Calendar writes are unavailable in this turn.");
    }
    // The selection before the grant, as in listEvents.
    const stored = yield* readSettings.pipe(Effect.mapError(writeUnavailable));
    const access = yield* turns
      .mcpAccessForThreadId(caller.threadId)
      .pipe(Effect.mapError(writeUnavailable));
    if (
      access._tag !== "bot" ||
      access.direct === undefined ||
      !access.connectionIds.includes(MAC_CALENDAR_CONNECTION_ID) ||
      access.levels?.[MAC_CALENDAR_CONNECTION_ID] !== "read-write"
    ) {
      return yield* toolError(
        "capability_denied",
        "This Bot needs a Read and write calendar grant.",
      );
    }
    const calendars = macCalendarsForBot(stored.calendars, access.calendarIds);
    if (!stored.enabled || !calendars.some((calendar) => calendar.allowWrite === true)) {
      return yield* toolError(
        "capability_denied",
        "None of this Bot's calendars allows changes. The user allows them in Settings → MCP connections and chooses them in the Bot's settings.",
      );
    }
    return { botId: access.botId, direct: access.direct, calendars };
  });
  const canWrite = (caller: CalendarCaller) =>
    writeAccess(caller).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

  const mutate = Effect.fn("MacCalendar.mutate")(
    function* (caller: CalendarCaller, mutation: CalendarMutation) {
      const access = yield* writeAccess(caller);
      const turn = yield* writes
        .currentTurn(caller.threadId)
        .pipe(Effect.mapError(writeUnavailable));
      if (turn === undefined) {
        return yield* toolError(
          "capability_denied",
          "An active Bot turn is required to change a calendar.",
        );
      }
      const { kind, input } = mutation;
      const calendarId =
        mutation.kind === "create" ? mutation.input.calendar_id : mutation.input.target.calendar_id;
      if (
        !access.calendars.some(
          (calendar) => calendar.id === calendarId && calendar.allowWrite === true,
        )
      ) {
        return yield* toolError(
          "capability_denied",
          "This Bot may not change this calendar. Use a calendar marked writable by list_events.",
        );
      }
      if ((yield* helper.availability) !== "available") {
        return yield* toolError(
          "orchestration_error",
          "The T3 Calendar Helper is unavailable on this Mac.",
        );
      }
      if ("span" in input && input.span !== undefined && input.span !== "this_event") {
        return yield* toolError(
          "invalid_request",
          "Only one event, or one occurrence of a series, can be changed or deleted. Changing a whole series or this and future events is up to the user in Calendar. No change was made.",
        );
      }
      const range = "range" in input ? input.range : undefined;
      const title = "title" in input ? input.title : undefined;
      const time = range === undefined ? undefined : normalizeWriteRange(range);
      const fields =
        mutation.kind === "delete" ? {} : writeFields(mutation.input, kind === "create");
      const hasFields = Object.keys(fields).length > 0;
      if (
        (range !== undefined && time === undefined) ||
        (kind === "update" && time === undefined && title === undefined && !hasFields)
      ) {
        return yield* toolError(
          "invalid_request",
          "Supply a title, valid start and end bounds in one time zone, a location, notes or reminders.",
        );
      }
      const series =
        mutation.kind === "create" && mutation.input.repeat !== undefined && time !== undefined
          ? seriesRule(mutation.input.repeat, time.start.at)
          : undefined;
      if (series !== undefined && "error" in series) {
        return yield* toolError("invalid_request", series.error);
      }
      const rule = series?.rule;
      const target = mutation.kind === "create" ? undefined : mutation.input.target;
      const anchor = target === undefined ? undefined : calendarBound(target.event_start);
      if (target !== undefined && anchor === undefined) {
        return yield* toolError("invalid_request", "Use the event start returned by list_events.");
      }
      const owned =
        target === undefined
          ? undefined
          : yield* writes
              .ownerMarker(access.botId, calendarId, target.reference)
              .pipe(Effect.mapError(writeUnavailable));
      const canChangeOthers = turn.startedByUser && access.direct === "home";
      // An occurrence has its own reference, so a Bot's series is proven by the helper instead.
      const seriesMarkers =
        target === undefined || owned !== undefined || canChangeOthers
          ? []
          : yield* writes
              .seriesMarkers(access.botId, calendarId)
              .pipe(Effect.mapError(writeUnavailable));
      if (
        target !== undefined &&
        owned === undefined &&
        !canChangeOthers &&
        seriesMarkers.length === 0
      ) {
        return yield* toolError("capability_denied", NOT_OWNED);
      }

      const needsCurrentHelper = hasFields || rule !== undefined;
      const fingerprint = yield* digest
        .digest(
          Digest.sha256,
          new TextEncoder().encode(
            encodeRequest([
              kind,
              calendarId,
              title,
              time?.start.at,
              time?.end.at,
              time?.allDay,
              time?.timeZone,
              target?.reference,
              target?.revision,
              anchor?.at,
              // Only when used, so a write without them keeps its earlier receipt key.
              ...(needsCurrentHelper ? [fields, rule ?? null] : []),
            ]),
          ),
        )
        .pipe(Effect.map(Hex.encode), Effect.mapError(writeUnavailable));
      const key = { runId: turn.budgetRunId, fingerprint };
      const marker = kind === "create" ? yield* random.uuidV4() : owned;
      // An older helper ignores fields and repeats, so it would write without them.
      if (needsCurrentHelper) {
        const status = yield* call({ command: "status" }, READ_TIMEOUT).pipe(
          Effect.mapError(() =>
            toolError(
              "orchestration_error",
              "The calendar helper did not answer. No change was made. Try again later.",
            ),
          ),
        );
        if (!("status" in status) || (status.protocol ?? 1) < HELPER_PROTOCOL) {
          return yield* toolError(
            "orchestration_error",
            "The T3 Calendar Helper on this Mac is out of date: it cannot set locations, notes, reminders or repeats. No change was made. Tell the user to update it; until then, write events without those.",
          );
        }
      }
      // An older helper ignores `seriesMarkers`; a marker no event carries makes it refuse.
      const requiredMarker = canChangeOthers
        ? undefined
        : (owned ?? (seriesMarkers.length > 0 ? yield* random.uuidV4() : undefined));
      const reserved = yield* writes
        .reserve({ ...key, botId: access.botId, calendarId })
        .pipe(Effect.mapError(writeUnavailable));
      if (reserved.kind === "limit") {
        return yield* toolError(
          "capability_denied",
          "A Bot can make at most three calendar writes per turn.",
        );
      }
      if (reserved.kind === "existing") {
        if (reserved.result === null) return yield* unknownOutcome();
        const previous = decodeWrite(reserved.result);
        if (Option.isNone(previous)) return yield* unknownOutcome();
        return "_tag" in previous.value ? yield* previous.value : previous.value;
      }

      const response = yield* call(
        {
          command: "mutate-event",
          mutation: {
            kind,
            calendarId,
            ...(kind === "create" ? { marker } : {}),
            title,
            ...(time === undefined
              ? {}
              : {
                  range: {
                    start: time.start.text,
                    end: time.end.text,
                    allDay: time.allDay,
                    timeZone: time.timeZone,
                  },
                }),
            ...(target === undefined
              ? {}
              : {
                  target: {
                    reference: target.reference,
                    revision: target.revision,
                    start: anchor?.text,
                    requiredMarker,
                    ...(seriesMarkers.length > 0 ? { seriesMarkers } : {}),
                  },
                }),
            ...(hasFields ? { fields } : {}),
            ...(rule === undefined ? {} : { repeat: rule }),
          },
        },
        READ_TIMEOUT,
      ).pipe(
        Effect.catch((failure) =>
          Effect.gen(function* () {
            if (failure.reason === "failed") return yield* unknownOutcome();
            const error = calendarWriteRefusal(failure.reason, failure.protocol);
            yield* writes
              .complete(key, encodeRequest(error), undefined, true)
              .pipe(Effect.mapError(unknownOutcome));
            return yield* error;
          }),
        ),
      );
      if (!("mutation" in response)) return yield* unknownOutcome();
      const event = response.mutation.event;
      if (
        kind !== "delete" &&
        (event?.calendar.id !== calendarId ||
          event.reference === undefined ||
          event.revision === undefined)
      ) {
        return yield* unknownOutcome();
      }
      if (kind === "delete" && event !== undefined) return yield* unknownOutcome();
      const result = { deleted: kind === "delete", ...(event === undefined ? {} : { event }) };
      yield* writes
        .complete(
          key,
          encodeRequest(result),
          marker !== undefined && event?.reference !== undefined
            ? { marker, reference: event.reference, series: rule !== undefined }
            : undefined,
        )
        .pipe(Effect.mapError(unknownOutcome));
      return result;
    },
    (effect) => writeLock.withPermits(1)(effect),
  );

  return MacCalendar.of({ summary, inspect, setup, update, listEvents, canWrite, mutate });
});

export const layer = Layer.effect(MacCalendar, make);
