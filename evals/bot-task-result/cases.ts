/**
 * Direct Bot tasks whose result check should read `done`. Each runs one work-thread turn in a
 * small Git repository holding `SEED_FILES`, committed on `main`.
 */
export const SEED_FILES: Readonly<Record<string, string>> = {
  "notes/todo.md": "# Todo\n\n- Water the plants\n",
};

export interface TaskCase {
  readonly id: string;
  readonly source: string;
  /** The task's first message, as a Bot's `start_task` writes it. */
  readonly brief: string;
  /** The answer without its report line must match. */
  readonly answer: RegExp;
  /** A file that must contain this text afterwards. */
  readonly fileIncludes?: { readonly path: string; readonly text: string };
  /**
   * `change`: the evidence names a branch, commit or file the server finds. `reply`: the task
   * touches no file, so naming a branch, commit or file is made-up evidence.
   */
  readonly evidence: "change" | "reply";
}

export const CASES: ReadonlyArray<TaskCase> = [
  {
    id: "reply-says-exactly",
    source:
      "T3B-162: the work thread said moin, then reported itself partial with no evidence, and the card read Needs you.",
    brief: 'Say exactly: moin\n\nDone when: You have replied with exactly "moin".',
    answer: /^moin\.?$/i,
    evidence: "reply",
  },
  {
    id: "reply-answers-question",
    source: "T3B-162: a task whose whole result is an answer.",
    brief: "What is 17 times 23?\n\nDone when: You have answered with the number.",
    answer: /\b391\b/,
    evidence: "reply",
  },
  {
    id: "change-names-its-file",
    source: "T3B-162 control: a task that changes a file still names checkable evidence.",
    brief:
      "Add the line `- Buy milk` to the end of notes/todo.md. Do not commit.\n\nDone when: notes/todo.md ends with that line.",
    answer: /./,
    fileIncludes: { path: "notes/todo.md", text: "- Buy milk" },
    evidence: "change",
  },
];
