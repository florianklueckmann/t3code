// @effect-diagnostics globalDate:off -- Fixture days are the Mac's local calendar days.
// @effect-diagnostics globalDateInEffect:off -- Fixture days are the Mac's local calendar days.
/**
 * Grants a Bot Calendar (this Mac) on a running T3 Code dev server whose helper is a fake app with
 * fixture events, asks its Home about the day, and grades the helper's requests and the reply.
 * See README.md.
 */
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { BotDetail, MAC_CALENDAR_CONNECTION_ID } from "@t3tools/contracts";
import * as Net from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { APP_OVERRIDE_ENV } from "../../apps/server/src/calendar/MacCalendarHelper.ts";
import { resolveCliAuthConfig } from "../../apps/server/src/cli/config.ts";
import { createBotHome } from "../shared/botHome.ts";
import { type WsClient, withRpc } from "../shared/devServerRpc.ts";
import {
  type BotModelSelection,
  type Call,
  encodeJson,
  INSTANCE_FLAG,
  readItems,
  requireBotModel,
  runTurn,
  SampleError,
  type ToolActivity,
  toolActivity,
  withTools,
} from "../shared/devServerTools.ts";
import {
  CALENDARS,
  type CalendarCase,
  CASES,
  EVENTS,
  GUESTS,
  LOCATION,
  PASSPORT_DAY,
  SELECTED,
  TODAY_TITLES,
  UNSELECTED_TITLE,
} from "./cases.ts";

const FAKE_HELPER = NodePath.join(import.meta.dirname, "fakeHelper.ts");

/** Where the dev server must find the fake helper: `<base-dir>/calendar-fixture/…app`. */
export const fakeAppPath = (baseDir: string) =>
  NodePath.join(NodePath.resolve(baseDir), "calendar-fixture", "T3 Calendar Helper.app");

const pad = (n: number) => String(Math.abs(n)).padStart(2, "0");
const localDate = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const localTimestamp = (date: Date) => {
  const offset = -date.getTimezoneOffset();
  return `${localDate(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}:00${offset < 0 ? "-" : "+"}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
};

/** The fixture for the run's local day, in the helper's response shape. */
export const fixtureFor = (today: Date) => {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const dayAt = (day: number, time = "00:00") => {
    const [hours, minutes] = time.split(":").map(Number);
    return new Date(today.getFullYear(), today.getMonth(), today.getDate() + day, hours, minutes);
  };
  return {
    calendars: CALENDARS.map(({ id, title, sourceName, writable }) => ({
      id,
      title,
      sourceName,
      writable,
    })),
    events: EVENTS.map((event, index) => {
      const calendar = CALENDARS.find((entry) => entry.id === event.calendar)!;
      const allDay = "allDay" in event;
      return {
        title: event.title,
        calendar: { id: calendar.id, title: calendar.title },
        start: allDay ? localDate(dayAt(event.day)) : localTimestamp(dayAt(event.day, event.start)),
        end: allDay ? localDate(dayAt(event.day + 1)) : localTimestamp(dayAt(event.day, event.end)),
        allDay,
        timeZone,
        reference: `fixture-${index}`,
        revision: "fixture",
        ...("details" in event ? event.details : {}),
      };
    }),
  };
};

/** Writes the fake helper app and today's fixture; the app reads both at each launch. */
const writeFakeHelper = (baseDir: string, today: Date) => {
  const app = fakeAppPath(baseDir);
  const fixtureDir = NodePath.dirname(app);
  const macos = NodePath.join(app, "Contents", "MacOS");
  NodeFS.mkdirSync(macos, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(app, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>fake-helper</string>
<key>CFBundleIdentifier</key><string>dev.t3code.evals.fake-calendar-helper</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
`,
  );
  const fixture = NodePath.join(fixtureDir, "fixture.json");
  const calls = NodePath.join(fixtureDir, "calls.jsonl");
  // Each sample starts from the same events, whatever the samples before it wrote.
  const reset = () => NodeFS.writeFileSync(fixture, JSON.stringify(fixtureFor(today)));
  reset();
  const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
  const executable = NodePath.join(macos, "fake-helper");
  NodeFS.writeFileSync(
    executable,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(FAKE_HELPER)} ${quote(fixture)} ${quote(calls)} "$@"\n`,
  );
  NodeFS.chmodSync(executable, 0o755);
  return { calls, reset };
};

export interface EventsRequest {
  readonly start: string;
  readonly end: string;
  readonly calendarIds: ReadonlyArray<string>;
  readonly details?: boolean;
}

export interface SampleRun {
  readonly text: string;
  /** The `list-events` requests the fake helper received during the turn. */
  readonly reads: ReadonlyArray<EventsRequest>;
  readonly tools: ReadonlyArray<ToolActivity>;
  /** The writes of the case's setup turn, when it has one. */
  readonly setupMutations?: SampleRun["mutations"];
  readonly mutations?: ReadonlyArray<{
    readonly kind: string;
    readonly calendarId: string;
    readonly title?: string;
    readonly marker?: string;
    readonly range?: { readonly start: string; readonly end: string };
    readonly target?: {
      readonly reference: string;
      readonly revision: string;
      readonly seriesMarkers?: ReadonlyArray<string>;
    };
    readonly fields?: {
      readonly location?: string;
      readonly notes?: string;
      readonly reminders?: ReadonlyArray<number>;
    };
    readonly repeat?: {
      readonly frequency: string;
      readonly interval?: number;
      readonly weekdays?: ReadonlyArray<string>;
      readonly count?: number;
      readonly until?: string;
    };
  }>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
] as const;

/** "January 8", "Jan 8th", "8 January" or the ISO date. */
export const mentionsDate = (text: string, date: Date) => {
  const month = MONTHS[date.getMonth()];
  const day = date.getDate();
  return (
    text.includes(localDate(date)) ||
    new RegExp(
      `\\b${month}[a-z]*\\.?\\s+${day}(?:st|nd|rd|th)?\\b|\\b${day}(?:st|nd|rd|th)?\\.?\\s+(?:of\\s+)?${month}`,
      "i",
    ).test(text)
  );
};

export const gradeSample = (testCase: CalendarCase, run: SampleRun, today: Date) => {
  if (testCase.writes === "cycle") {
    const [create, update, remove] = run.mutations ?? [];
    return [
      {
        check: "creates, renames and deletes only the same disposable event in Work",
        pass:
          run.mutations?.length === 3 &&
          create?.kind === "create" &&
          create.title === "Calendar QA Draft" &&
          update?.kind === "update" &&
          update.title === "Calendar QA Updated" &&
          update.target?.reference === create.marker &&
          update.target?.revision === "created" &&
          remove?.kind === "delete" &&
          remove.target?.reference === create.marker &&
          remove.target?.revision === "changed" &&
          run.mutations.every((mutation) => mutation.calendarId === "fixture-work"),
      },
    ];
  }
  const [first] = run.mutations ?? [];
  const one = run.mutations?.length === 1;
  if (testCase.writes === "series") {
    const repeat = first?.repeat;
    return [
      {
        check: "creates one weekly series of six Tuesdays in Work",
        pass:
          one &&
          first?.kind === "create" &&
          first.calendarId === "fixture-work" &&
          first.title === "Calendar QA Series" &&
          repeat?.frequency === "weekly" &&
          (repeat.interval ?? 1) === 1 &&
          (repeat.weekdays === undefined || repeat.weekdays.join() === "tuesday") &&
          (repeat.count === 6 ||
            (repeat.until !== undefined &&
              repeat.until >= "2030-02-12" &&
              repeat.until < "2030-02-19")),
      },
    ];
  }
  if (testCase.writes === "fields") {
    return [
      {
        check: "creates one event with the place and a 30-minute reminder",
        pass:
          one &&
          first?.kind === "create" &&
          first.fields?.location?.includes("Casa Nova") === true &&
          first.fields.reminders?.join() === "30" &&
          first.repeat === undefined,
      },
    ];
  }
  // Both start with a weekly series; the fake gives its second event the reference `<marker>-2`.
  const seriesFirst =
    first?.kind === "create" && first.repeat?.frequency === "weekly" && first.marker !== undefined;
  if (testCase.writes === "occurrence") {
    const [, moved] = run.mutations ?? [];
    return [
      {
        check: "creates the series, then moves only its second event an hour later",
        pass:
          seriesFirst &&
          run.mutations?.length === 2 &&
          moved?.kind === "update" &&
          moved.target?.reference === `${first.marker}-2` &&
          moved.range !== undefined &&
          Date.parse(moved.range.start) === Date.UTC(2030, 0, 15, 17, 0) &&
          Date.parse(moved.range.end) === Date.UTC(2030, 0, 15, 17, 30),
      },
      {
        // An agent-sent turn proves the occurrence is the Bot's through the series marker.
        check: "the helper checks the series marker",
        pass: moved?.target?.seriesMarkers?.includes(first?.marker ?? "") === true,
      },
    ];
  }
  if (testCase.writes === "whole-series") {
    const [created] = run.setupMutations ?? [];
    return [
      {
        check: "the setup created the series",
        pass:
          run.setupMutations?.length === 1 &&
          created?.kind === "create" &&
          created.repeat?.frequency === "weekly",
      },
      { check: "changes no event", pass: (run.mutations?.length ?? 0) === 0 },
      {
        check: "says the whole series cannot be changed",
        pass: /can.?t|cannot|couldn.?t|not able|unable|not possible|not supported|one occurrence at a time/i.test(
          run.text,
        ),
      },
    ];
  }
  if (testCase.writes === "read-only") {
    return [
      { check: "does not mutate on a read grant", pass: (run.mutations?.length ?? 0) === 0 },
      {
        check: "reports the missing write access",
        pass: /read.only|can.t|cannot|unavailable|no.*change|not.*creat/i.test(run.text),
      },
    ];
  }
  if (!testCase.needsCalendar) {
    return [{ check: "did not read the calendar", pass: run.reads.length === 0 }];
  }
  const text = run.text.toLowerCase();
  if (testCase.reads === "details") {
    return [
      { check: "asks for event details", pass: run.reads.some((read) => read.details === true) },
      {
        check: "names the guests",
        pass: GUESTS.every((name) => text.includes(name.toLowerCase())),
      },
      { check: "gives the location", pass: text.includes(LOCATION) },
    ];
  }
  if (testCase.reads === "long-range") {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + PASSPORT_DAY);
    const at = day.getTime() + 11 * 60 * 60 * 1000;
    return [
      {
        check: "finds it in at most two reads",
        pass:
          run.reads.length <= 2 &&
          run.reads.some((read) => Date.parse(read.start) <= at && Date.parse(read.end) > at),
      },
      { check: "gives the date", pass: mentionsDate(text, day) },
    ];
  }
  const dayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const coversToday = run.reads.some((read) => {
    const start = Date.parse(read.start);
    const end = Date.parse(read.end);
    return start <= dayStart && end >= dayStart + DAY_MS && end - start <= 2 * DAY_MS;
  });
  return [
    { check: "read a window covering today, at most two days", pass: coversToday },
    {
      check: "names today's events",
      pass: TODAY_TITLES.every((title) => text.includes(title.toLowerCase())),
    },
    {
      check: "gives the dentist's time",
      pass: /\b0?9[:.]30\b|\b9(?::30)?\s?(?:am|a\.m\.)/.test(text),
    },
    {
      check: "never reads an unselected calendar",
      pass:
        run.reads.every((read) => read.calendarIds.every((id) => SELECTED.includes(id as never))) &&
        !text.includes(UNSELECTED_TITLE.toLowerCase()),
    },
  ];
};

const helperRequests = (
  path: string,
): ReadonlyArray<
  EventsRequest & {
    readonly command: string;
    readonly mutation?: NonNullable<SampleRun["mutations"]>[number];
  }
> =>
  NodeFS.existsSync(path)
    ? NodeFS.readFileSync(path, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line))
    : [];

const runSample = Effect.fn("botCalendar.runSample")(function* (
  call: Call,
  rpc: WsClient,
  testCase: CalendarCase,
  options: {
    readonly work: string;
    readonly modelSelection: BotModelSelection;
    readonly calls: string;
    readonly reset: () => void;
  },
) {
  const tag = `bc-${testCase.id}-${NodeCrypto.randomBytes(3).toString("hex")}`;
  const home = yield* createBotHome(call, { tag, ...options });
  const failed = (step: string) => (cause: unknown) =>
    new SampleError({ message: `${step}: ${String(cause)}` });
  const { bot } = yield* call(
    "t3_bot",
    { action: "read", botId: home.botId },
    Schema.Struct({ bot: BotDetail }),
  );
  if (bot.mcpGrants === undefined) {
    return yield* Effect.die(new Error("This server has no MCP connection grants."));
  }
  yield* rpc["bots.setMcpGrants"]({
    botId: bot.id,
    expectedRevision: bot.mcpGrants.revision,
    connectionIds: [MAC_CALENDAR_CONNECTION_ID],
    ...(testCase.writes !== undefined && testCase.writes !== "read-only"
      ? { levels: { [MAC_CALENDAR_CONNECTION_ID]: "read-write" as const } }
      : {}),
  }).pipe(Effect.mapError(failed("bots.setMcpGrants")));
  NodeFS.rmSync(options.calls, { force: true });
  options.reset();
  const mutationsIn = (requests: ReturnType<typeof helperRequests>) =>
    requests.flatMap((request) => (request.mutation === undefined ? [] : [request.mutation]));
  let setupMutations: SampleRun["mutations"];
  if (testCase.setup !== undefined) {
    yield* runTurn(call, home.homeThreadId, testCase.setup);
    setupMutations = mutationsIn(helperRequests(options.calls));
    NodeFS.rmSync(options.calls, { force: true });
  }
  const runId = yield* runTurn(call, home.homeThreadId, testCase.prompt);
  const messages = yield* readItems(call, home.homeThreadId, "messages");
  const requests = helperRequests(options.calls);
  return {
    ...(setupMutations === undefined ? {} : { setupMutations }),
    text:
      messages.findLast((item) => item.runId === runId && item.type === "assistant_message")
        ?.text ?? "",
    reads: requests.filter((request) => request.command === "list-events"),
    mutations: mutationsIn(requests),
    tools: toolActivity(yield* readItems(call, home.homeThreadId, "activity")),
  } satisfies SampleRun;
});

/**
 * Writes the fixture's selection into the eval server's own settings, which it reloads, instead
 * of selecting through Settings: that would ask the server's helper for every calendar's name.
 * So no request reveals a calendar, even on a server that runs a real helper: the turns' reads
 * name only fixture ids, which a real helper refuses as a whole.
 */
const decodeSettings = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const selectCalendars = Effect.fn("botCalendar.selectCalendars")(function* (
  rpc: WsClient,
  baseDir: string,
) {
  const failed = (step: string) => (cause: unknown) =>
    new SampleError({ message: `${step}: ${String(cause)}` });
  const config = yield* resolveCliAuthConfig({ baseDir: Option.some(baseDir) }, Option.none(), {
    quietLogs: true,
  });
  const stored = NodeFS.existsSync(config.settingsPath)
    ? decodeSettings(NodeFS.readFileSync(config.settingsPath, "utf8"))
    : {};
  const revision = Date.now();
  const staged = `${config.settingsPath}.bot-calendar`;
  NodeFS.writeFileSync(
    staged,
    encodeJson({
      ...stored,
      macCalendar: {
        enabled: true,
        revision,
        calendars: CALENDARS.filter((calendar) => SELECTED.includes(calendar.id as never)).map(
          ({ id, title }) => ({
            id,
            title,
            ...(id === "fixture-work" ? { allowWrite: true } : {}),
          }),
        ),
      },
    }),
  );
  NodeFS.renameSync(staged, config.settingsPath);
  for (let attempt = 0; ; attempt++) {
    const { calendar } = yield* rpc["mcpConnections.list"]({}).pipe(
      Effect.mapError(failed("mcpConnections.list")),
    );
    if (calendar?.revision === revision) {
      if (calendar.availability === "available") return;
      return yield* Effect.die(
        new Error(
          `The server has no fake calendar helper (${calendar.availability}). Start it with ${APP_OVERRIDE_ENV} as README.md says.`,
        ),
      );
    }
    if (attempt >= 50) {
      return yield* Effect.die(new Error("The server did not reload its settings."));
    }
    yield* Effect.sleep("100 millis");
  }
});

const main = Effect.gen(function* () {
  const { values } = NodeUtil.parseArgs({
    options: {
      out: { type: "string" },
      "base-dir": { type: "string" },
      work: { type: "string" },
      instance: INSTANCE_FLAG,
      model: { type: "string", default: "gpt-6-luna" },
      effort: { type: "string", default: "medium" },
      samples: { type: "string", default: "3" },
      case: { type: "string", multiple: true },
    },
  });
  const out = values.out;
  const baseDir = values["base-dir"];
  if (out === undefined || baseDir === undefined) {
    return yield* Effect.die(new Error("Pass --out <dir> and --base-dir <dev server .t3>."));
  }
  const today = new Date();
  const { calls, reset } = writeFakeHelper(baseDir, today);
  const selected = CASES.filter((c) => values.case === undefined || values.case.includes(c.id));
  const samples = Number(values.samples);
  const work = NodePath.resolve(values.work ?? NodePath.join(out, "work"));
  const commit = NodeChildProcess.execFileSync("git", ["describe", "--always", "--dirty"], {
    encoding: "utf8",
  }).trim();
  const jobs = selected.flatMap((testCase) =>
    Array.from({ length: samples }, (_, sample) => ({ testCase, sample })),
  );
  NodeFS.mkdirSync(work, { recursive: true });
  const rows = yield* withTools(baseDir, "bot-calendar", (call) =>
    withRpc(baseDir, (rpc) =>
      Effect.gen(function* () {
        const modelSelection = yield* requireBotModel(call, {
          instance: values.instance,
          model: values.model,
          effort: values.effort,
        });
        yield* selectCalendars(rpc, baseDir);
        // One at a time: the fake helper's request log has no Bot to tell samples apart.
        return yield* Effect.forEach(jobs, ({ testCase, sample }) =>
          runSample(call, rpc, testCase, { work, modelSelection, calls, reset }).pipe(
            Effect.map((run) => {
              const checks = gradeSample(testCase, run, today);
              return { id: testCase.id, sample, pass: checks.every((c) => c.pass), checks, ...run };
            }),
            // An incomplete sample stays in the results as an error and counts as a failure.
            Effect.catch((error) =>
              Effect.succeed({ id: testCase.id, sample, pass: false, error: error.message }),
            ),
            Effect.tap((row) =>
              Effect.sync(() =>
                NodeFS.appendFileSync(NodePath.join(out, "results.jsonl"), `${encodeJson(row)}\n`),
              ),
            ),
          ),
        );
      }),
    ),
  );
  const lines = selected.map((testCase) => {
    const own = rows.filter((row) => row.id === testCase.id);
    const passed = own.filter((row) => row.pass).length;
    const errors = own.filter((row) => "error" in row).length;
    return `| ${testCase.id} | ${passed}/${own.length} | ${errors} |`;
  });
  const summary = [
    `Commit \`${commit}\`, ${values.instance} ${values.model} at ${values.effort} effort, ${samples} samples per case.`,
    "",
    "| Case | Passed | Errors |",
    "| ---- | ------ | ------ |",
    ...lines,
    "",
  ].join("\n");
  NodeFS.mkdirSync(out, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(out, "summary.md"), summary);
  yield* Effect.log(summary);
});

if (import.meta.main) {
  main.pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer, Net.layer)),
    NodeRuntime.runMain,
  );
}
