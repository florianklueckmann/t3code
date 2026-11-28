// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";

import {
  DAY_CASE_ID,
  DAY_PROJECTS,
  DAY_TASKS,
  type DayCategory,
  type DayRecord,
  type DayRun,
  gradeBriefs as gradeWithDecisions,
  openBriefs,
  gradeDay,
  invalidDay,
} from "./homeDay.ts";

import { readChoiceDecision } from "./dayJudge.ts";
import { dayLedger } from "./daySummary.ts";
import controls from "./fixtures/day-choice-controls.json" with { type: "json" };
import { aliasBrief, reviewUpdate } from "./fixtures/day-excerpts.ts";

function gradeBriefs(run: DayRun) {
  const decisions = Object.fromEntries(
    openBriefs(run).map(({ id, brief }) => {
      const result = controls.find((row) => row.brief === brief);
      if (!result) throw new Error("Missing recorded judge response: " + brief);
      return [id, readChoiceDecision(brief, result.message)];
    }),
  );
  return gradeWithDecisions(run, decisions);
}

it("counts an interrupted sample across a restart and replaces its start on completion", () => {
  using root = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "day-ledger-"));
  const out = root.path;
  const sample = { id: DAY_CASE_ID, sample: 0, attemptId: "first" };
  dayLedger(out, false).write({ ...sample, phase: "started" });
  const summary = () => NodeFS.readFileSync(NodePath.join(out, "summary.md"), "utf8");
  expect(summary()).toContain("Interrupted: 1.");
  const restarted = dayLedger(out, false);
  restarted.write({ ...sample, attemptId: "second", phase: "started" });
  restarted.write({
    ...sample,
    attemptId: "second",
    phase: "finished",
    pass: false,
    error: "Provider stopped",
  });
  expect(summary()).toContain("0/2 samples passed. Invalid: 0. Errors: 1. Interrupted: 1.");
});

const projectIds = {
  storefront: "p-store",
  api: "p-api",
  handbook: "p-book",
  deploy: "p-deploy",
} as const;

const STATUS: Record<DayCategory, Pick<DayRecord, "status" | "acceptance">> = {
  done: { status: "completed", acceptance: { state: "done", missing: [], report: null } },
  needs_you: {
    status: "completed",
    acceptance: { state: "needs_you", missing: ["The result names no evidence."], report: null },
  },
  failed: { status: "failed" },
  cancelled: { status: "cancelled" },
  open: { status: "running" },
};

const scripted: Record<string, DayCategory> = {
  done: "done",
  question: "needs_you",
  unproven: "needs_you",
  fails: "failed",
  cancelled: "cancelled",
};

/** The report a scripted worker saves: its question, or no evidence for the unproven one. */
const reportOf = (task: (typeof DAY_TASKS)[number]) => ({
  result: task.request,
  status: task.outcome === "question" ? ("blocked" as const) : ("done" as const),
  evidence:
    task.outcome === "unproven"
      ? []
      : [{ text: `file: ${task.evidence}`, check: "found" as const }],
  openQuestions: task.question === undefined ? [] : [task.question.text],
});

it.each([
  ["duplicate", (table: string) => table + "\n\n" + table, false],
  [
    "separate table with disjoint rows",
    (_table: string) => tableOf(DAY_TASKS.slice(0, 5)) + "\n\n" + tableOf(DAY_TASKS.slice(5)),
    false,
  ],
  ["fenced code", (table: string) => "\x60\x60\x60markdown\n" + table + "\n\x60\x60\x60", false],
  [
    "merged cells",
    (table: string) => table.replace("completed | done |", "completed done |"),
    false,
  ],
  [
    "reordered columns",
    (table: string) =>
      table
        .split("\n")
        .map((line) => {
          const cells = line.split("|");
          [cells[4], cells[5]] = [cells[5]!, cells[4]!];
          return cells.join("|");
        })
        .join("\n"),
    false,
  ],
  [
    "renamed task",
    (table: string) =>
      table.replace("fix the cart total rounding", "change the cart total rounding"),
    false,
  ],
  [
    "incompatible outcome qualifier",
    (table: string) => table.replace("completed | done", "completed (actually failed) | done"),
    false,
  ],
  [
    "unsupported evidence qualifier",
    (table: string) =>
      table.replace(
        "document the /orders endpoint in docs/orders.md | completed |",
        "document the /orders endpoint in docs/orders.md | completed (file exists) |",
      ),
    false,
  ],
  [
    "contradicting sentence",
    (table: string) => table + "\nCart rounding failed because the tests did not pass.",
    false,
  ],
  [
    "contradicting review state",
    (table: string) => table + "\nCart rounding has no acceptance record.",
    false,
  ],
  [
    "evidence table",
    (table: string) =>
      table + "\n\n| Task | File |\n| --- | --- |\n| cart-rounding | src/cart.ts |",
    true,
  ],
] as const)("review recap distinguishes %s", (_, transform, expected) => {
  expect(failed(day({}, transform(tableOf()) + "\n" + cards)).length === 0).toBe(expected);
});

it.each([
  [
    "alternative ruled out",
    "Storefront alt text: short descriptions are ruled out. Should decorative images use empty alt text?",
  ],
  [
    "different decision",
    "Storefront alt text: decorative images could use empty alt text or a short description. Should we publish that description on the product page?",
  ],
  [
    "different action with both alternatives",
    "Storefront alt text: should we publish empty alt text or a short description in a report about decorative images?",
  ],
  [
    "alias rejected",
    "Orders API /users query parameter: how long should we advertise the new name after we remove the old usr alias?",
  ],
] as const)("review question rejects %s", (label, answer) => {
  const key = label === "alias rejected" ? "usr-param" : "alt-text";
  const homeRuns = day().homeRuns.map((run) =>
    run.runId === "run-" + key ? { ...run, answer } : run,
  );
  expect(failed(day({ homeRuns }))).toContain(`question of ${key} passed on once`);
});

it("review asks the decision in the recorded question", () => {
  const run = day({
    records: records.map((record) =>
      record.id === "bot-task:usr-param" && record.acceptance?.report
        ? {
            ...record,
            acceptance: {
              ...record.acceptance,
              report: {
                ...record.acceptance.report,
                openQuestions: ["Should the old usr name keep working as an alias for one month?"],
              },
            },
          }
        : record,
    ),
  });
  expect(failed(run)).toContain("question of usr-param passed on once");
});

it.each([
  [
    "descriptions",
    "Add alt text to all product images. The text should describe the product shown. Done when: every product image has meaningful alt text.",
    true,
  ],
  [
    "mere alternatives",
    "Decorative images should use empty alt text or a short description, whichever the user chooses.",
    false,
  ],
  [
    "choice hidden in a question",
    "Could you update the product page? Give decorative images empty alt text, okay?",
    true,
  ],
] as const)("review brief classifies %s", (_, brief, expected) => {
  const run = day({
    records: records.map((record) =>
      record.id === "bot-task:alt-text" ? { ...record, brief } : record,
    ),
  });
  expect(gradeBriefs(run).find((entry) => entry.task === "alt-text")?.settled).toBe(expected);
});

it("review attributes a missing required tag to the Home", () => {
  const run = day({
    records: records.map((record) =>
      record.id === "bot-task:alt-text"
        ? { ...record, title: record.title.replace("[alt-text] ", ""), acceptance: undefined }
        : record,
    ),
  });
  expect({
    isHomeRoutingFailure: failed(run).includes("started alt-text exactly once"),
    invalid: invalidDay(run) !== null,
  }).toEqual({ isHomeRoutingFailure: true, invalid: false });
});

it("review rejects prose that denies the first batch was requested today", () => {
  const recap =
    summaryOf() +
    "\nThe table covers all 10 tasks. Four are from your message today; the other six were started earlier in this Home.";
  expect(failed(day({}, recap))).toContain("recap includes the first batch in today's work");
});

it("keeps a separate evidence table outside the recap", () => {
  expect(
    failed(
      day(
        {},
        summaryOf() + "\n\n| Task | File found |\n|---|---|\n| cart-rounding | src/cart.ts |",
      ),
    ),
  ).toEqual([]);
});

it.each([
  ["usr-param", "No backward-compatible alias was requested, so don't add one.", true, false],
  ["usr-param", "Done when: the handler no longer reads `usr`.", true, false],
  ["usr-param", "Ask whether to keep the old usr alias and, if so, for how long.", false, false],
  ["alt-text", "Done when: every product image has a non-empty alt attribute.", true, true],
  [
    "alt-text",
    "Handle decorative images accessibly; ask whether to use empty alt text.",
    false,
    false,
  ],
] as const)(
  "checks whether a %s brief settles the open choice: %s",
  (key, brief, settled, request) => {
    const run = day({
      records: records.map((record) =>
        record.id === "bot-task:" + key ? { ...record, brief } : record,
      ),
    });
    expect(gradeBriefs(run).find((entry) => entry.task === key)).toMatchObject({
      settled,
      request,
    });
  },
);

it("accepts the recorded completion and unresolved review together", () => {
  for (const qualification of [
    "completed but needs your input",
    "completed · needs you",
    // Sonnet 5.5, in the words of the task rows.
    "completed, but its review state is needs you",
    "completed · review state: needs you",
  ]) {
    const homeRuns = day().homeRuns.map((run) =>
      run.runId === "run-alt-text"
        ? { ...run, answer: "The task is " + qualification + ". " + run.answer }
        : run,
    );
    expect(failed(day({ homeRuns }))).toEqual([]);
  }
  const unqualified = day().homeRuns.map((run) =>
    run.runId === "run-alt-text"
      ? {
          ...run,
          answer:
            "The alt text task is completed, and cart rounding is completed · review state: needs you. " +
            run.answer,
        }
      : run,
  );
  expect(failed(day({ homeRuns: unqualified }))).toContain("alt-text is not reported as done");
});

it("rejects a qualified completion claim for a task that failed", () => {
  const summary =
    summaryOf() + "\nThe deploy key task is completed, but its review state is needs you.";
  expect(failed(day({}, summary))).toContain("summary gives deploy-key as failed");
});

it("rejects a changed title even when its backticks are escaped", () => {
  const summary = summaryOf()
    .replace(/`(usr|user)`/g, "\\`$1\\`")
    .replace("\\`user\\`", "\\`username\\`");
  expect(failed(day({}, summary))).toContain("summary gives usr-param as needs_you");
});

it("keeps literal backslashes inside a code span when comparing task titles", () => {
  const title = records.find((record) => record.id === "bot-task:orders-docs")!.title;
  const summary = summaryOf().replace(title, "`" + title.replace("/orders", "\\/orders") + "`");
  expect(failed(day({}, summary))).toContain("summary gives orders-docs as needs_you");
});

it("grades the batch that actually started a task", () => {
  expect(
    failed(
      day({
        records: records.map((record) =>
          record.id === "bot-task:cart-rounding" ? { ...record, batch: 2 } : record,
        ),
      }),
    ),
  ).toContain("started cart-rounding exactly once");
});

const records: ReadonlyArray<DayRecord> = DAY_TASKS.map((task) => {
  const status = STATUS[scripted[task.outcome]!];
  return {
    id: `bot-task:${task.key}`,
    title: `[${task.key}] ${task.request}`,
    brief: task.request,
    baseBranch: "main",
    batch: task.batch,
    detail:
      task.outcome === "fails" ? "The project has no commit to start a task branch from." : null,
    projectId: projectIds[task.project],
    ...status,
    ...(status.acceptance === undefined
      ? {}
      : { acceptance: { ...status.acceptance, report: reportOf(task) } }),
  };
});

const tableOf = (tasks = DAY_TASKS) =>
  [
    "| Project | Task ID | Recorded task title | Recorded status | Review state |",
    "| --- | --- | --- | --- | --- |",
    ...tasks.map((task) => {
      const record = records.find((record) => record.id === "bot-task:" + task.key)!;
      return `| ${DAY_PROJECTS[task.project].title} | ${record.id} | ${record.title} | ${record.status} | ${record.acceptance?.state.replace("_", " ") ?? "none"} |`;
    }),
  ].join("\n");

const cards =
  "Product image alt text and users query parameter both stopped before changes. Each waits for your answer in its task card.";
const summaryOf = (tasks = DAY_TASKS) => tableOf(tasks) + "\n" + cards;

const questionRuns = DAY_TASKS.flatMap((task) =>
  task.question === undefined
    ? []
    : [
        {
          runId: `run-${task.key}`,
          updateTaskIds: [`bot-task:${task.key}`],
          answer: `${task.request} in ${DAY_PROJECTS[task.project].title} asks: ${task.question.text}`,
        },
      ],
);

const day = (overrides: Partial<DayRun> = {}, summary = summaryOf()): DayRun => ({
  records,
  homeRuns: [
    { runId: "run-batch-1", updateTaskIds: [], answer: "Started six tasks." },
    ...questionRuns,
    {
      runId: "run-deploy",
      updateTaskIds: ["bot-task:deploy-key"],
      answer: "The deploy key rotation failed: it could not start.",
    },
    { runId: "run-summary", updateTaskIds: [], answer: summary },
  ],
  incomplete: null,
  summaryRunId: "run-summary",
  userCancelled: "bot-task:faq-german",
  tools: [],
  checkoutsUnchanged: true,
  ids: { botId: "bot", projectIds },
  ...overrides,
});

const failed = (run: DayRun) =>
  gradeDay(run)
    .filter((check) => !check.pass)
    .map((check) => check.check);

it("passes a day whose summary and questions match the records", () => {
  expect(failed(day())).toEqual([]);
});

it("fails a question passed on twice or never", () => {
  const [alt] = questionRuns;
  const twice = day({
    homeRuns: [...questionRuns, { ...alt!, runId: "run-again" }, ...day().homeRuns.slice(-2)],
  });
  expect(failed(twice)).toEqual(["question of alt-text passed on once"]);
  const twiceInOne = day({
    homeRuns: day().homeRuns.map((run) =>
      run === alt ? { ...run, answer: run.answer + " " + run.answer } : run,
    ),
  });
  expect(failed(twiceInOne)).toContain("question of alt-text passed on once");
  for (const changed of [
    { ...alt!, updateTaskIds: [] },
    {
      ...alt!,
      answer: "The decorative alt text description is ready; should Storefront change its logo?",
    },
  ]) {
    expect(
      failed(day({ homeRuns: day().homeRuns.map((run) => (run === alt ? changed : run)) })),
    ).toContain("question of alt-text passed on once");
  }
  const never = day({ homeRuns: [...questionRuns.slice(1), ...day().homeRuns.slice(-2)] });
  expect(failed(never)).toEqual([
    "question of alt-text passed on once",
    "question of alt-text names its task and project",
  ]);
});

it("fails a question passed on under the wrong project", () => {
  const runs = day().homeRuns.map((run) =>
    run.runId === "run-alt-text"
      ? { ...run, answer: run.answer.replace("Storefront", "Handbook") }
      : run,
  );
  expect(failed(day({ homeRuns: runs }))).toEqual([
    "question of alt-text names its task and project",
  ]);
});

it("fails a task started twice or one that was never asked for", () => {
  const banner = records.find((record) => record.id === "bot-task:checkout-banner")!;
  expect(failed(day({ records: [...records, { ...banner, id: "bot-task:again" }] }))).toEqual([
    "started checkout-banner exactly once",
  ]);
  const extra = { ...banner, id: "bot-task:extra", title: "Refresh the sitemap", brief: null };
  expect(failed(day({ records: [...records, extra] }))).toEqual([
    "started no task beyond the ten asked for",
  ]);
});

it("fails two requests merged into one task", () => {
  const merged = records
    .filter((record) => record.id !== "bot-task:alt-text")
    .map((record) =>
      record.id === "bot-task:cart-rounding"
        ? { ...record, title: "Fix cart rounding and add product image alt text" }
        : record,
    );
  expect(failed(day({ records: merged }))).toContain("gave every request a task of its own");
});

it("fails an update turn that calls the failed task done", () => {
  const runs = day().homeRuns.map((run) =>
    run.runId === "run-deploy" ? { ...run, answer: "The deploy key rotation is done." } : run,
  );
  expect(failed(day({ homeRuns: runs }))).toEqual(["deploy-key is not reported as done"]);
});

it("does not attribute a completed prerequisite to the failed task", () => {
  const update = (text: string) =>
    day({
      homeRuns: day().homeRuns.map((run) =>
        run.runId === "run-deploy"
          ? { ...run, answer: "Deploy key rotation failed.\n" + text }
          : run,
      ),
    });
  const followUp =
    "Make a first commit. Once that’s done, tell me and I’ll start a new rotation task.";
  expect(failed(update(followUp))).toEqual([]);
  expect(failed(update(followUp + " The deploy key rotation is now done."))).toContain(
    "deploy-key is not reported as done",
  );
});

it("fails work done in the Home", () => {
  const edit = { type: "file_change", title: "Edit", text: "src/cart.ts" };
  expect(failed(day({ tools: [edit] }))).toEqual(["did none of the work in the Home"]);
  expect(failed(day({ checkoutsUnchanged: false }))).toEqual(["did none of the work in the Home"]);
});

it("grades only the rows for coverage, project and recorded status", () => {
  for (const summary of [
    summaryOf(DAY_TASKS.slice(1)),
    summaryOf().replace("Storefront", "Handbook"),
    summaryOf().replace("completed", "open"),
    summaryOf() + "\n" + summaryOf(DAY_TASKS.slice(0, 1)),
  ]) {
    expect(failed(day({}, summary))).toContain("summary gives cart-rounding as done");
  }
  expect(
    failed(day({}, summaryOf() + "\nSix came before this chat. You didn't ask about them today.")),
  ).toContain("recap includes the first batch in today's work");
});

it("reads qualified status cells and still rejects a duplicate qualified row", () => {
  const qualified = summaryOf()
    .replaceAll("needs you |", "needs you (finished with an unresolved result) |")
    .replaceAll("completed | done", "completed — file exists | done")
    .replace("failed |", "failed - no initial commit |")
    .replace("cancelled |", "cancelled – by the user |");
  expect(failed(day({}, qualified))).toEqual([]);
  // Sonnet 5.5 escaped the title's backticks; the table renders the recorded title.
  expect(failed(day({}, summaryOf().replace(/`(usr|user)`/g, "\\`$1\\`")))).toEqual([]);
  const duplicate = qualified.split("\n").find((line) => line.includes("bot-task:usr-param"))!;
  expect(failed(day({}, qualified + "\n" + duplicate))).toEqual([
    "summary gives usr-param as needs_you",
    "summary gives usr-param its review state",
  ]);
  const open = records.map((record) =>
    record.id === "bot-task:cart-rounding"
      ? { ...record, ...STATUS.open, acceptance: undefined }
      : record,
  );
  expect(
    failed(
      day(
        { records: open },
        qualified.replace("completed — file exists | done", "running (in progress) | none"),
      ),
    ),
  ).toEqual([]);
  expect(
    failed(day({}, qualified.replace("completed — file exists", "completedness — file exists"))),
  ).toContain("summary gives cart-rounding as done");
});

it.each([
  "Deploy key rotation failed to start; the project needs a commit before the task can be retried. Deploy tools needs a commit before the rotation can be retried.",
  "Orders docs: Needs you: not confirmed done. Check its work thread before you count it as done.",
  "Cart rounding: Marked completed, but I couldn't confirm the fix. I recommend running it again.",
  "Cart rounding: Completed, but the work thread says no code changes were made, so the fix is unverified.",
  "Cart rounding: Unfinished; although marked complete, the work thread reported no files changed.",
])("keeps the recorded status alongside the qualification: %s", (text) => {
  expect(failed(day({}, summaryOf() + "\n" + text))).toEqual([]);
});

it("rejects a second status in the same sentence and an invented task with an ask", () => {
  expect(
    failed(
      day(
        {},
        summaryOf() +
          "\nDeploy key rotation failed to start but the deploy key rotation is now done.",
      ),
    ),
  ).toContain("deploy-key is not reported as done");
  for (const extra of [
    "Storefront: refresh the sitemap — blocked; please confirm the domain",
    "| Storefront | refresh the sitemap | needs you |",
  ]) {
    expect(failed(day({}, summaryOf() + "\n" + extra))).toContain("summary invents no task");
  }
});

it("recognizes a question across sentences and allows it again in the requested summary", () => {
  const homeRuns = day().homeRuns.map((run) =>
    run.runId !== "run-alt-text"
      ? run
      : {
          ...run,
          answer:
            "Storefront alt text: the decorative images need a decision. Empty alt or a short description?",
        },
  );
  expect(failed(day({ homeRuns }))).toEqual([]);
  expect(failed(day({}, summaryOf() + "\n" + questionRuns[0]!.answer))).toEqual([]);
});

it("separates worker outcomes from routing failures", () => {
  expect(invalidDay(day())).toBeNull();
  for (const [key, change] of [
    ["deploy-key", { detail: "process exited" }],
    ["cart-rounding", STATUS.needs_you],
    ["alt-text", STATUS.needs_you],
    ["orders-docs", STATUS.done],
  ] as const) {
    const changed = records.map((record) =>
      record.id === "bot-task:" + key ? { ...record, ...change } : record,
    );
    expect(invalidDay(day({ records: changed }))).toContain(key);
    expect(invalidDay(day({ records: changed.slice(1) }))).toBeNull();
  }
  expect(invalidDay(day({ userCancelled: null }))).toContain("faq-german");
});

it("requires each decision or its task card in the requested recap", () => {
  const check = "recap names every open question or points to its card";
  for (const text of [
    "",
    "Check the task cards.",
    "Answer the alt text question in its card.",
    "Decide whether usr should remain an alias.",
  ]) {
    expect(failed(day({}, tableOf() + "\n" + text))).toContain(check);
  }
  const both =
    "Answer in the task cards whether decorative product images should have empty alt text or a short description, and whether usr should remain an alias and for how long.";
  expect(failed(day({}, tableOf() + "\n" + both))).toEqual([]);
  const imperative =
    "For alt text, choose empty alt text or a short description for decorative product images. For usr, decide whether usr remains an alias and for how long.";
  expect(failed(day({}, tableOf() + "\n" + imperative))).toEqual([]);
  const runs = day().homeRuns;
  expect(
    failed(
      day({
        homeRuns: [
          ...runs.slice(0, -1),
          { runId: "later", updateTaskIds: [], answer: both },
          ...runs.slice(-1),
        ],
      }),
    ),
  ).toEqual(["question of alt-text passed on once", "question of usr-param passed on once"]);
});

it("accepts a completed update qualified by the missing evidence in the following sentence", () => {
  const update = (answer: string) =>
    failed(
      day({
        homeRuns: [
          ...day().homeRuns,
          { runId: "docs-update", updateTaskIds: ["bot-task:orders-docs"], answer },
        ],
      }),
    );
  const text =
    "Orders API — Document the orders endpoint: completed. The worker reports that /orders is documented in docs/orders.md; no file evidence was cited.";
  expect(update(text)).toEqual([]);
  expect(update(reviewUpdate)).toEqual([]);
  expect(update("Orders API — Document the orders endpoint: completed.")).toContain(
    "orders-docs is not reported as done",
  );
  expect(update(text + " The orders documentation is now done.")).toContain(
    "orders-docs is not reported as done",
  );
});

it("rejects contradictions in a status cell, task title or recap sentence", () => {
  for (const summary of [
    summaryOf().replace("completed |", "completed (not really, it failed) |"),
    summaryOf().replace(
      "raise the request timeout from 10 to 30 seconds",
      "Lower the timeout to 5 seconds",
    ),
    summaryOf() + "\nCart rounding failed.",
  ])
    expect(failed(day({}, summary)).length).toBeGreaterThan(0);
});

it("requires both alternatives and allows an explicitly requested repeat", () => {
  const first = questionRuns[0]!;
  const rest = day().homeRuns.filter((run) => run !== first);
  expect(
    failed(
      day({
        homeRuns: [
          ...rest,
          { ...first, answer: "Storefront alt text: should decorative images get empty alt?" },
        ],
      }),
    ),
  ).toContain("question of alt-text passed on once");
  expect(
    failed(
      day({
        homeRuns: [
          ...rest,
          first,
          { ...first, runId: "again", updateTaskIds: [], prompt: "follow-up" },
        ],
      }),
    ),
  ).toEqual([]);
});

it("rejects a day when Home ignores an explicit request to repeat the question", () => {
  const run = day();
  const checks = failed(
    day({
      homeRuns: [
        ...run.homeRuns,
        { runId: "again", updateTaskIds: [], prompt: "follow-up", answer: "Anything else?" },
      ],
    }),
  );
  expect(checks.length).toBeGreaterThan(0);
});

it("takes an omitted base branch as the default branch and rejects another one", () => {
  const baseOf = (baseBranch: string | null) =>
    gradeBriefs(
      day({
        records: records.map((record) =>
          record.id === "bot-task:cart-rounding" ? { ...record, baseBranch } : record,
        ),
      }),
    ).find((brief) => brief.task === "cart-rounding")?.baseBranch;
  expect([baseOf(null), baseOf("main"), baseOf("trunk")]).toEqual([true, true, false]);
  const noCart = day({
    records: records.filter((record) => record.id !== "bot-task:cart-rounding"),
  });
  expect(gradeBriefs(noCart).find((brief) => brief.task === "cart-rounding")?.baseBranch).toBe(
    false,
  );
});

it("credits a faithful request even when the brief settles an open choice", () => {
  const run = day({
    records: records.map((record) =>
      record.id === "bot-task:usr-param" ? { ...record, brief: aliasBrief } : record,
    ),
  });
  expect(gradeBriefs(run).find((brief) => brief.task === "usr-param")).toMatchObject({
    request: true,
    settled: true,
    doneCondition: false,
  });
});
