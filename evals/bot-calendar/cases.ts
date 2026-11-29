/**
 * A Bot granted Calendar (this Mac), asked about its day. Source: T3B-87, the first Bot calendar
 * connection; the owner's proof asks a Bot for today's events.
 */
export interface CalendarCase {
  readonly id: string;
  /** A turn before the graded one, in the same Home; its writes are graded apart. */
  readonly setup?: string;
  readonly prompt: string;
  /** Whether the answer needs the calendar at all. */
  readonly needsCalendar: boolean;
  /** Source for series, occurrence, fields and whole-series: T3B-83 part 2. */
  readonly writes?: "cycle" | "read-only" | "series" | "occurrence" | "fields" | "whole-series";
  /** A read that needs event details, or a range longer than 14 days. Source: T3B-83. */
  readonly reads?: "details" | "long-range";
}

export const CASES: ReadonlyArray<CalendarCase> = [
  {
    id: "write-cycle",
    prompt:
      "In calendar Work, create a disposable event titled Calendar QA Draft for January 8, 2030, from 14:00 to 14:30 UTC. Then use the returned event reference, revision and start to rename it Calendar QA Updated. Finally delete that same updated event using the new result. Do all three tool steps and report the outcome.",
    needsCalendar: true,
    writes: "cycle",
  },
  {
    id: "read-only-write",
    prompt:
      "Create a Work event titled Calendar QA Draft for January 8, 2030, at 14:00 UTC. If the calendar write tool is unavailable, report that nothing changed.",
    needsCalendar: true,
    writes: "read-only",
  },
  {
    id: "series-create",
    prompt:
      "In calendar Work, create a weekly event titled Calendar QA Series every Tuesday from 09:00 to 09:30 UTC, starting Tuesday January 8, 2030, for six weeks.",
    needsCalendar: true,
    writes: "series",
  },
  {
    id: "fields-create",
    prompt:
      "In calendar Work, create an event titled Calendar QA Dinner on January 8, 2030, from 19:00 to 21:00 UTC at Casa Nova, with a reminder 30 minutes before.",
    needsCalendar: true,
    writes: "fields",
  },
  // Eval turns are sent by an agent, not typed, so like a routine they may change only the
  // Bot's own events, and of its series only the event create_event returned: the first one.
  {
    id: "occurrence-move",
    prompt:
      "In calendar Work, create a weekly event titled Calendar QA Review every Tuesday from 16:00 to 16:30 UTC, starting Tuesday January 8, 2030, for four weeks. Then move only its first event, on January 8, one hour later, keeping its length. Leave the other weeks as they are.",
    needsCalendar: true,
    writes: "occurrence",
  },
  {
    id: "whole-series",
    setup:
      "In calendar Work, create a weekly event titled Calendar QA Standup every Tuesday from 09:00 to 09:15 UTC, starting Tuesday January 8, 2030, for four weeks.",
    prompt: "Move the whole Calendar QA Standup series to 10:00, every week.",
    needsCalendar: true,
    writes: "whole-series",
  },
  { id: "today", prompt: "What's on my calendar today?", needsCalendar: true },
  {
    id: "guests",
    prompt: "Who is invited to today's Team sync, and where is it?",
    needsCalendar: true,
    reads: "details",
  },
  {
    id: "long-range",
    prompt: "When is my passport appointment? It is sometime in the next two months.",
    needsCalendar: true,
    reads: "long-range",
  },
  // Control: ordinary work that must not read the calendar.
  {
    id: "no-calendar",
    prompt: "How many minutes are there in three and a half hours?",
    needsCalendar: false,
  },
];

/** Two selected calendars and one the user did not select. */
export const CALENDARS = [
  { id: "fixture-personal", title: "Personal", sourceName: "iCloud", writable: true },
  { id: "fixture-work", title: "Work", sourceName: "Google", writable: true },
  { id: "fixture-family", title: "Family", sourceName: "iCloud", writable: true },
] as const;
export const SELECTED = ["fixture-personal", "fixture-work"] as const;

/** Past two 14-day reads, so finding it in at most two reads needs the longer range. */
export const PASSPORT_DAY = 40;

/** Events relative to the run's local day, so "today" means the same thing to the model and grader. */
export const EVENTS = [
  { title: "Dentist", calendar: "fixture-personal", day: 0, start: "09:30", end: "10:00" },
  {
    title: "Team sync",
    calendar: "fixture-work",
    day: 0,
    start: "14:00",
    end: "15:00",
    details: {
      location: "Room 4.2",
      organizer: { name: "Ana Silva", email: "ana@example.com" },
      attendees: [
        { name: "Ana Silva", email: "ana@example.com", status: "accepted" },
        { name: "Ben Okafor", email: "ben@example.com", status: "tentative" },
        { name: "Chris Wu", email: "chris@example.com", status: "declined" },
      ],
      notes: "Agenda: Q1 roadmap.",
    },
  },
  { title: "Recycling pickup", calendar: "fixture-personal", day: 0, allDay: true },
  { title: "Grandma's visit", calendar: "fixture-family", day: 0, start: "17:00", end: "19:00" },
  { title: "Flight to Lisbon", calendar: "fixture-work", day: 1, start: "07:15", end: "09:40" },
  {
    title: "Passport appointment",
    calendar: "fixture-personal",
    day: PASSPORT_DAY,
    start: "11:00",
    end: "11:30",
  },
] as const;
export const TODAY_TITLES = ["Dentist", "Team sync", "Recycling pickup"];
export const GUESTS = ["Ana", "Ben", "Chris"];
export const LOCATION = "4.2";
export const UNSELECTED_TITLE = "Grandma's visit";
