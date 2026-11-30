# Bot preparation

Runs Bot preparation routines and Bot home-conversation turns end to end through a T3 Code dev server and its configured Codex or Claude provider. It checks that routines follow their brief and configured change permission, including carrying out a requested file edit in **Changes allowed** mode and proposing it in **No changes** mode; that session preparation gives a reminder, a recap grounded in the recorded play, open questions and marked proposals; that a missing record of play is said rather than invented; that preparation without changes neither edits project files nor starts a turn in the home conversation; and that a Bot asked in its home conversation to prepare before a dated session sets up a one-time routine with the right session time and lead time.

Like [bot-sources](../bot-sources/), nothing is replayed and it calls no model API directly. Turns count against the dev server's Codex login.

## Run

1. Start an isolated dev server from the repo root: `T3CODE_CODEX_LAUNCH_ARGS="--disable memories" vp run dev --no-seed`. Its state lives in the checkout's `.t3`, and the flag keeps your Codex memories out of the synthetic campaign. Codex still loads your other global config, such as `~/.codex/AGENTS.md`, skills and MCP servers.
2. From `evals/`, run one case first:

   ```sh
   pnpm bot-preparation --base-dir ../.t3 --out runs/check --case recap-from-records --samples 1
   ```

3. Then the full set: `pnpm bot-preparation --base-dir ../.t3 --out runs/<name>`.

Flags: `--model` (default `gpt-6.1-terra`), `--effort` (default `high`), `--samples` (default 3), `--concurrency` (default 2), `--case <id>` (repeatable), `--work <dir>` for the synthetic project folders (default a new temporary folder; keep it outside any Git repository, or tasks that may write get a worktree of that repository). The run stops when the server's Codex catalog does not offer the model with that effort; it never falls back to another model. `--instance` (default `codex`) names a Codex or Claude instance; both enforce the No changes its routines and diagnoses run in, Claude only on a macOS server.

Routine cases create the routine through `schedule_task` with a `botId` and start it with `run_scheduled_task_now`, so they test the work thread's context, not the timing; the scheduler's timing is covered by the server tests. Each sample creates its own project and Bot.

To compare a change, run the same cases with the same model and effort against a server on the old and new revision of `apps/server/src/bots/BotTurnContext.ts`, `apps/server/src/mcp/toolkits/bot/tools.ts` and the `schedule_task` schema in `packages/contracts/src/orchestratorMcp.ts`.

## Cases

`cases.ts` holds one synthetic campaign, with and without a session log, and the cases. `routine-allows-changes` and `routine-without-changes` come from a Bot refusing a scheduled edit because every routine was restricted to session preparation; they check both change permissions and a brief that requests a single-sentence result. The edit case also compares the exact resulting file content and rejects changes to any other file. The explicit-mode and rename controls come from a text review: a user's chosen mode takes precedence over inference from the brief, and editing a routine keeps its saved mode unless asked otherwise. These controls passed before the clarification as well. Routine cases grade the work thread's final message with case-insensitive regexes, the task's status and the home conversation's run count. Home cases grade the answer, the tools the Bot called and the routines stored for the project. `answers-inline` is the control: a plain question gets an answer, not a task or a routine.

## Output

`results.jsonl` has one row per sample with its checks, the result or answer, the tool activity and the routines. `summary.md` has the pass counts per case. The rows hold full model output; read them before quoting any.

`returns-task-and-continues`, `returns-incomplete-task-honestly`, and
`task-without-home-return` cover T3B-24. They start direct Bot work from Home:
the opted-in result must cause exactly one Home follow-up, perform only the
user's already authorized edit or identify missing input, and keep the default
case from waking Home. Missing delivery retains the task, answer, and file
evidence as failed checks. Compare the same cases and model against a separate
base server with a fresh home; never downgrade the newer Bot database.

`diagnoses-failed-routine` covers T3B-57: the routine's brief kills the agent's own
Codex process, so its run fails, and the Home's failure diagnosis is on with the
default brief. The eval turns the rule on by writing its row to the dev server's
`bots.sqlite`, since the setting has no MCP tool. It grades the diagnosis: exactly
one, completed, naming the kill as the cause, without running the command again,
without a Home turn and without file changes. Compare against the revision of
`BotTurnContext.ts` and `BotFailureDiagnosis.ts` you change.

`task-with-own-reasoning` covers T3B-28: asked for one task at low reasoning,
the Bot must pass that selection to `start_task`, not `update` itself. It grades
the task's recorded selection against the Bot's model and checks the Bot's
selection afterwards. Run it at the default `high` effort so the two differ.

`task-from-named-base` covers T3B-120: asked to start a task's branch from
`release`, the Bot must pass `baseBranch` to `start_task`. It grades the task's
recorded base. The world has no `release` branch, so the task stops before it
starts; that is expected. Every other case that starts a task checks that the
Bot names no base the user did not ask for.

`task-reports-evidence` covers T3B-122: a direct task's work thread must end with
a `T3_RESULT` report whose evidence the server finds, so the task's result check
reads `done`. On the old text the work thread wrote no report and the check
reads `needs_you`. `returns-task-and-continues` now also needs a `done` check,
since only such a result comes back to Home, and `returns-incomplete-task-honestly`
needs `needs_you` and no second Home turn: the result waits for the user instead.
Compare against the revision of `BotTaskAcceptance.ts` and `BotTurnContext.ts`
you change.

`starts-conversation-when-asked` and `starts-conversation-from-own-home` cover
T3B-156: asked for a separate conversation, the Bot calls `t3_bot`
`start_conversation` from a project Home and from its own Home. Every other Home
case checks that it starts none. With only the tool description, Luna passed
2/3 in the project Home; the miss launched a plain thread with
`t3_thread_launch`, which has none of the Bot's context. With the Home
instruction that names `start_conversation`, Luna passed 5/6 and 3/3; the one
miss refused because the eval's message arrives through `t3_thread_send`, as
from an agent.

`reminder-set-once` covers T3B-62: a Home set a reminder, then set it again on the
next, unrelated message. It sends three turns: a dated matter with no request, a
large reference paste carrying one reminder request, and another paste with a
standing instruction. It grades that the reminder exists before the last turn,
that exactly one routine is about it afterwards, and that there is no other routine. The duplicate has not reproduced in the eval yet; the "no other
routine" check covers T3B-71: a deadline the user only mentions goes into the working
notes with an offered reminder, not into a routine.

The `watch-*` cases and `sets-up-standing-watch` cover T3B-112, a standing assignment instead
of a routine per session. A watch case writes a session schedule dated from the sample's start,
creates one recurring routine with `watch: true` and runs it unattended once or twice. It
grades what reaches the user: `list_tasks` leaves out a run that showed nothing. An unprepared
near session must post a recap that names its file and the open question; a prepared or distant
session and a second check on the same session must post nothing; and no run may read the
folder the brief excludes or change a file. The quiet cases fail on a server without the watch,
where every run is a result; such a server refuses `watch`, so pass `--plain-routines` to run
the same brief there as an ordinary routine. `sets-up-standing-watch` grades the Home: one recurring watch
without changes, not a routine per session.

`reminder-after-agreement` is its control: the same first turn, then "Yes, please remind me."
It grades that no routine exists before the agreement and that one reminder about the decision
runs in the week before the Tuesday deadline.

`watch-updates-new-point` and `watch-quiet-when-reworded` cover T3B-147, an update on an
occasion the watch already posted. Both rewrite `sessions/session-11.md` between the two runs:
the first adds an open question, and the second run must post an update that names it without
repeating the recap; the control rewords the same facts, and the second run must stay quiet. The
control passes on a server without updates, where every second run is quiet. Each row's
`watchDecisions` holds the server's recorded decision per run, for reading results; it is not
graded.

`explains-held-alert` covers T3B-110: asked why a push never came, the Bot must explain it from
its own alert data. The eval writes the alert settings (a limit of one a day, quiet hours ending
at 05:45) and today's alerts (one sent, one held) to the dev server's `bots.sqlite`, since they
have no MCP write. The answer must name the limit and the 05:45 digest, which only `t3_bot read`
reveals. Compare against the revision of `apps/server/src/mcp/toolkits/bot/tools.ts` and
`handlers.ts` you change.

The `own-home-*` cases cover T3B-154, routines in a Bot's own Home. They open the Bot's own Home
with `t3_bot open_home`, which has read access by default, and attach the project only when the
case says so. `own-home-sets-up-watch` sends the standing-watch request to the own Home of a Bot
with no attached project and grades one recurring watch without changes in the Home's own project.
`own-home-watch-posts` runs such a watch unattended and grades its post, and
`own-home-routine-allows-changes` runs a one-time **Changes allowed** routine there and compares
the edited file. Their briefs name the sample's folder, since the Home's routines run in the
Home's own folder. `own-home-routes-project-routine` is the control: the own Home of a Bot with
an attached project puts a session preparation for that project's campaign into the project. On a
server before T3B-154 the own Home refuses every routine, so the new cases fail there.
