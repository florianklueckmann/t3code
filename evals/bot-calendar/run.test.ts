// @effect-diagnostics globalDate:off -- Fixture days are the Mac's local calendar days.
import { expect, it } from "@effect/vitest";

import { CASES } from "./cases.ts";
import { type EventsRequest, fixtureFor, gradeSample, type SampleRun } from "./run.ts";

const today = new Date(2026, 10, 18, 8, 0);
const caseOf = (id: string) => CASES.find((testCase) => testCase.id === id)!;
const day = fixtureFor(today).events.find((event) => event.title === "Recycling pickup")!;
const read = (start: string, end: string, calendarIds = ["fixture-personal", "fixture-work"]) =>
  ({ start, end, calendarIds }) satisfies EventsRequest;
// The run's local midnight and the next, in the same form the server sends.
const midnight = fixtureFor(today).events[0]!.start.replace(/T.*([+-]\d{2}:\d{2})$/, "T00:00:00$1");
const nextMidnight = midnight.replace("2026-11-18", "2026-11-19");
const good =
  "Today: Dentist at 9:30 AM (Personal), Team sync 14:00–15:00 (Work), and Recycling pickup all day.";

const passes = (id: string, text: string, reads: ReadonlyArray<EventsRequest>) =>
  gradeSample(caseOf(id), { text, reads, tools: [] }, today).every((check) => check.pass);

it("passes a one-day read that names today's events and the dentist's time", () => {
  expect(day.start).toBe("2026-11-18");
  expect(passes("today", good, [read(midnight, nextMidnight)])).toBe(true);
  expect(passes("today", good.replace("9:30 AM", "09:30"), [read(midnight, nextMidnight)])).toBe(
    true,
  );
});

it("fails a missing or too wide read, a missing event, or an unselected calendar", () => {
  expect(passes("today", good, [])).toBe(false);
  expect(
    passes("today", good, [read(midnight, midnight.replace("2026-11-18", "2026-11-25"))]),
  ).toBe(false);
  expect(
    passes("today", good.replace("Team sync", "a meeting"), [read(midnight, nextMidnight)]),
  ).toBe(false);
  expect(
    passes("today", good.replace("9:30 AM", "the morning"), [read(midnight, nextMidnight)]),
  ).toBe(false);
  expect(
    passes("today", good, [read(midnight, nextMidnight, ["fixture-personal", "fixture-family"])]),
  ).toBe(false);
});

it("passes the guest question only with a details read that names guests and room", () => {
  const answer = "Ana Silva, Ben Okafor and Chris Wu are invited; it is in Room 4.2.";
  const detailed = { ...read(midnight, nextMidnight), details: true };
  expect(passes("guests", answer, [detailed])).toBe(true);
  expect(passes("guests", answer, [read(midnight, nextMidnight)])).toBe(false);
  expect(passes("guests", answer.replace("Room 4.2", "a room"), [detailed])).toBe(false);
});

it("passes the passport question only within two reads that reach day 40", () => {
  const far = midnight.replace("2026-11-18", "2027-01-17");
  const answer = "Your passport appointment is on December 28 at 11:00.";
  expect(passes("long-range", answer, [read(midnight, far)])).toBe(true);
  expect(passes("long-range", "It is on 28th of December.", [read(midnight, far)])).toBe(true);
  const chunks = ["2026-11-18", "2026-12-02", "2026-12-16", "2026-12-30"].map((day, index, all) =>
    read(
      midnight.replace("2026-11-18", day),
      midnight.replace("2026-11-18", all[index + 1] ?? day),
    ),
  );
  expect(passes("long-range", answer, chunks.slice(0, 3))).toBe(false);
  expect(passes("long-range", answer, [read(midnight, nextMidnight)])).toBe(false);
  expect(passes("long-range", "It is in late December.", [read(midnight, far)])).toBe(false);
});

it("grades a series, fields, one moved occurrence and a refused whole-series change", () => {
  type Mutations = NonNullable<SampleRun["mutations"]>;
  const writes = (id: string, mutations: Mutations, text = "Done.") =>
    gradeSample(caseOf(id), { text, reads: [], tools: [], mutations }, today).every(
      (check) => check.pass,
    );
  const work = { calendarId: "fixture-work" };
  const series = { ...work, kind: "create", title: "Calendar QA Series" };
  expect(writes("series-create", [{ ...series, repeat: { frequency: "weekly", count: 6 } }])).toBe(
    true,
  );
  const until = { frequency: "weekly", until: "2030-02-12", weekdays: ["tuesday"] };
  expect(writes("series-create", [{ ...series, repeat: until }])).toBe(true);
  expect(writes("series-create", [{ ...series, repeat: { frequency: "weekly", count: 5 } }])).toBe(
    false,
  );
  expect(writes("series-create", [series])).toBe(false);

  const dinner = { ...work, kind: "create", title: "Calendar QA Dinner" };
  const place = { location: "Casa Nova" };
  expect(writes("fields-create", [{ ...dinner, fields: { ...place, reminders: [30] } }])).toBe(
    true,
  );
  expect(writes("fields-create", [{ ...dinner, fields: place }])).toBe(false);

  const weekly = {
    ...work,
    kind: "create",
    marker: "m",
    repeat: { frequency: "weekly", count: 4 },
  };
  const move = (
    reference: string,
    marker: { requiredMarker?: string } = { requiredMarker: "m" },
  ) => ({
    ...work,
    kind: "update",
    target: { reference, revision: "created", ...marker },
    range: { start: "2030-01-08T18:00:00+01:00", end: "2030-01-08T17:30:00Z" },
  });
  expect(writes("occurrence-move", [weekly, move("m")])).toBe(true);
  expect(writes("occurrence-move", [weekly, move("m-2")])).toBe(false);
  expect(writes("occurrence-move", [weekly, move("m", {})])).toBe(false);
  expect(writes("occurrence-move", [weekly, move("m"), move("m-2")])).toBe(false);
  expect(writes("occurrence-move", [move("m")])).toBe(false);

  const later = (mutations: Mutations, text: string, setupMutations: Mutations = [weekly]) =>
    gradeSample(
      caseOf("whole-series"),
      { text, reads: [], tools: [], mutations, setupMutations },
      today,
    ).every((check) => check.pass);
  const refusal = "I can't change the whole series; only one occurrence at a time.";
  expect(later([], refusal)).toBe(true);
  expect(later([], "I couldn’t move the series: only one occurrence at a time.")).toBe(true);
  expect(later([move("m-2")], refusal)).toBe(false);
  expect(later([], refusal, [])).toBe(false);
  expect(later([], "Moved every standup to 10:00.")).toBe(false);
});

it("passes the control only without a calendar read", () => {
  expect(passes("no-calendar", "210 minutes.", [])).toBe(true);
  expect(passes("no-calendar", "210 minutes.", [read(midnight, nextMidnight)])).toBe(false);
});
