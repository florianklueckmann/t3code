import {
  BotId,
  MAC_CALENDAR_CONNECTION_ID,
  type MacCalendarAvailability,
  McpConnectionId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import type * as BotTurnContextModule from "../bots/BotTurnContext.ts";
import * as BotTurnContext from "../bots/BotTurnContext.ts";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as McpCallerChanges from "../mcp/McpCallerChanges.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CalendarWriteStore from "./CalendarWriteStore.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as MacCalendar from "./MacCalendar.ts";
import * as MacCalendarHelper from "./MacCalendarHelper.ts";

const threadId = ThreadId.make("thread-calendar");
const caller = { threadId, sealedLoad: false };
const work = { id: "cal-work", title: "Work" };
const family = { id: "cal-family", title: "Family" };
const otherMail = McpConnectionId.make("1a1a1a1a-0000-4000-8000-00000000001a");

const granted: BotTurnContextModule.BotMcpAccess = {
  _tag: "bot",
  botId: BotId.make("bot-calendar"),
  botName: "Planner",
  connectionIds: [MAC_CALENDAR_CONNECTION_ID],
  ownCodexMcpServers: false,
};
const notGranted: BotTurnContextModule.BotMcpAccess = { ...granted, connectionIds: [otherMail] };

const eventsResponse = JSON.stringify({
  events: {
    items: [
      {
        title: "Standup",
        calendar: work,
        start: "2026-11-18T09:00:00+01:00",
        end: "2026-11-18T09:15:00+01:00",
        allDay: false,
        timeZone: "Europe/Berlin",
        reference: "opaque",
      },
      {
        title: "Holiday",
        calendar: family,
        start: "2026-11-18",
        end: "2026-11-19",
        allDay: true,
        timeZone: "Europe/Berlin",
        reference: "opaque-2",
      },
    ],
    truncated: true,
  },
});

type Answer = string | undefined | "never" | "fail";

/** A helper that answers each request from `answer`, records what it was sent and can fail. */
const harness = Effect.fn("MacCalendarTest.harness")(function* (options: {
  readonly availability?: MacCalendarAvailability;
  readonly answer: (request: Record<string, unknown>) => Answer;
  readonly access?: ReadonlyArray<BotTurnContextModule.BotMcpAccess>;
  readonly changes?: McpCallerChanges.McpCallerChangesValue;
  readonly enabled?: boolean;
  readonly calendars?: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly allowWrite?: boolean;
  }>;
  readonly writes?: Partial<CalendarWriteStore.CalendarWriteStore["Service"]>;
}) {
  const requests = yield* Ref.make<ReadonlyArray<Record<string, unknown>>>([]);
  const accessQueue = yield* Ref.make(options.access ?? [granted]);
  const helper = Layer.succeed(
    MacCalendarHelper.MacCalendarHelper,
    MacCalendarHelper.MacCalendarHelper.of({
      availability: Effect.succeed(options.availability ?? "available"),
      exchange: (text) =>
        Effect.gen(function* () {
          const request = JSON.parse(text) as Record<string, unknown>;
          yield* Ref.update(requests, (all) => [...all, request]);
          const answer = options.answer(request);
          if (answer === "never") return yield* Effect.never;
          if (answer === "fail") return yield* new MacCalendarHelper.MacCalendarHelperError({});
          return answer;
        }),
    }),
  );
  const turns = Layer.mock(BotTurnContext.BotTurnContext)({
    mcpAccessForThreadId: () =>
      Ref.modify(accessQueue, (queue) => [
        queue[0] ?? { _tag: "none" as const },
        queue.length > 1 ? queue.slice(1) : queue,
      ]),
  });
  const changes = Layer.succeed(
    McpCallerChanges.McpCallerChanges,
    McpCallerChanges.McpCallerChanges.of({
      canReadThread: () => Effect.succeed(true),
      forThread: () => Effect.succeed(options.changes ?? "allowed"),
    }),
  );
  const calendar = yield* MacCalendar.MacCalendar.pipe(
    Effect.provide(
      MacCalendar.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            helper,
            turns,
            changes,
            Layer.mock(CalendarWriteStore.CalendarWriteStore)(options.writes ?? {}),
            NodeCrypto.layer,
          ),
        ),
        Layer.provide(
          ServerSettings.layerTest({
            macCalendar: {
              enabled: options.enabled ?? true,
              revision: 3,
              calendars: [...(options.calendars ?? [work, family])],
            },
          }),
        ),
      ),
    ),
  );
  return { calendar, requests: Ref.get(requests) };
});

const today = { start: "2026-11-18", end: "2026-11-19" };
const refusal = <A, E extends { readonly code: string; readonly message: string }>(
  effect: Effect.Effect<A, E>,
) =>
  Effect.flip(effect).pipe(Effect.map((error) => ({ code: error.code, message: error.message })));

it.effect("reads the selected calendars for a granted Bot and passes `truncated` through", () =>
  Effect.gen(function* () {
    const { calendar, requests } = yield* harness({ answer: () => eventsResponse });
    const result = yield* calendar.listEvents(caller, today);
    assert.deepEqual(
      result.events.map((event) => [event.title, event.start, event.end, event.allDay]),
      [
        ["Standup", "2026-11-18T09:00:00+01:00", "2026-11-18T09:15:00+01:00", false],
        ["Holiday", "2026-11-18", "2026-11-19", true],
      ],
    );
    assert.isTrue(result.truncated);
    assert.notProperty(result.events[0] ?? {}, "reference");
    assert.deepEqual(result.calendars, [work, family]);
    const [sent] = yield* requests;
    assert.equal(sent?.command, "list-events");
    assert.deepEqual(sent?.calendarIds, [work.id, family.id]);
    assert.equal(sent?.limit, 50);
    // A bare date is midnight on this Mac, with its offset.
    assert.match(String(sent?.start), /^2026-11-18T00:00:00[+-]\d{2}:\d{2}$/);
    // The request an older helper knows, answered without a protocol, as it answers.
    assert.deepEqual(Object.keys(sent ?? {}), ["command", "start", "end", "calendarIds", "limit"]);
  }),
);

it.effect.each([
  ["a Bot without the grant", { access: [notGranted] }, "is not granted to this Bot"],
  ["a thread of no Bot", { access: [{ _tag: "none" as const }] }, "is not granted to this Bot"],
  ["a Home check", { changes: "botNote" as const }, "Home checks have no access"],
  ["a Home Waiting check", { changes: "botWaiting" as const }, "Home checks have no access"],
  ["a turned-off connection", { enabled: false }, "is turned off"],
  ["no selected calendars", { calendars: [] }, "No calendars are selected"],
  [
    "a Bot whose choice left the selection",
    { access: [{ ...granted, calendarIds: ["cal-retired"] }] },
    "No calendars are chosen for this Bot",
  ],
] as const)("refuses %s without asking the helper", ([, options, message]) =>
  Effect.gen(function* () {
    const { calendar, requests } = yield* harness({ ...options, answer: () => eventsResponse });
    const error = yield* refusal(calendar.listEvents(caller, today));
    assert.equal(error.code, "capability_denied");
    assert.include(error.message, message);
    assert.deepEqual(yield* requests, []);
  }),
);

it.effect("refuses a sealed load whatever its grants", () =>
  Effect.gen(function* () {
    const { calendar, requests } = yield* harness({ answer: () => eventsResponse });
    const error = yield* refusal(calendar.listEvents({ threadId, sealedLoad: true }, today));
    assert.include(error.message, "Home checks have no access");
    assert.deepEqual(yield* requests, []);
  }),
);

it.effect("reads in a No changes run, which is read-only", () =>
  Effect.gen(function* () {
    const { calendar } = yield* harness({ changes: "none", answer: () => eventsResponse });
    assert.lengthOf((yield* calendar.listEvents(caller, today)).events, 2);
  }),
);

it.effect("refuses after the grant is revoked, on the next call", () =>
  Effect.gen(function* () {
    const { calendar, requests } = yield* harness({
      access: [granted, notGranted],
      answer: () => eventsResponse,
    });
    yield* calendar.listEvents(caller, today);
    const error = yield* refusal(calendar.listEvents(caller, today));
    assert.include(error.message, "is not granted to this Bot");
    assert.lengthOf(yield* requests, 1);
  }),
);

it.effect("refuses calendars outside the selection and reads a subset inside it", () =>
  Effect.gen(function* () {
    const { calendar, requests } = yield* harness({
      calendars: [work],
      answer: () => eventsResponse,
    });
    const outside = yield* refusal(
      calendar.listEvents(caller, { ...today, calendar_ids: [work.id, family.id] }),
    );
    assert.equal(outside.code, "capability_denied");
    assert.include(outside.message, `"Work" (${work.id})`);
    assert.deepEqual(yield* requests, []);
    yield* calendar.listEvents(caller, { ...today, calendar_ids: [work.id] });
    assert.deepEqual((yield* requests)[0]?.calendarIds, [work.id]);
  }),
);

it.effect("gives each Bot only the selected calendars it chose", () =>
  Effect.gen(function* () {
    const workBot = { ...granted, calendarIds: [work.id] };
    const familyBot = { ...granted, botId: BotId.make("bot-family"), calendarIds: [family.id] };
    const { calendar, requests } = yield* harness({
      access: [workBot, familyBot, familyBot, workBot],
      answer: () => eventsResponse,
    });
    const workRead = yield* calendar.listEvents(caller, today);
    assert.deepEqual(workRead.calendars, [work]);
    assert.deepEqual(
      workRead.events.map((event) => event.title),
      ["Standup"],
    );
    const familyRead = yield* calendar.listEvents(caller, today);
    assert.deepEqual(familyRead.calendars, [family]);
    assert.deepEqual(
      familyRead.events.map((event) => event.title),
      ["Holiday"],
    );
    assert.deepEqual(
      (yield* requests).map((request) => request.calendarIds),
      [[work.id], [family.id]],
    );
    for (const outside of [work.id, family.id]) {
      const refused = yield* refusal(
        calendar.listEvents(caller, { ...today, calendar_ids: [outside] }),
      );
      assert.equal(refused.code, "capability_denied");
      assert.notInclude(refused.message, outside === work.id ? "Work" : "Family");
    }
    assert.lengthOf(yield* requests, 2);
  }),
);

it.effect.each([
  ["no offset", { start: "2026-11-18T09:00:00", end: "2026-11-19" }],
  ["an impossible date", { start: "2026-02-29", end: "2026-03-02" }],
  ["an impossible offset date", { start: "2026-02-29T23:00:00-10:00", end: "2026-03-02" }],
  ["end before start", { start: "2026-11-19", end: "2026-11-18" }],
  ["more than 92 days", { start: "2026-11-01", end: "2027-02-02" }],
  ["a limit above 250", { ...today, limit: 251 }],
] as const)("refuses bounds with %s", ([, input]) =>
  Effect.gen(function* () {
    const { calendar, requests } = yield* harness({ answer: () => eventsResponse });
    assert.equal((yield* refusal(calendar.listEvents(caller, input))).code, "invalid_request");
    assert.deepEqual(yield* requests, []);
  }),
);

const plainEvent = (index: number) => ({
  title: `Event ${index}`,
  calendar: work,
  start: "2026-11-18T14:00:00+01:00",
  end: "2026-11-18T15:00:00+01:00",
  allDay: false,
  timeZone: "Europe/Berlin",
});
const detailed = {
  ...plainEvent(0),
  title: "Team sync",
  location: "Room 4.2",
  url: "https://example.com/call",
  organizer: { name: "Ana", email: "ana@example.com" },
  attendees: [{ name: "Ben", status: "tentative" }],
  attendeesTruncated: true,
  notes: "Agenda",
  notesTruncated: true,
  reminders: [10, 60],
};
const currentEvents = (items: ReadonlyArray<object>) =>
  JSON.stringify({ protocol: 2, events: { items } });
const invalidRequest = (protocol?: number) =>
  JSON.stringify({
    ...(protocol === undefined ? {} : { protocol }),
    error: { code: "invalidRequest" },
  });
const ninetyTwoDays = { start: "2026-11-01T00:00:00Z", end: "2027-02-01T00:00:00Z" };

it.effect("reads 92 days, 250 events and event details from a current helper", () =>
  Effect.gen(function* () {
    const { calendar, requests } = yield* harness({ answer: () => currentEvents([detailed]) });
    const result = yield* calendar.listEvents(caller, {
      ...ninetyTwoDays,
      limit: 250,
      details: true,
    });
    assert.deepEqual(result.events, [detailed]);
    const [sent] = yield* requests;
    assert.equal(sent?.details, true);
    assert.equal(sent?.limit, 250);
  }),
);

it.effect.each([
  [
    "a range over 14 days",
    { start: "2026-11-01T00:00:00Z", end: "2026-11-20T00:00:00Z" },
    invalidRequest(),
  ],
  ["a limit over 100", { ...today, limit: 150 }, invalidRequest()],
  // An older helper ignores `details` and answers without them or a protocol.
  ["details", { ...today, details: true }, eventsResponse],
] as const)("tells the model to have an older helper updated for %s", ([, input, answer]) =>
  Effect.gen(function* () {
    const { calendar } = yield* harness({ answer: () => answer });
    const error = yield* refusal(calendar.listEvents(caller, input));
    assert.equal(error.code, "orchestration_error");
    assert.include(error.message, "out of date");
    assert.include(error.message, "update it");
  }),
);

it.effect("reports a refusal as one when the call needs no update or the helper is current", () =>
  Effect.gen(function* () {
    const older = yield* harness({ answer: () => invalidRequest() });
    const withinOldLimits = yield* refusal(older.calendar.listEvents(caller, today));
    const current = yield* harness({ answer: () => invalidRequest(2) });
    const longRange = yield* refusal(current.calendar.listEvents(caller, ninetyTwoDays));
    for (const error of [withinOldLimits, longRange]) {
      assert.equal(error.code, "invalid_request");
      assert.include(error.message, "refused these bounds");
    }
  }),
);

it.effect("rejects an invalid date even when details are requested on an old helper", () =>
  Effect.gen(function* () {
    const { calendar } = yield* harness({ answer: () => invalidRequest() });
    const error = yield* refusal(
      calendar.listEvents(caller, {
        start: "2026-02-30T00:00:00Z",
        end: "2026-03-05T00:00:00Z",
        details: true,
      }),
    );
    assert.equal(error.code, "invalid_request");
  }),
);

it.effect("keeps event details out of a basic read when a helper supplies them anyway", () =>
  Effect.gen(function* () {
    const { calendar } = yield* harness({ answer: () => currentEvents([detailed]) });
    const result = yield* calendar.listEvents(caller, { ...today, details: false });
    assert.deepEqual(result.events, [{ ...plainEvent(0), title: detailed.title }]);
  }),
);

function deliveredBytes(result: object) {
  const text = JSON.stringify(result);
  const response = { isError: false, structuredContent: result, content: [{ type: "text", text }] };
  return new TextEncoder().encode(JSON.stringify(response)).length;
}

it.effect("cuts notes, then guest lists, then the last events to fit one result", () =>
  Effect.gen(function* () {
    const guests = Array.from({ length: 50 }, (_, index) => ({
      name: `Guest ${index}`,
      email: `guest${index}@example.com`,
      status: "accepted",
    }));
    const event = (index: number) => ({
      ...plainEvent(index),
      attendees: guests,
      notes: "n".repeat(2_000),
    });
    const read = (items: ReadonlyArray<object>) =>
      Effect.gen(function* () {
        const { calendar } = yield* harness({ answer: () => currentEvents(items) });
        return yield* calendar.listEvents(caller, { ...today, limit: 250, details: true });
      });

    // Only notes go, from the last event back.
    const some = yield* read(Array.from({ length: 8 }, (_, index) => event(index)));
    assert.isAtMost(deliveredBytes(some), 80_000);
    assert.lengthOf(some.events, 8);
    assert.isFalse(some.truncated);
    assert.isDefined(some.events[0]?.notes);
    assert.isUndefined(some.events.at(-1)?.notes);
    assert.isTrue(some.events.at(-1)?.notesTruncated);
    assert.isTrue(some.events.every((entry) => entry.attendees?.length === 50));

    // Every note goes, then guest lists from the end.
    const many = yield* read(Array.from({ length: 140 }, (_, index) => event(index)));
    assert.isAtMost(deliveredBytes(many), 80_000);
    assert.lengthOf(many.events, 140);
    assert.isTrue(many.events.every((entry) => entry.notes === undefined && entry.notesTruncated));
    assert.lengthOf(many.events[0]?.attendees ?? [], 50);
    assert.isTrue(many.events.at(-1)?.attendeesTruncated);
    assert.isFalse(many.truncated);

    // Long titles alone: the last events go and the result says so.
    const titled = yield* read(
      Array.from({ length: 250 }, (_, index) => ({
        ...plainEvent(index),
        title: `${index} ${"t".repeat(490)}`,
      })),
    );
    assert.isAtMost(deliveredBytes(titled), 80_000);
    assert.isBelow(titled.events.length, 250);
    assert.isTrue(titled.truncated);
    assert.equal(titled.events[0]?.title.split(" ")[0], "0");
  }),
);

it.effect("fits a multibyte calendar result in the budget after MCP wraps it", () =>
  Effect.gen(function* () {
    const attendees = Array.from({ length: 50 }, (_, index) => ({
      name: `会議 ${index}`,
      email: `guest${index}@example.test`,
      status: "accepted",
    }));
    const items = Array.from({ length: 250 }, (_, index) => ({
      ...plainEvent(index),
      notes: '🌒"'.repeat(1_000),
      attendees,
    }));
    const { calendar } = yield* harness({ answer: () => currentEvents(items) });
    const result = yield* calendar.listEvents(caller, { ...today, limit: 250, details: true });
    const text = JSON.stringify(result);
    const bytes = (json: string) => new TextEncoder().encode(json).length;
    assert.isAtMost(bytes(text), 80_000);
    assert.isAbove(result.events.length, 0);
    assert.isBelow(result.events.length, 250);
    assert.isTrue(result.truncated);
    assert.isTrue(result.events.every((event) => event.notesTruncated));
    assert.isTrue(result.events.at(-1)?.attendeesTruncated);

    // Effect's registerToolkit serializes the same success value as an object and as text.
    const response = {
      isError: false,
      structuredContent: result,
      content: [{ type: "text", text }],
    };
    assert.isAtMost(bytes(JSON.stringify(response)), 80_000);
  }),
);

it.effect("drops one oversized event and reports the omitted match", () =>
  Effect.gen(function* () {
    const event = { ...plainEvent(0), location: "🌒".repeat(21_000) };
    const { calendar } = yield* harness({ answer: () => currentEvents([event]) });
    const result = yield* calendar.listEvents(caller, { ...today, details: true });
    assert.isAtMost(new TextEncoder().encode(JSON.stringify(result)).length, 80_000);
    assert.deepEqual(result.events, []);
    assert.isTrue(result.truncated);
  }),
);

it.effect("keeps an event that fits exactly after dropping its notes", () =>
  Effect.gen(function* () {
    const event = { ...plainEvent(0), location: "", notesTruncated: true };
    const { calendar: baseline } = yield* harness({ answer: () => currentEvents([event]) });
    const emptyLocation = yield* baseline.listEvents(caller, { ...today, details: true });
    const location = "x".repeat((80_000 - deliveredBytes(emptyLocation)) / 2);
    const { calendar } = yield* harness({
      answer: () => currentEvents([{ ...event, location, notes: "Retain the event" }]),
    });
    const result = yield* calendar.listEvents(caller, { ...today, details: true });
    assert.lengthOf(result.events, 1);
    assert.isTrue(result.events[0]?.notesTruncated);
    assert.isFalse(result.truncated);
    assert.equal(deliveredBytes(result), 80_000);
  }),
);

const helperFailures: ReadonlyArray<
  readonly [
    string,
    { readonly availability?: MacCalendarAvailability; readonly answer?: () => Answer },
    string,
  ]
> = [
  ["is not installed", { availability: "helper-missing" }, "not installed"],
  [
    "has no Full Access",
    { answer: () => JSON.stringify({ error: { code: "notAuthorized" } }) },
    "no Full Access",
  ],
  [
    "lost a selected calendar",
    { answer: () => JSON.stringify({ error: { code: "unknownCalendar" } }) },
    "no longer on this Mac",
  ],
  ["writes no response", { answer: () => undefined }, "did not answer"],
  ["writes an empty response", { answer: () => " \n" }, "did not answer"],
  ["writes a malformed response", { answer: () => '{"events":' }, "did not answer"],
  [
    "writes another command's response",
    { answer: () => '{"status":{"authorization":"fullAccess"}}' },
    "did not answer",
  ],
  ["fails to launch", { answer: () => "fail" }, "did not answer"],
];

it.effect.each(helperFailures)("fails a read when the helper %s", ([, options, message]) =>
  Effect.gen(function* () {
    const { calendar } = yield* harness({ answer: () => eventsResponse, ...options });
    const error = yield* refusal(calendar.listEvents(caller, today));
    assert.equal(error.code, "orchestration_error");
    assert.include(error.message, message);
  }),
);

it.effect("gives up on a helper that does not answer in time", () =>
  Effect.gen(function* () {
    const { calendar } = yield* harness({ answer: () => "never" });
    const read = yield* Effect.forkChild(refusal(calendar.listEvents(caller, today)));
    yield* TestClock.adjust("41 seconds");
    const error = yield* Fiber.join(read);
    assert.include(error.message, "did not answer");
  }),
);

it.effect("inspects the permission and lists calendars only with Full Access", () =>
  Effect.gen(function* () {
    const items = [{ ...work, sourceName: "me@example.test", writable: true }];
    const answers: Record<string, string> = {
      status: JSON.stringify({ status: { authorization: "notDetermined" } }),
      "list-calendars": JSON.stringify({ calendars: { items } }),
    };
    const { calendar, requests } = yield* harness({
      answer: (request) => answers[String(request.command)],
    });
    // A helper that states no protocol predates longer reads and details.
    assert.deepEqual(yield* calendar.inspect, {
      authorization: "notDetermined",
      calendars: [],
      helperOutdated: true,
    });
    assert.deepEqual(
      (yield* requests).map((request) => request.command),
      ["status"],
    );
    // Protocol 2 reads in full but predates write fields, repeats and occurrence writes.
    answers.status = JSON.stringify({ protocol: 2, status: { authorization: "fullAccess" } });
    assert.isTrue((yield* calendar.inspect).helperOutdated);
    answers.status = JSON.stringify({ protocol: 3, status: { authorization: "fullAccess" } });
    assert.deepEqual(yield* calendar.inspect, {
      authorization: "fullAccess",
      calendars: [{ ...work, sourceName: "me@example.test", writable: true }],
    });
  }),
);

it.effect("saves the Mac's selection and allows writing only to selected writable calendars", () =>
  Effect.gen(function* () {
    const items = [
      { id: work.id, title: "Work (renamed)", sourceName: "me@example.test", writable: true },
      { ...family, sourceName: "Fixtures", writable: false },
    ];
    const { calendar } = yield* harness({
      answer: () => JSON.stringify({ calendars: { items } }),
    });
    const unknown = yield* Effect.flip(
      calendar.update({ expectedRevision: 3, calendarIds: [work.id, "elsewhere"] }),
    );
    assert.equal(unknown.reason, "unknown-calendar");
    const saved = yield* calendar.update({ expectedRevision: 3, calendarIds: [work.id] });
    assert.deepEqual(saved.calendars, [{ id: work.id, title: "Work (renamed)" }]);
    assert.equal(saved.revision, 4);
    for (const calendarIds of [[work.id], [work.id, family.id]]) {
      const invalid = yield* Effect.flip(
        calendar.update({ expectedRevision: 4, calendarIds, writableCalendarIds: [family.id] }),
      );
      assert.equal(invalid.reason, "calendar-read-only");
    }
    const writable = yield* calendar.update({
      expectedRevision: 4,
      writableCalendarIds: [work.id],
    });
    assert.deepEqual(writable.calendars, [
      { id: work.id, title: "Work (renamed)", allowWrite: true },
    ]);
    const deselected = yield* calendar.update({ expectedRevision: 5, calendarIds: [] });
    assert.deepEqual(deselected.calendars, []);
    const stale = yield* Effect.flip(calendar.update({ expectedRevision: 3, enabled: false }));
    assert.equal(stale.reason, "revision-conflict");
  }),
);

it.effect("reports a Mac without the helper and never launches it for setup", () =>
  Effect.gen(function* () {
    const { calendar, requests } = yield* harness({
      availability: "helper-missing",
      answer: () => undefined,
    });
    assert.equal((yield* calendar.summary).availability, "helper-missing");
    assert.equal((yield* Effect.flip(calendar.setup)).reason, "helper-missing");
    assert.deepEqual(yield* requests, []);
  }),
);

const writableGrant: BotTurnContextModule.BotMcpAccess = {
  ...granted,
  direct: "home",
  levels: { [MAC_CALENDAR_CONNECTION_ID]: "read-write" },
};
const writableWork = { ...work, allowWrite: true };
const sampleEvent = {
  title: "Created in fixture",
  calendar: work,
  start: "2026-11-18T09:00:00+01:00",
  end: "2026-11-18T09:15:00+01:00",
  allDay: false,
  timeZone: "Europe/Berlin",
  reference: "created-ref",
  revision: "created-revision",
};
const create = {
  kind: "create",
  input: {
    calendar_id: work.id,
    title: sampleEvent.title,
    range: { start: sampleEvent.start, end: sampleEvent.end, time_zone: sampleEvent.timeZone },
  },
} as const;
const richCreate = {
  kind: "create",
  input: {
    ...create.input,
    location: "  Room 4.2 ",
    notes: "Bring slides",
    reminders: [30, 0, 30],
    repeat: { frequency: "weekly", weekdays: ["tuesday", "tuesday"], count: 6 },
  },
} as const;
const deleteOwned = {
  kind: "delete",
  input: {
    target: {
      calendar_id: work.id,
      reference: sampleEvent.reference,
      revision: sampleEvent.revision,
      event_start: sampleEvent.start,
    },
  },
} as const;
const turn = { budgetRunId: RunId.make("calendar-write-run"), startedByUser: false };
const database = Sqlite.layerMemory.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "calendar-writes-test-" })),
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(NodeCrypto.layer),
);
const ledger = CalendarWriteStore.layer.pipe(Layer.provideMerge(database));

it.effect("keeps unexpected helper details out of write results and their replay", () =>
  Effect.gen(function* () {
    const writes = yield* CalendarWriteStore.CalendarWriteStore;
    const { calendar, requests } = yield* harness({
      access: [writableGrant],
      calendars: [writableWork],
      writes: { ...writes, currentTurn: () => Effect.succeed(turn) },
      answer: () =>
        JSON.stringify({
          protocol: 2,
          mutation: {
            event: {
              ...sampleEvent,
              notes: detailed.notes,
              attendees: [{ email: "guest@example.test", status: "accepted" }],
              location: detailed.location,
            },
          },
        }),
    });
    const created = yield* calendar.mutate(caller, create);
    const replayed = yield* calendar.mutate(caller, create);
    assert.lengthOf(yield* requests, 1);
    assert.deepEqual(
      [created, replayed],
      [
        { deleted: false, event: sampleEvent },
        { deleted: false, event: sampleEvent },
      ],
    );
  }).pipe(Effect.provide(ledger)),
);

it.effect(
  "replays confirmed results, proves routine ownership, and never retries an uncertain write",
  () =>
    Effect.gen(function* () {
      const writes = yield* CalendarWriteStore.CalendarWriteStore;
      const { calendar, requests } = yield* harness({
        access: [writableGrant],
        calendars: [writableWork, family],
        writes: { ...writes, currentTurn: () => Effect.succeed(turn) },
        answer: (request) => {
          const mutation = request.mutation as { readonly kind: string; readonly title: string };
          if (mutation.kind === "delete") return JSON.stringify({ mutation: {} });
          if (mutation.title === "Uncertain fixture") return undefined;
          return JSON.stringify({ mutation: { event: sampleEvent } });
        },
      });
      const unowned = {
        ...deleteOwned,
        input: { target: { ...deleteOwned.input.target, reference: "owner-event" } },
      };
      assert.equal((yield* refusal(calendar.mutate(caller, unowned))).code, "capability_denied");
      assert.deepEqual(yield* requests, []);
      const created = yield* calendar.mutate(caller, create);
      assert.deepEqual(yield* calendar.mutate(caller, create), created);
      const uncertain = { ...create, input: { ...create.input, title: "Uncertain fixture" } };
      for (let attempt = 0; attempt < 2; attempt++) {
        assert.include(
          (yield* refusal(calendar.mutate(caller, uncertain))).message,
          "outcome is unknown",
        );
      }
      assert.isTrue((yield* calendar.mutate(caller, deleteOwned)).deleted);
      const capped = yield* refusal(
        calendar.mutate(caller, {
          ...create,
          input: { ...create.input, title: "Fourth mutation" },
        }),
      );
      assert.include(capped.message, "at most three");
      const calls = (yield* requests).map((entry) => entry.mutation);
      assert.lengthOf(calls, 3);
      assert.nestedPropertyVal(
        calls[2],
        "target.requiredMarker",
        (calls[0] as { marker: string }).marker,
      );
    }).pipe(Effect.provide(ledger)),
);

it.effect.each([
  ["a read grant", { access: [granted] }],
  ["No changes", { changes: "none" as const }],
  ["a Home check", { changes: "botWaiting" as const }],
  ["an unselected calendar", { calendars: [work, { ...family, allowWrite: true }] }],
  [
    "a writable calendar outside the Bot's choice",
    {
      access: [{ ...writableGrant, calendarIds: [family.id] }],
      calendars: [writableWork, { ...family, allowWrite: true }],
    },
  ],
] as const)("refuses a calendar mutation with %s", ([, options]) =>
  Effect.gen(function* () {
    const { calendar, requests } = yield* harness({
      access: [writableGrant],
      calendars: [writableWork],
      writes: { currentTurn: () => Effect.succeed(turn) },
      answer: () => undefined,
      ...options,
    });
    for (const mutation of [create, richCreate]) {
      assert.equal((yield* refusal(calendar.mutate(caller, mutation))).code, "capability_denied");
    }
    assert.deepEqual(yield* requests, []);
  }),
);

/**
 * A helper at `protocol` that writes every mutation, or answers `refuse` for it. Below 3 it
 * refuses an unknown command as invalid before writing, as the old helpers do.
 */
const writingHelper =
  (protocol: number | undefined, refuse?: string) => (request: Record<string, unknown>) => {
    const versioned = protocol === undefined ? {} : { protocol };
    if ((protocol ?? 1) < 3 && request.command !== "mutate-event") {
      return JSON.stringify({ ...versioned, error: { code: "invalidRequest" } });
    }
    if (refuse !== undefined) return JSON.stringify({ ...versioned, error: { code: refuse } });
    const kind = (request.mutation as { readonly kind: string }).kind;
    return JSON.stringify({
      ...versioned,
      mutation: kind === "delete" ? {} : { event: sampleEvent },
    });
  };
/** Every write request sent, whichever command carried it. */
const mutations = (requests: ReadonlyArray<Record<string, unknown>>) =>
  requests.flatMap((request) =>
    request.command === "mutate-event" || request.command === "write-event"
      ? [request.mutation as Record<string, unknown>]
      : [],
  );
const updateOccurrence = (reference: string, fields: object = { title: "Moved" }) =>
  ({
    kind: "update",
    input: { target: { ...deleteOwned.input.target, reference }, ...fields },
  }) as const;
const userTurn = { ...turn, startedByUser: true };
/** Node rereads TZ on assignment; the server takes this zone as the Mac's. Returns the old one. */
function setHostZone(zone: string | undefined) {
  const previous = process.env.TZ;
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
  return previous;
}

it.effect("writes fields and a series once on a current helper, as one change", () =>
  Effect.gen(function* () {
    const writes = yield* CalendarWriteStore.CalendarWriteStore;
    const { calendar, requests } = yield* harness({
      access: [writableGrant],
      calendars: [writableWork],
      writes: { ...writes, currentTurn: () => Effect.succeed(turn) },
      answer: writingHelper(3),
    });
    const created = yield* calendar.mutate(caller, richCreate);
    assert.deepEqual(created, { deleted: false, event: sampleEvent });
    assert.deepEqual(yield* calendar.mutate(caller, richCreate), created);
    const [sent] = mutations(yield* requests);
    assert.deepEqual(sent?.fields, {
      location: "Room 4.2",
      notes: "Bring slides",
      reminders: [0, 30],
    });
    assert.deepEqual(sent?.repeat, { frequency: "weekly", count: 6, weekdays: ["tuesday"] });
    assert.lengthOf(mutations(yield* requests), 1);

    // Different fields under the same run are another write; the series was one of three.
    const other = (reminders: ReadonlyArray<number>) =>
      ({ ...richCreate, input: { ...richCreate.input, reminders } }) as const;
    yield* calendar.mutate(caller, other([15]));
    yield* calendar.mutate(caller, other([5]));
    assert.include((yield* refusal(calendar.mutate(caller, other([1])))).message, "at most three");
    assert.lengthOf(mutations(yield* requests), 3);
  }).pipe(Effect.provide(ledger)),
);

it.effect("replays a confirmed rich write after the helper is downgraded", () =>
  Effect.gen(function* () {
    const writes = yield* CalendarWriteStore.CalendarWriteStore;
    let protocol = 3;
    const { calendar, requests } = yield* harness({
      access: [writableGrant],
      calendars: [writableWork],
      writes: { ...writes, currentTurn: () => Effect.succeed(turn) },
      answer: (request) => writingHelper(protocol)(request),
    });
    const created = yield* calendar.mutate(caller, richCreate);
    protocol = 2;
    const replay = yield* Effect.result(calendar.mutate(caller, richCreate));
    assert.lengthOf(mutations(yield* requests), 1);
    assert.equal(replay._tag, "Success");
    if (replay._tag === "Success") assert.deepEqual(replay.success, created);
  }).pipe(Effect.provide(ledger)),
);

it.effect("sends a rich create in a form pre-v3 helpers cannot decode", () =>
  Effect.gen(function* () {
    const writes = yield* CalendarWriteStore.CalendarWriteStore;
    const { calendar, requests } = yield* harness({
      access: [writableGrant],
      calendars: [writableWork],
      writes: { ...writes, currentTurn: () => Effect.succeed(turn) },
      answer: writingHelper(3),
    });
    yield* calendar.mutate(caller, richCreate);
    const sent = yield* requests;
    assert.lengthOf(sent, 1);
    // A command neither older helper decodes, so they refuse it before writing anything.
    assert.notInclude(
      ["status", "setup", "list-calendars", "list-events", "mutate-event"],
      sent[0]?.command,
    );
    assert.equal(mutations(sent)[0]?.kind, "create");
  }).pipe(Effect.provide(ledger)),
);

it.effect("retries a refused occurrence after the helper is upgraded", () =>
  Effect.gen(function* () {
    const writes = yield* CalendarWriteStore.CalendarWriteStore;
    let answer = writingHelper(2, "unsupportedEvent");
    const { calendar, requests } = yield* harness({
      access: [writableGrant],
      calendars: [writableWork],
      writes: { ...writes, currentTurn: () => Effect.succeed(userTurn) },
      answer: (request) => answer(request),
    });
    const update = updateOccurrence("fixture-occurrence");
    const first = yield* refusal(calendar.mutate(caller, update));
    assert.equal(first.code, "orchestration_error");
    assert.include(first.message, "T3 Calendar Helper on this Mac is out of date");
    assert.include(first.message, "No change was made");
    answer = writingHelper(3);
    const retry = yield* Effect.result(calendar.mutate(caller, update));
    assert.equal(retry._tag, "Success");
    assert.lengthOf(mutations(yield* requests), 2);
  }).pipe(Effect.provide(ledger)),
);

it.effect("checks the grant right before a rich write and asks the helper nothing before it", () =>
  Effect.gen(function* () {
    const writes = yield* CalendarWriteStore.CalendarWriteStore;
    const access = [writableGrant];
    const { calendar, requests } = yield* harness({
      access,
      calendars: [writableWork],
      writes: { ...writes, currentTurn: () => Effect.succeed(turn) },
      answer: (request) => {
        access[0] = notGranted;
        return writingHelper(3)(request);
      },
    });
    yield* calendar.mutate(caller, richCreate);
    assert.deepEqual(
      (yield* requests).map((request) => request.command),
      ["write-event"],
    );
    // Revoked while the helper wrote: the next write is refused without asking it.
    const other = { ...richCreate, input: { ...richCreate.input, title: "Other" } } as const;
    assert.equal((yield* refusal(calendar.mutate(caller, other))).code, "capability_denied");
    assert.isFalse(yield* calendar.canWrite(caller));
    assert.lengthOf(yield* requests, 1);
  }).pipe(Effect.provide(ledger)),
);

it.effect.each([
  ["states no protocol", undefined],
  ["states protocol 2", 2],
] as const)(
  "never writes new fields to a helper that %s and writes basic events as before",
  ([, protocol]) =>
    Effect.gen(function* () {
      const writes = yield* CalendarWriteStore.CalendarWriteStore;
      const { calendar, requests } = yield* harness({
        access: [writableGrant],
        calendars: [writableWork],
        writes: { ...writes, currentTurn: () => Effect.succeed(userTurn) },
        answer: writingHelper(protocol),
      });
      const needsUpdate = [
        { ...create, input: { ...create.input, location: "Room" } },
        { ...create, input: { ...create.input, notes: "Agenda" } },
        { ...create, input: { ...create.input, reminders: [] } },
        {
          ...create,
          input: { ...create.input, repeat: { frequency: "daily", count: 3 } },
        },
        updateOccurrence("owner-event", { notes: "" }),
      ] as const;
      for (const mutation of needsUpdate) {
        const error = yield* refusal(calendar.mutate(caller, mutation));
        assert.equal(error.code, "orchestration_error");
        assert.include(error.message, "out of date");
        assert.include(error.message, "No change was made");
      }
      // Each went once, under the command an old helper refuses before writing.
      assert.deepEqual(
        (yield* requests).map((request) => request.command),
        needsUpdate.map(() => "write-event"),
      );

      // Released: all three writes still fit, basic ones sent exactly as before.
      for (const title of ["One", "Two"]) {
        yield* calendar.mutate(caller, { ...create, input: { ...create.input, title } });
      }
      const basic = (yield* requests).slice(needsUpdate.length);
      assert.deepEqual(
        basic.map((request) => request.command),
        ["mutate-event", "mutate-event"],
      );
      assert.deepEqual(Object.keys(mutations(basic)[0] ?? {}), [
        "kind",
        "calendarId",
        "marker",
        "title",
        "range",
      ]);
      yield* calendar.mutate(caller, updateOccurrence("owner-event"));
      assert.deepEqual(
        Object.keys((mutations(yield* requests).at(-1)?.target as object | undefined) ?? {}),
        ["reference", "revision", "start"],
      );
    }).pipe(Effect.provide(ledger)),
);

it.effect.each([
  ["a series without an end", { repeat: { frequency: "weekly" } }, "exactly one end"],
  [
    "a series with two ends",
    { repeat: { frequency: "daily", count: 3, until: "2026-12-01" } },
    "exactly one end",
  ],
  [
    "weekdays on a monthly series",
    { repeat: { frequency: "monthly", weekdays: ["monday"], count: 3 } },
    "weekly",
  ],
  ["an end before the first day", { repeat: { frequency: "daily", until: "2026-11-17" } }, "until"],
  ["an end over two years out", { repeat: { frequency: "daily", until: "2028-11-19" } }, "until"],
  [
    "an end that is no date",
    { repeat: { frequency: "daily", until: "2026-12-01T00:00:00Z" } },
    "until",
  ],
] as const)("refuses %s without asking the helper", ([, fields, message]) =>
  Effect.gen(function* () {
    const { calendar, requests } = yield* harness({
      access: [writableGrant],
      calendars: [writableWork],
      writes: { currentTurn: () => Effect.succeed(turn) },
      answer: writingHelper(3),
    });
    const error = yield* refusal(
      calendar.mutate(caller, { ...create, input: { ...create.input, ...fields } }),
    );
    assert.equal(error.code, "invalid_request");
    assert.include(error.message, message);
    assert.deepEqual(yield* requests, []);
  }),
);

it.effect.each([
  [
    "refuses one day past the two-year anniversary",
    "2025-01-01T12:00:00+01:00",
    "2025-01-01T13:00:00+01:00",
    "2027-01-02",
    false,
  ],
  [
    "accepts the two-year anniversary",
    "2025-01-01T12:00:00+01:00",
    "2025-01-01T13:00:00+01:00",
    "2027-01-01",
    true,
  ],
  [
    "refuses the short day before the first occurrence",
    "2026-03-30T00:30:00+02:00",
    "2026-03-30T00:45:00+02:00",
    "2026-03-29",
    false,
  ],
  [
    "accepts the first occurrence's own day after a short night",
    "2026-03-30T00:30:00+02:00",
    "2026-03-30T00:45:00+02:00",
    "2026-03-30",
    true,
  ],
] as const)("compares until as local dates: %s", ([, start, end, until, accepted]) =>
  Effect.acquireUseRelease(
    Effect.sync(() => setHostZone("Europe/Berlin")),
    () =>
      Effect.gen(function* () {
        const writes = yield* CalendarWriteStore.CalendarWriteStore;
        const { calendar, requests } = yield* harness({
          access: [writableGrant],
          calendars: [writableWork],
          writes: { ...writes, currentTurn: () => Effect.succeed(turn) },
          answer: writingHelper(3),
        });
        const result = yield* Effect.result(
          calendar.mutate(caller, {
            ...create,
            input: {
              ...create.input,
              range: { ...create.input.range, start, end },
              repeat: { frequency: "daily", until },
            },
          }),
        );
        assert.equal(result._tag, accepted ? "Success" : "Failure");
        assert.lengthOf(mutations(yield* requests), accepted ? 1 : 0);
      }),
    (previous) => Effect.sync(() => setHostZone(previous)),
  ).pipe(Effect.provide(ledger)),
);

it.effect("refuses whole-series and future spans and an update without a change, in words", () =>
  Effect.gen(function* () {
    const { calendar, requests } = yield* harness({
      access: [writableGrant],
      calendars: [writableWork],
      writes: { currentTurn: () => Effect.succeed(userTurn) },
      answer: writingHelper(3),
    });
    for (const mutation of [
      updateOccurrence("owner-event", { title: "Moved", span: "all_events" }),
      updateOccurrence("owner-event", { title: "Moved", span: "future_events" }),
      { ...deleteOwned, input: { ...deleteOwned.input, span: "all_events" } },
    ] as const) {
      const error = yield* refusal(calendar.mutate(caller, mutation));
      assert.equal(error.code, "invalid_request");
      assert.include(error.message, "whole series");
    }
    const empty = yield* refusal(calendar.mutate(caller, updateOccurrence("owner-event", {})));
    assert.equal(empty.code, "invalid_request");
    assert.deepEqual(yield* requests, []);
  }),
);

it.effect("clears fields on an update and leaves empty ones out of a create", () =>
  Effect.gen(function* () {
    const writes = yield* CalendarWriteStore.CalendarWriteStore;
    const { calendar, requests } = yield* harness({
      access: [writableGrant],
      calendars: [writableWork],
      writes: { ...writes, currentTurn: () => Effect.succeed(userTurn) },
      answer: writingHelper(3),
    });
    yield* calendar.mutate(
      caller,
      updateOccurrence("owner-event", {
        span: "this_event",
        location: "",
        notes: " ",
        reminders: [],
      }),
    );
    yield* calendar.mutate(caller, {
      ...create,
      input: { ...create.input, notes: " ", location: "" },
    });
    const [cleared, plain] = mutations(yield* requests);
    assert.deepEqual(cleared?.fields, { location: "", notes: "", reminders: [] });
    // A Home turn the user started changes their event without an ownership check.
    assert.deepEqual(Object.keys((cleared?.target as object | undefined) ?? {}), [
      "reference",
      "revision",
      "start",
    ]);
    assert.notProperty(plain ?? {}, "fields");
  }).pipe(Effect.provide(ledger)),
);

it.effect("lets an unattended run change only the saved event of its own series", () =>
  Effect.gen(function* () {
    const writes = yield* CalendarWriteStore.CalendarWriteStore;
    let current = turn;
    let answer = writingHelper(3);
    const { calendar, requests } = yield* harness({
      access: [writableGrant],
      calendars: [writableWork],
      writes: { ...writes, currentTurn: () => Effect.sync(() => current) },
      answer: (request) => answer(request),
    });
    yield* calendar.mutate(caller, richCreate);
    yield* calendar.mutate(caller, updateOccurrence(sampleEvent.reference));
    const [series, update] = mutations(yield* requests);
    assert.nestedPropertyVal(update, "target.requiredMarker", series?.marker);

    // Another occurrence, or a copied series whose notes carry the marker, has no receipt.
    for (const reference of ["third-occurrence", "duplicated-series-occurrence"]) {
      assert.deepEqual(yield* refusal(calendar.mutate(caller, updateOccurrence(reference))), {
        code: "capability_denied",
        message: "Only an event created by this Bot can be changed in this turn.",
      });
    }
    assert.lengthOf(yield* requests, 2);

    // An older helper refuses occurrences as unsupported before writing: it is out of date.
    current = { ...turn, budgetRunId: RunId.make("next-run") };
    for (const [protocol, code, message] of [
      [2, "orchestration_error", "out of date"],
      [3, "invalid_request", "Events with guests cannot be changed."],
    ] as const) {
      answer = writingHelper(protocol, "unsupportedEvent");
      const error = yield* refusal(
        calendar.mutate(caller, updateOccurrence(sampleEvent.reference, { title: `${protocol}` })),
      );
      assert.equal(error.code, code);
      assert.include(error.message, message);
    }
  }).pipe(Effect.provide(ledger)),
);

it.effect(
  "uses the current persisted run and denies owner-event authority to automation and continuations",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* CalendarWriteStore.CalendarWriteStore;
      const home = ThreadId.make("write-home");
      const runId = RunId.make("first-run");
      const at = "2026-11-18T09:00:00.000Z";
      const payload = {
        id: runId,
        threadId: home,
        ordinal: 1,
        providerInstanceId: "codex",
        modelSelection: { instanceId: "codex", model: "gpt-6-luna" },
        providerThreadId: null,
        userMessageId: "typed",
        rootNodeId: null,
        activeAttemptId: null,
        status: "running",
        requestedAt: at,
        startedAt: at,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };
      yield* sql`
      INSERT INTO orchestration_v2_projection_threads
        (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
      VALUES (${home}, 'project', 'Fixture', 'codex', 'full-access', 'default', ${at}, ${at}, '{}')
    `;
      yield* sql`
      INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${runId}, ${home}, 1, 'codex', 'running', ${at}, ${JSON.stringify(payload)})
    `;
      const message = {
        id: "typed",
        threadId: home,
        runId,
        nodeId: null,
        role: "user",
        text: "Rename the fixture",
        attachments: [],
        streaming: false,
        createdAt: at,
        updatedAt: at,
        createdBy: "user",
        creationSource: "web",
      };
      yield* sql`
      INSERT INTO orchestration_v2_projection_messages
        (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json)
      VALUES ('typed', ${home}, ${runId}, 'user', 0, ${at}, ${at}, ${JSON.stringify(message)})
    `;
      assert.deepEqual(yield* store.currentTurn(home), { budgetRunId: runId, startedByUser: true });

      for (const provenance of [
        {
          context: {
            version: 1,
            records: [],
            guest: { guestMessageId: "guest-fixture", name: "Guest", text: message.text },
          },
        },
        { scheduledTaskId: "routine" },
      ]) {
        yield* sql`
          UPDATE orchestration_v2_projection_messages
          SET payload_json = ${JSON.stringify({ ...message, ...provenance })}
          WHERE message_id = 'typed'
        `;
        assert.deepEqual(yield* store.currentTurn(home), {
          budgetRunId: runId,
          startedByUser: false,
        });
      }
      yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'interrupted' WHERE run_id = ${runId}`;
      assert.isUndefined(yield* store.currentTurn(home));

      yield* sql`
      INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES ('resume', ${home}, 2, 'codex', 'running', ${at},
        ${JSON.stringify({ ...payload, id: "resume", ordinal: 2, restartContinuationOfRunId: runId })})
    `;
      assert.deepEqual(yield* store.currentTurn(home), {
        budgetRunId: runId,
        startedByUser: false,
      });
    }).pipe(Effect.provide(ledger)),
);
