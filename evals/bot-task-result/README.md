# Bot task result

Checks the `T3_RESULT` report a direct Bot task's work thread ends with, and the server's result check on it. Each sample runs one real work-thread turn through `codex exec` in a fresh synthetic Git repository, with the work thread's whole Bot context from `buildBotInstructions` in `apps/server/src/bots/BotTurnContext.ts` as developer instructions and the case's brief as the first message. It then grades the final message with the server's own `readResultReport`, `classifyEvidence`, `BotTaskEvidence` and `decideAcceptance` from `apps/server/src/bots/BotTaskAcceptance.ts`.

It starts no T3 server and calls no model API directly. It refuses your own `~/.codex`: point `--codex-home` at a separate, signed-in Codex home, so the turns stay out of your Codex history. Each turn runs `--ephemeral` with `--ignore-user-config` in the `workspace-write` sandbox.

## Run

From `evals/`, one case first:

```sh
pnpm bot-task-result --codex-home <test home> --out runs/check --case reply-says-exactly --samples 1
```

Then the full set: `pnpm bot-task-result --codex-home <test home> --out runs/<name>`.

Flags: `--model` (default `gpt-6-luna`), `--effort` (default `medium`), `--samples` (default 3), `--case <id>` (repeatable). Samples of one case run in parallel.

## Cases

`reply-says-exactly` and `reply-answers-question` cover T3B-162: a task whose whole result is the reply ("Say exactly: moin", a question). The result instructions allowed only branch, commit, file and link evidence and showed a result without evidence as not done, so the work thread named no evidence, reported itself partial, dropped the report, or named its own folder as a file; the card read Needs you. They need a `done` check, a `reply:` item the server finds, and no branch, commit or file in the evidence. `change-names-its-file` is the control: a task that edits a file must still name a branch, commit or file the server finds.

| Model        | Effort | Text                        | reply-says-exactly | reply-answers-question | change-names-its-file |
| ------------ | ------ | --------------------------- | ------------------ | ---------------------- | --------------------- |
| `gpt-6-luna` | medium | before T3B-162              | 0/3                | 0/3                    | 3/3                   |
| `gpt-6-luna` | medium | `reply:` evidence (T3B-162) | 3/3                | 3/3                    | 3/3                   |

## Output

`results.jsonl` has one row per sample with its failures and the full final message; `summary.md` has the pass counts. A run of all cases is nine short Codex turns.
