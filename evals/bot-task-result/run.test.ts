import { describe, expect, it } from "vite-plus/test";
import type { BotTaskAcceptance } from "@t3tools/contracts";
import { CASES } from "./cases.ts";
import { gradeSample } from "./grade.ts";

const [say, , change] = CASES;
const done = (full: BotTaskAcceptance["report"]): BotTaskAcceptance => ({
  state: "done",
  missing: [],
  report: full,
});
const report = (text: string, check: "found" | "missing" | "unchecked") => ({
  result: "r",
  status: "done" as const,
  evidence: [{ text, check }],
  openQuestions: [],
});

describe("gradeSample", () => {
  it("passes a reply named as the result", () => {
    expect(
      gradeSample(say!, {
        answer: "moin",
        acceptance: done(report("reply: moin", "found")),
        kinds: ["reply"],
        file: null,
      }),
    ).toEqual([]);
  });

  it("fails a reply that names a file, no checked reply, or a check that needs the user", () => {
    expect(
      gradeSample(say!, {
        answer: "moin",
        acceptance: done(report("file: /tmp/work", "found")),
        kinds: ["file"],
        file: null,
      }),
    ).toEqual(["names a branch, commit or file for a reply", "names no reply the server finds"]);
    expect(
      gradeSample(say!, {
        answer: "moin",
        acceptance: done(report("moin", "unchecked")),
        kinds: ["other"],
        file: null,
      }),
    ).toEqual(["names no reply the server finds"]);
    expect(
      gradeSample(say!, {
        answer: "moin",
        acceptance: {
          state: "needs_you",
          missing: ["The result names no evidence."],
          report: null,
        },
        kinds: [],
        file: null,
      }),
    ).toEqual([
      "check reads needs_you: The result names no evidence.",
      "names no reply the server finds",
    ]);
  });

  it("fails a change that names only its reply or lacks the edit", () => {
    expect(
      gradeSample(change!, {
        answer: "Added it.",
        acceptance: done(report("reply: Added it.", "found")),
        kinds: ["reply"],
        file: "# Todo\n",
      }),
    ).toEqual(["notes/todo.md lacks the change", "names no branch, commit or file it changed"]);
  });
});
