---
name: sync-upstream
description: Sync the fork branch t3bot onto upstream pingdotgg/t3code main by folding, rebasing, checking and replacing t3bot. Use when asked to sync, update or rebase t3bot onto upstream.
---

# Sync t3bot with upstream

`t3bot` is upstream `main` plus ten area chunks (`1/10` to `10/10`) and one
F3 Code branding commit. Work that lands on top is folded back into them at
every sync: into the branding commit when its subject contains `F3 Code`, into
the chunks otherwise. `scripts/sync.py` runs the fixed steps. You are needed
only for conflicts and failing checks.

## Run order

Work in the fixed sync worktree, never in the main checkout. Every sync reuses
it, so `vp i` only refreshes `node_modules` instead of installing from scratch:

```sh
git worktree add --detach ../t3code-worktrees/sync origin/t3bot   # first sync only
cd ../t3code-worktrees/sync
python3 "$(git rev-parse --path-format=absolute --git-common-dir)/sync-upstream/sync.py" status
git checkout --detach origin/t3bot
python3 .agents/skills/sync-upstream/scripts/sync.py start
```

If `status` shows `pushed: False`, the last sync stopped before its push and
its work is still in this worktree. Do not check out over it: finish it, or ask
the user before starting a new one.

`start` copies the script to the git common dir. The rebase swaps the
worktree's own copy, so run every later step through that copy:

```sh
S="$(git rev-parse --path-format=absolute --git-common-dir)/sync-upstream/sync.py"
python3 "$S" continue   # after resolving and staging a conflict
python3 "$S" check      # fast gate: test titles, typecheck, tests at the conflicts
python3 "$S" verify     # broad run, once per commit
python3 "$S" push       # backup tag, then replaces t3bot
python3 "$S" status     # recorded state, baseline failures and timings
```

`start` and `continue` exit 3 when the rebase stops on conflicts. Resolve,
`git add`, run `continue`, and repeat until the rebase finishes. `start
--onto <sha>` syncs onto an upstream commit other than `upstream/main`.
`start --from-head` folds this worktree's HEAD, `origin/t3bot` plus local
commits on top, instead of `origin/t3bot`. `push` still leases against
`origin/t3bot`, and the backup tag points there.

`check` takes 1 to 10 minutes, `verify` 10 to 20. Run both in the background
with a limit of at least 60 minutes: a killed run records nothing and starts
over.

If git dies in the middle of a pick, for example on a stale lock, the stop
names the pick. Resolve and stage, `git commit -C <pick>`, then `continue`.

## Resolving conflicts

- Fork behavior wins on overlaps. Keep what the fork does and build it on
  upstream's new code; do not drop upstream changes the fork does not contradict.
- rerere replays earlier resolutions without staging them; the conflict list
  marks those files. Before staging one, read what upstream changed in it this
  time (`git diff <base> <target> -- <file>`, both shas from `status`) and make
  sure the reused resolution still fits.
- Translation catalogs merge per key on their own. A conflict left in one means
  both sides changed the same key: keep the fork's translation.
- Measured values such as `apps/server/src/provider/agentContextBudget.json`
  have no right side to keep: add upstream's change in the value to the fork's
  value. `check` runs the test that measures it.
- When upstream moved or restructured the block the fork edited, rebuild from
  upstream's side: `git checkout --ours <file>` (during a rebase, "ours" is
  upstream), re-apply the fork's hunks from `git diff <base> <old> -- <file>`,
  then compare the fork's `+`/`-` lines before and after ignoring indentation.
  If the block moved to another file, re-apply its hunks there. That file has no
  conflict markers, so account for every fork hunk by hand.
- A resolution that needs behavior neither side has (a new guard, a disabled
  action, a changed order) is a product decision. Stop and ask the user.
- Fixes after the rebase are normal commits on top. The next sync folds them.

## Checks and failures

`check` is the fast gate. It runs the test title check, `vp i`,
`vp run i18n:check`, the typecheck of every package the fork changes (and their
dependents), and the tests beside the files that had a conflict or changed
after the rebase, matched by name without case. It records the commit it
passed on.

`verify` is the broad run and needs a `check` pass on the same commit. It first
runs upstream's added or changed test files that `check:changed` does not
select (a new upstream test can fail on fork code nowhere near a conflict),
then `vp run check:changed <target>`. A fork regression in the first part skips
the second. It runs once per commit and records the commit it passed on. `push` accepts only that exact commit, so any commit after `verify`
(a fix, a rebase) needs `check` and `verify` again.

### Baseline failures and fork regressions

When a test fails in `check` or `verify`, the script runs the failed test files
again on the sync target, pure upstream, in the baseline worktree
(`<sync worktree>-baseline`, created on first use and kept for its
`node_modules`), once per file and sync. A test that fails there too is a
**baseline failure**: upstream's own, listed separately, and it does not block.
A test that passes there, or that upstream does not have, is a **fork
regression** and blocks. Any other failed step (lint, typecheck, knip, a
timeout, errors outside a test) blocks too.

- Never edit, skip or delete a test to get past a baseline failure. Name every
  baseline failure in the report; `status` lists them and `push` records them in
  `history.jsonl`.
- A flaky test that failed here once also counts as a fork regression. If the
  failure does not look related to the sync, run `verify` again on the same
  commit; if it passes, name the flake in the report.
- A new upstream test can mock only what upstream reads, so fork code fails on a
  missing service or field, such as `environment.capabilities` in a
  `useServerConfigs` mock. Add it to the mock; never loosen the fork code.
- A busy machine turns browser tests into failures and `check:changed` steps
  into its 900 s timeout. When many unrelated tests fail or a step times out,
  check the load (`uptime`) before reading the failures as regressions.

### Test titles

The title check compares every changed test file at base, target, old fork and
HEAD. A conflict resolution drops or keeps whole tests silently, and typecheck
and `check:changed` cannot see that. It reports:

- `lost`: a test both sides kept, or one side added, is gone. Restore it.
- `kept, deleted by ...`: a test one side deleted and the fork never changed is
  still there. Drop it with the imports and helpers only it used.
- `decide`: upstream deleted a test after the fork changed it. Read the fork's
  change (`git diff <base> <old> -- <file>`). If it only adapted wiring
  (layers, stubs, arguments), the test goes with upstream's deletion. If it
  tests fork behavior, keep it and make it pass. The check names which way the
  rebase went.

Record each decision, and any deliberate exception, with
`check --accept "<path>::<title>"` (repeatable). Name every accepted title in
the report.

If `i18n:check` fails because upstream deleted a key the fork still uses, run
`vp run i18n:generate` in the app and copy the lost translations back from the
backup tag (`git show <tag>:<catalog>`).

Builds are not part of the sync. Build only when an install is wanted.

## After the push

- Main checkout on `t3bot`: `git fetch origin && git reset --keep origin/t3bot`.
- Open feature branches: `push` prints the `git rebase --onto` command for
  every local branch with own commits on an old `t3bot`, with the backup tag it
  builds on.
- `push` appends the sync's conflicted files to `sync-upstream/history.jsonl`
  in the git common dir. It shows which upstream files keep conflicting and is
  the measure for moving fork code out of them.
- Keep the sync worktree and its baseline worktree for the next sync.

## When the script refuses

It names the reason. Fix that and run the step again; never work around it.

- Main checkout, `t3bot` checked out, dirty tree, or a rebase in progress:
  use the clean sync worktree, or finish with `continue` or
  `git rebase --abort` first. A new `start` replaces the old sync state.
- `t3bot` does not have the chunk and branding layout: the fork's shape needs
  a decision. Stop and ask the user.
- The baseline worktree `<sync worktree>-baseline` has changes, or that path is
  not a worktree of this repository: the script only checks it out and runs
  tests there, so something else wrote to it. Stop and ask the user; do not
  clean or move it yourself.
- Reverting the branding commit for the fold conflicts: a later commit
  without `F3 Code` in its subject changed lines the branding commit wrote.
  Read that commit's change to the named files (`git log -p <branding>.. --
  <file>`). If it only edits branding lines (format, wording, a value), it
  belongs to the branding commit. Move it with two commits on top of
  `origin/t3bot` in the sync worktree (`git checkout --detach origin/t3bot`):
  `chore(fork): take <change> out of the chunks` restores the branding
  commit's version of those lines, then `chore(fork): F3 Code <change>`
  applies it again. Run `start --from-head`; the fold puts the pair where it
  belongs and leaves the tree unchanged. Ask the user only if the change mixes
  branding with fork behavior in the same lines.
- `push` refuses without a `verify` pass on HEAD. A rejected lease means
  `t3bot` moved since `start`: run `start` again, which folds the new commits.
