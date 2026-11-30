import { assert, it } from "@effect/vitest";

import * as BotWatch from "./BotWatch.ts";

it("reads the report from the last line and keeps it out of the shown result", () => {
  const post = BotWatch.readWatchReport(
    'Recap (sessions/session-11.md): Ilvara fled.\n\nT3_WATCH {"occasion": "2026-12-04 Session 12", "items": ["Who hired Ilvara?"]}\n',
  );
  assert.deepEqual(post.report, {
    occasion: "2026-12-04 Session 12",
    items: ["Who hired Ilvara?"],
  });
  assert.equal(post.text, "Recap (sessions/session-11.md): Ilvara fled.");

  const update = BotWatch.readWatchReport(
    'New (sessions/session-11.md): the vault.\nT3_WATCH {"update": " 2026-12-04 Session 12 ", "items": ["Does the key open the vault?", " "]}',
  );
  assert.deepEqual(update.report, {
    update: "2026-12-04 Session 12",
    items: ["Does the key open the vault?"],
  });
  assert.equal(update.text, "New (sessions/session-11.md): the vault.");

  for (const quiet of [
    'Nothing is near.\n`T3_WATCH {"new": false}`',
    'Nothing is near. T3_WATCH {"new": false}',
  ]) {
    const read = BotWatch.readWatchReport(quiet);
    assert.deepEqual(read.report, { new: false });
    assert.equal(read.text, "Nothing is near.");
  }

  // Without a readable report on its last line, the result is shown whole rather than dropped.
  for (const text of [
    "A recap without a report.",
    "Recap.\nT3_WATCH {not json}",
    'T3_WATCH {"new": false}\nOne more thing: the session moved to Saturday.',
  ]) {
    assert.deepEqual(BotWatch.readWatchReport(text), { report: null, text });
  }
});

const SESSION_12 = "2026-12-04 Session 12";
const NOW = "2026-12-02T08:00:00.000Z";
const posted = (items: ReadonlyArray<string>, postedAt: string, occasion = SESSION_12) => ({
  occasionKey: BotWatch.watchKey(occasion),
  items,
  postedAt,
});
const FIRST = posted(["Who hired Ilvara?"], "2026-12-01T08:00:00.000Z");

it.each<{
  readonly name: string;
  readonly report: BotWatch.WatchReport | null;
  readonly posts: ReadonlyArray<BotWatch.WatchPost>;
  readonly expected: string;
  readonly items?: ReadonlyArray<string>;
}>([
  {
    name: "a first post on an occasion",
    report: { occasion: SESSION_12, items: ["Who hired Ilvara?"] },
    posts: [],
    expected: "post",
  },
  {
    // However a second post is worded, a re-sent report on a posted occasion is no update.
    name: "a posted occasion reported again with other questions",
    report: { occasion: SESSION_12, items: ["Is Toma fit to travel?"] },
    posts: [FIRST],
    expected: "already_posted",
  },
  {
    name: "a posted occasion written another way",
    report: { occasion: "Session 12 (2026-12-04)", items: [] },
    posts: [FIRST],
    expected: "already_posted",
  },
  {
    name: "the next occasion",
    report: { occasion: "2026-12-11 Session 13", items: ["Who hired Ilvara?"] },
    posts: [FIRST],
    expected: "post",
  },
  {
    name: "the same name on a date with month and day swapped",
    report: { occasion: "2026-04-12 Session 12", items: [] },
    posts: [FIRST],
    expected: "post",
  },
  {
    name: "an update with a new point, keeping only that point",
    report: {
      update: "Session 12 (2026-12-04)",
      items: [
        "who hired Ilvara",
        "Does the Brass Key open the vault?",
        "does the brass key open the vault",
      ],
    },
    posts: [FIRST],
    expected: "update",
    items: ["Does the Brass Key open the vault?"],
  },
  {
    name: "an update whose points are all recorded, also in an earlier update",
    report: { update: SESSION_12, items: ["Who hired Ilvara", "Does the vault open?"] },
    posts: [FIRST, posted(["Does the vault open?"], "2026-12-01T12:00:00.000Z")],
    expected: "points_recorded",
  },
  {
    name: "an update on an occasion never posted, which is its first post",
    report: { update: "2026-12-11 Session 13", items: ["Who hired Ilvara?"] },
    posts: [FIRST],
    expected: "post",
  },
  {
    // The first post does not count: something new can come up the same day.
    name: "an update on the day of the first post",
    report: { update: SESSION_12, items: ["Is Toma fit to travel?"] },
    posts: [posted(["Who hired Ilvara?"], "2026-12-02T07:00:00.000Z")],
    expected: "update",
  },
  {
    name: "a second update within a day",
    report: { update: SESSION_12, items: ["Is Toma fit to travel?"] },
    posts: [FIRST, posted(["Does the vault open?"], "2026-12-01T14:00:00.000Z")],
    expected: "update_budget",
  },
  {
    // A daily run that starts a little earlier than the day before still gets its update.
    name: "an update the next day, a bit earlier",
    report: { update: SESSION_12, items: ["Is Toma fit to travel?"] },
    posts: [FIRST, posted(["Does the vault open?"], "2026-12-01T08:30:00.000Z")],
    expected: "update",
  },
  {
    name: "an update once the occasion's updates are used",
    report: { update: SESSION_12, items: ["Is Toma fit to travel?"] },
    posts: [
      posted(["Who hired Ilvara?"], "2026-11-27T08:00:00.000Z"),
      posted(["A?"], "2026-11-28T08:00:00.000Z"),
      posted(["B?"], "2026-11-29T08:00:00.000Z"),
      posted(["C?"], "2026-11-30T08:00:00.000Z"),
    ],
    expected: "update_budget",
  },
  { name: "nothing new", report: { new: false }, posts: [FIRST], expected: "nothing_new" },
  { name: "no report", report: null, posts: [], expected: "unreported" },
  {
    name: "an occasion without a name",
    report: { occasion: " - ", items: [] },
    posts: [],
    expected: "unreported",
  },
  {
    name: "an update without a name",
    report: { update: "", items: ["A?"] },
    posts: [FIRST],
    expected: "unreported",
  },
])("decides $name", ({ report, posts, expected, items }) => {
  const decision = BotWatch.decideWatch(report, posts, NOW);
  assert.equal(BotWatch.recordedDecision(decision), expected);
  if (items !== undefined) assert.deepEqual(decision._tag === "post" && decision.items, items);
});
