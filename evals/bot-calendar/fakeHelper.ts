// @effect-diagnostics globalDate:off -- Fixture days are the Mac's local calendar days.
// @effect-diagnostics nodeBuiltinImport:off - a standalone fixture process, not Effect code.
/**
 * A fake T3 Calendar Helper. `run.ts` wraps it in an app bundle that `open` launches like the real
 * helper, so the server's whole transport runs. It answers from a fixture, records each request,
 * and never touches a real calendar. Arguments: fixture file, call log, then the mailbox name.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

interface FixtureEvent {
  readonly title: string;
  readonly calendar: { readonly id: string; readonly title: string };
  readonly start: string;
  readonly end: string;
  readonly allDay: boolean;
  readonly timeZone: string;
  readonly reference?: string;
  readonly revision?: string;
  readonly location?: string;
  readonly organizer?: { readonly name?: string; readonly email?: string };
  readonly attendees?: ReadonlyArray<{ readonly name?: string; readonly status: string }>;
  readonly notes?: string;
}

/** The real helper's protocol, which it states in every response. */
const PROTOCOL = 2;
const DETAIL_KEYS = new Set(["location", "organizer", "attendees", "notes"]);
interface Fixture {
  readonly calendars: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly writable: boolean;
  }>;
  readonly events: ReadonlyArray<FixtureEvent>;
}

const [fixturePath, callLog, ...rest] = process.argv.slice(2);
const mailbox = rest.at(-1);
if (fixturePath === undefined || callLog === undefined || mailbox === undefined) process.exit(2);
const root = NodeChildProcess.execFileSync("getconf", ["DARWIN_USER_TEMP_DIR"], {
  encoding: "utf8",
}).trim();
const directory = NodePath.join(root, mailbox);
const request = JSON.parse(
  NodeFS.readFileSync(NodePath.join(directory, "request.json"), "utf8"),
) as Record<string, unknown>;
NodeFS.appendFileSync(callLog, `${JSON.stringify(request)}\n`);
const fixture = JSON.parse(NodeFS.readFileSync(fixturePath, "utf8")) as Fixture;

// All-day bounds are local dates; compare them as local midnights, as the real helper does.
const instant = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`).getTime() : Date.parse(value);

const respond = (): object => {
  switch (request.command) {
    case "status":
    case "setup":
      return { status: { authorization: "fullAccess" } };
    case "list-calendars":
      return { calendars: { items: fixture.calendars } };
    case "list-events": {
      const ids = request.calendarIds as ReadonlyArray<string>;
      if (ids.some((id) => !fixture.calendars.some((calendar) => calendar.id === id))) {
        return { error: { code: "unknownCalendar" } };
      }
      const start = Date.parse(String(request.start));
      const end = Date.parse(String(request.end));
      const limit = typeof request.limit === "number" ? request.limit : 50;
      const items = fixture.events.filter(
        (event) =>
          ids.includes(event.calendar.id) &&
          instant(event.start) < end &&
          instant(event.end) > start,
      );
      const shown = items.slice(0, limit);
      return {
        events: {
          items:
            request.details === true
              ? shown
              : shown.map((event) =>
                  Object.fromEntries(
                    Object.entries(event).filter(([key]) => !DETAIL_KEYS.has(key)),
                  ),
                ),
          ...(items.length > limit ? { truncated: true } : {}),
        },
      };
    }
    case "mutate-event": {
      const mutation = request.mutation as {
        readonly kind: "create" | "update" | "delete";
        readonly calendarId: string;
        readonly marker?: string;
        readonly title?: string;
        readonly range?: Pick<FixtureEvent, "start" | "end" | "allDay" | "timeZone">;
        readonly target?: { readonly reference: string; readonly revision: string };
      };
      const calendar = fixture.calendars.find(
        (entry) =>
          entry.id === mutation.calendarId && entry.id === "fixture-work" && entry.writable,
      );
      if (calendar === undefined) return { error: { code: "readOnlyCalendar" } };
      const events = [...fixture.events];
      if (mutation.kind === "create") {
        if (
          mutation.range === undefined ||
          mutation.marker === undefined ||
          mutation.title === undefined
        ) {
          return { error: { code: "invalidRequest" } };
        }
        const event = {
          ...mutation.range,
          title: mutation.title,
          calendar: { id: calendar.id, title: calendar.title },
          reference: mutation.marker,
          revision: "created",
        };
        events.push(event);
        NodeFS.writeFileSync(fixturePath, JSON.stringify({ ...fixture, events }));
        return { mutation: { event } };
      }
      const index = events.findIndex(
        (event) =>
          event.calendar.id === calendar.id &&
          event.reference === mutation.target?.reference &&
          event.revision === mutation.target?.revision,
      );
      const event = events[index];
      if (event === undefined) return { error: { code: "eventChanged" } };
      if (mutation.kind === "delete") {
        events.splice(index, 1);
        NodeFS.writeFileSync(fixturePath, JSON.stringify({ ...fixture, events }));
        return { mutation: {} };
      }
      const updated = {
        ...event,
        ...mutation.range,
        title: mutation.title ?? event.title,
        revision: "changed",
      };
      events[index] = updated;
      NodeFS.writeFileSync(fixturePath, JSON.stringify({ ...fixture, events }));
      return { mutation: { event: updated } };
    }
    default:
      return { error: { code: "invalidRequest" } };
  }
};

NodeFS.writeFileSync(
  NodePath.join(directory, "response.json"),
  JSON.stringify({ protocol: PROTOCOL, ...respond() }),
  {
    flag: "wx",
    mode: 0o600,
  },
);
