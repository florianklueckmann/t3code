# Bots

A Bot is a named agent with its own instructions and model. Attach it to a
project, and it keeps one conversation there that you come back to, instead of
starting a new thread each time. One Bot can serve several projects, each with
its own conversation, guidance and preferred sources.

## Set up a Bot

Open **Settings → Bots** and choose **New Bot**. Give it a name, instructions
for how it should work and answer, a Codex, Claude or Pi model (see
[Codex, Claude or Pi](#codex-claude-or-pi)), and a **Learning** option (see
[Learning](#learning)). Then attach it to a project
under **Projects**. T3 Code starts the Bot's conversation in that project,
titled with the Bot's name and using the project's default permission mode.

The conversation title then works like any other thread's: your first message
gives it a generated title, and you can rename it. Renaming the Bot does not
change the title. The conversation header always shows the Bot's current name.

Your Bots sit in a column left of the thread list, on mobile in a row above
it. Click a Bot to open its [own Home](#the-bots-own-home) once you opened one;
otherwise the click opens the project conversation that needs you, or else the
one you used last. Right-click it (on mobile, long-press) to pick another
conversation or open its settings. A dot shows the most urgent state across its
conversations: one needs you, is done, failed or is working. A Bot's Homes
live only there, not in the thread list; threads a Bot works on for a task show
its figure in the list. A Bot without a project or own Home opens its settings.
You can also choose **Open conversation** in **Settings → Bots**, or search the
command palette for the Bot or project name and pick **Open \<Bot\> in
\<project\>**, or **Open \<Bot\>** for its own Home.

Changes to a Bot's instructions, guidance or sources apply from its next turn,
including in conversations that are already running. Changing its model
switches all of its attached conversations to that model.

### More conversations with a Bot

When a topic would fill a Home, start another conversation with the Bot: choose
**New conversation** from the Bot's menu in the Bot column (on mobile, long-press
the Bot), from the button next to the Bot in a Home's header, or **New thread
with \<Bot\>** in the command palette. Pick one of the Bot's projects, or **No
project** to talk with the Bot across its projects as in its own Home. The Bot
can also start one when you ask it to.

A new conversation knows what the Home knows: the same instructions, guidance,
sources, learning, MCP connections and working notes, and a standing instruction
you give in one applies in all of them. It does not see the Home's messages.
Tasks it starts report back in it with their card. It works in the project
folder like the Home and keeps the model you picked when you started it.

These conversations show in the thread list with the Bot's figure. Where the
list groups or filters by project, a **No project** conversation sits under the
Bot's name. Archive or delete them like any thread. When you detach the project or archive the Bot, they stop taking new
turns together with the Home.

### Codex, Claude or Pi

A Bot runs on a Codex, Claude or Pi model. Its conversations, tasks and
routines, and the threads it starts, stay on those providers: a Bot conversation
or task thread you switch to another provider refuses new messages until you
switch it back.

A Bot on Claude works with the same instructions, guidance, sources, learning,
working notes, tasks and routines. Its threads load T3 Code's own tools and the
[MCP connections](#mcp-connections) you grant it, and no other MCP server: your
Claude MCP servers, claude.ai connectors and plugins stay out. Hooks, skills, permission rules and `CLAUDE.md` files still apply, as they
do on Codex, and so do plugins and hooks your organization manages for Claude.
Even with a separate Claude config directory, Claude Code still loads
`CLAUDE.md` and `.claude/rules/` files from folders above the project.

One feature needs a Codex model: **Use my own Codex MCP servers**. On a Claude
Bot, **Settings → Bots** shows it as unavailable and says why.

A Bot on Pi works with the same instructions, guidance, sources, learning,
working notes, tasks and routines. Its threads load T3 Code's own tools and the
MCP connections you grant it, and nothing else: Pi's own MCP servers from
`mcp.json` and every Pi extension and package stay off, including Pi's built-in
codemode and tool search, so its tools are declared to the model directly.
Skills, prompt templates and `AGENTS.md` files still apply. On a Pi Bot, **Use
my own Codex MCP servers**, Maintenance, No changes routines, the Daily Home
check and Diagnose failed routines show as unavailable.

To switch a Bot to Claude or Pi, first turn off what that provider can't do
yet. Otherwise the switch is refused, the message lists what to change, and the
Bot keeps its model.

Each Bot gets its own little figure. To change its color, face or topper, open
the Bot and select the figure next to its name (on mobile, **Change look**).
The look is shared by all of the Bot's projects and only changes how it
appears, never how it works. **Reset** returns it to its default.

## The Bot's own Home

A Bot can have one Home above its projects, for work where you don't want to
choose a project first, such as "update the changelog format in both repos". It
distributes the work and does not do it itself: when a request is unclear it
asks you first, then starts one task in each attached project the work belongs
to, each with a brief that says when it counts as done, and tells you what it
started. It starts tasks only in the Bot's attached projects.

To start, edit the Bot in **Settings → Bots** and choose **Open Home** under
**Own Home**. From then on a click on the Bot opens it, and the project
conversations stay in the Bot's menu.

Results come back one by one: each task that finishes, fails or asks a question
starts its own **Task update** turn in this Home, and its card there names the
task's project. You answer a task's question in that task's work thread, which
**Open thread** on its card opens. The phone alert comes from the task, under
the rules in [Tasks and routines](#tasks-and-routines); the Home's follow-up does
not alert again. After a compaction or a fresh start, the Home still knows its
unfinished tasks, tasks it started that ended in the past day, and results from the last week that wait for you. It sees up to 30 tasks, with unfinished work and results waiting for you first, followed by the most recent ended tasks.

**Access** decides what the Home itself may do:

- **Read**, the default, lets it read the attached projects and its tasks’ work threads, and change things
  only by starting or cancelling tasks, managing its routines, saving its working
  notes and recording what it learned. This is enforced like [No changes](#tasks-and-routines), so it
  works only with a Codex or Claude model on a macOS server. On Codex it can read
  the whole disk, not only the attached projects. Elsewhere, and on Pi, its
  turns are refused until you switch it to Full; settings say why.
- **Full** runs it like a project Home.

As with a project Home, a Home whose conversation runs in a supervised
permission mode cannot start tasks; switch the conversation to Full access.

Routines that belong to the Bot rather than to a project, such as a morning
briefing or a watch for new ideas, can run in the own Home, even when the Bot has
no attached project. Ask the Bot in its own Home, or choose **Add routine** under
**Own Home** in settings. Each run uses the Bot's instructions, works in the
Home's own folder and reports in the Home; **No changes** and
**Changes allowed** work as for any routine, and a Home with **Read** access can
still set up routines. A routine about one project's files belongs to that
project instead.

Its routines, recent runs, working notes and learning sit under **Own Home** in
settings. Maintenance, the Daily Home check, guidance and preferred sources are
not available for it. **Remove Home** archives its conversation, cancels the
tasks it started and pauses its routines; **Reopen Home** brings back the
conversation with its history, and you resume the routines yourself.

## Project guidance and preferred sources

Each attached project has its own **Guidance** and **Preferred sources**. Guidance
is what the Bot should know about this project. Preferred sources are where it
should look first, such as a folder, a URL or a tool. Both apply only to that
project's conversation.

Preferred sources are a preference, not a limit. The Bot starts with relevant
saved sources and looks further when they are not enough. Its answers identify
their sources and, when relevant, the edition. They distinguish source facts,
decisions already made in the project, and suggestions. When a source is missing
or unreadable, or sources disagree, the Bot explains the gap and what could fill
it.

"Look in X" applies to the current task and its follow-ups. A later, unrelated
question goes back to the saved sources, though earlier lookups stay in the
conversation history. "Use X from now on" adds X to this project's sources and
keeps the others; the Bot removes or replaces a source only when you ask. The
change applies from the next turn. You can also edit sources in
**Settings → Bots**. Recording a source from the conversation needs the access
described in [Agents and Bots](#agents-and-bots).

## Tasks and routines

A Bot can work on something in its own **work thread** instead of in its
conversation. Ask the Bot to do it as a separate task, or start a routine. The
work thread runs in the Bot's project with its instructions, guidance and
sources. When it finishes, its card in the Bot's conversation shows the
run status and the conversation is marked unread. **View result** reads the saved
final response without opening the conversation; **Open thread** opens the work
thread for context or follow-up. The saved result stays tied to the task's run,
even after a follow-up in that thread. For a routine, Completed means the run
ended, not that its answer proves the goal was achieved; a direct task's result
is checked, see [Results that wait for you](#results-that-wait-for-you). Older
tasks may have no saved result.
Cards also show tasks that are still working, waiting for your answer, failed,
were interrupted or cancelled, or were skipped. **Cancel** stops the task's work, including
background work its run left running; a result that finished before the stop arrived stays
completed. If the agent does not respond to the stop, the card says so, and pressing **Cancel**
again force stops it. **Hide** removes a finished card
from the conversation on this device only, and **Show hidden** brings it back;
the task and its result stay in **Settings → Bots**.

On iOS and Android, completed direct tasks and routines use the same notifications
as agent work. Notifications require [T3 Connect](mobile-notifications.md). Enable them
for the environment in **Settings → Notifications** and allow them in the phone's
settings. Tapping a result notification opens its saved result in the task's work
thread. Result alerts use a generic title and do not include the prompt or answer text.
If the Bot continues in its conversation after a result, that follow-up may notify separately.

Results of work you didn't start yourself, such as scheduled routines and diagnoses, count against
the Bot's alert budget (see [Alerts and remit](#alerts-and-remit)); results of tasks you asked for
and routines you ran with **Run now** alert at once, except results that
[wait for you](#results-that-wait-for-you). Cancelled and skipped tasks do not alert. Work-thread failures follow the existing failure
notification preference. If delivery is unavailable, the result card and unread
conversation remain; reconnecting can deliver a recent result, but results older
than two minutes do not trigger a delayed alert. Each registered device follows
its own notification settings. A missing saved result shows an unavailable notice
when opened; follow-up answers do not replace the saved task result.

For a direct task, you can ask the Bot to return its result here automatically
and continue the work you already authorized. This is off by default and allows
one pending return per conversation input turn. It waits for active work and
children to finish; newer direct input cancels the pending return. Failed or
cancelled tasks, and results that wait for you, keep their status on the card
without starting a result turn.
Detach, archive, and cancelling the task revoke a pending return. Routines and
older tasks do not gain automatic returns. Tasks from the
[Bot's own Home](#the-bots-own-home) always report back there, one by one, so
they don't use this return.

A direct task starts with the Bot's model by default. The Bot can choose a
different Codex, Claude or Pi model for a task or subagent and can use a specific
model or reasoning level you request. It might use Luna or Haiku to pull facts
from many threads, or Sol or Opus to design and test a complex script. The choice
applies only to that work. If a requested model or option is unavailable, or the
provider can't run the task with your Bot's settings, the Bot tells you why.
Routine runs use the Bot's current model.

### Tasks at once

A Bot runs at most a set number of tasks at the same time, across all its
projects: 5 by default. Change it under **Tasks at once** when you edit the Bot in
**Settings → Bots**. It counts tasks you or the Bot start, including ones waiting
for your answer. Routines and watches do not count and run on time.

A task over the limit is saved and waits; its card shows it as Queued and says
it waits for a free slot. When a running task ends, the oldest waiting task
starts. You can cancel a waiting task, and it then never starts. Waiting tasks
keep their place when the server restarts. A task can also wait for a free
worktree in its project, see below.

### Results that wait for you

A direct task's brief says what counts as done. Its work thread ends its answer
with a short report: the result, its status (done, partial or blocked), the
evidence for it, and any open questions. T3 Code checks only that the report
names evidence and that each branch, commit and file it names exists. A link is
accepted as given and never opened. Other evidence counts but is not checked,
and the card says so. The content of the answer is not judged.

When the report is missing, names no evidence, names a branch, commit or file
that does not exist, has a status other than done, or asks you something, the
task is not shown as done. Its card says **Needs you** with what is missing, and
the task goes under **Waiting on you** in the Bot's working notes, when they have
room for one more item. Questions
from several tasks reach your phone together, as one alert under the Bot's
[alert budget](#alerts-and-remit), a few minutes after the first. Such a result
does not return to the conversation automatically. Routines, watches and
diagnoses keep their own result format and are not checked.

The report works the same with Codex, Claude and Pi, since it is part of the
task's final answer.

### Where a task works

A direct task and a **Changes allowed** routine work in a Git worktree of their
own, on their own branch, so two tasks never edit the same files and neither
touches your project checkout. The branch starts from the default branch on the
remote (`origin`), or from the local default branch when there is no remote. Ask
the Bot to start from another branch and it names that base for the task. The
task's card shows its branch. **No changes** routines, watches, the Daily Home
check, maintenance and diagnoses only read, so they stay in the project folder.

Finished worktrees are reused rather than deleted. When a task ends, its
worktree is reset: tracked files go back to the last commit, untracked files are
removed, and ignored files such as installed dependencies and build caches stay
for the next task, which switches the worktree to its own branch. The project's
setup script runs again only when a lockfile changed. Each project keeps at most
five Bot worktrees, in use and free; a sixth task waits until one is free. A free
worktree unused for 7 days is removed. **Settings → Bots** shows each project's
task worktrees and their disk use; **Clear free worktrees** removes the free ones
now, for example when a stale build cache causes trouble.

Changes a task leaves uncommitted, also when it fails or is cancelled, are kept as
a WIP commit on its branch, and its card says so. Nothing is pushed. A message in a finished task's thread takes a worktree again, on the
task's branch, and gives it back when that turn ends. Its setup script does not
run again for the follow-up. A worktree goes back only once the task's thread, any
side chat working in it and its setup script have all finished.

Some work cannot go into a commit, such as edits or unpushed commits inside a
submodule. A worktree holding such work is kept in the task's folder, out of the
pool, and **Settings → Bots** counts it as kept and says why. A worktree with a
terminal still open in it is kept the same way until you close that terminal, and
then goes back to the pool. A free worktree that changed after the pool took it
back is kept too and never handed to another task. A message in the task's thread
picks a kept worktree up again; **Clear free worktrees** removes a kept one once
nothing in it is unsaved anymore.

A project folder without Git, or a repository without a commit yet, has no
worktrees: its tasks run in the folder, one task that may change files at a
time, and the next one waits. A base branch that does not exist stops the task
before it starts and its card says why. So does a remote that cannot be reached
when the default branch was never fetched from it: the task does not guess a
local branch instead.

A **routine** runs a task on a schedule. In **Settings → Bots**, edit
the Bot and choose **Add routine** under the project, or under
[Own Home](#the-bots-own-home). Describe what the Bot should do,
then pick a timing:

- Choose **Once** to run the routine on a specific date and time in your local time zone.
- **Before an event**: give the event's date and time and how long before it
  to prepare. The routine runs once.
- **Recurring**: a time of day on chosen weekdays, in the environment's time
  zone, which the form shows.

Choose **No changes** to have the Bot report results and propose changes
without editing files or data or sending messages. Choose **Changes allowed**
to authorize the edits or messages requested in the brief. New routines, and
older routines saved without a choice, default to **No changes** until you
choose otherwise. The brief determines
the result's content and format.

**Changes allowed** runs in **Full access** without approval prompts. **No changes**
is enforced, not only requested, and runs without approval prompts. It can read
files and search the web, but it cannot write files, reach other machines from a
shell, run subagents, use your MCP servers, apps, plugins or hooks, or use T3
Code actions that change something, such as sending to threads, scheduling,
delegating or saving what the Bot learned. On Codex the task keeps a shell for
reading, in a read-only sandbox without network. On Claude it has no shell at
all, and your permission rules, skills and launch arguments can't give it more
tools. It uses the provider account you selected for the Bot, including a
ChatGPT sign-in. The task's result is saved as usual.

On Claude, plugins and hooks your organization manages for Claude Code still
run in No changes tasks and Home checks, because Claude has no switch to turn
them off. The Bot can't add or change them. No changes limits what the Bot can
do, not what your organization set up on that computer. If no organization
manages your Claude Code, nothing extra runs.

No changes currently works only on macOS, with Codex 0.166.0 or Claude Code
2.1.326 or later. Anywhere else the routine's task fails with the
reason instead of running with more access. Follow-up messages in a routine's task stay No changes, and its
work thread shows No changes as its fixed permission; to have the
Bot make the changes it proposed, ask it directly. Tasks you ask for directly
run in the conversation's mode.

If the environment was off when a routine was due, it runs the latest missed
run once when it is back, unless the event has already started; then
the card shows it as skipped. A routine also skips a run while its previous one
is still working. You can pause, resume, run, edit or delete a routine in
**Settings → Bots**, and cancel a running task from its card.

### Standing assignments

Ask a Bot once to keep an eye on something that recurs, for example "watch for
upcoming sessions and tell me what preparation is still missing". The Bot sets
up one recurring **No changes** routine as a **watch**, instead of one routine
per occasion. Each run checks the sources its brief names.

- When an occasion needs you, the run's result appears as a card in the
  conversation, which turns unread, with one alert under the Bot's
  [alert budget](#alerts-and-remit).
- When nothing is new, you notice nothing: no card, no unread conversation, no
  alert. The run's thread is archived, and [maintenance](#learning) does not
  learn from it. A scheduled run skipped because the previous one was still
  working shows no card, unread mark or alert either.

T3 Code records what a watch posted for each occasion. A later run on the same
occasion stays quiet unless it finds a point the earlier posts did not name,
such as a new open question. Then it posts an update with only the new points,
marked as an update to the earlier post. An occasion gets at most one update a
day and three in all. To hear more about it, ask the Bot. **Run now** always
shows its result, also when nothing is new.

A watch only reads. It is a No changes routine with the limits above: the
project's files, web search, and the read-only tools of the MCP connections you
granted the Bot. It works where No changes routines do, so not on a Pi Bot.

You can also set one up yourself: in the routine form in **Settings → Bots**,
turn on **Watch** for a recurring No changes routine. The routine list marks it
as a watch. To end a watch, turn **Watch** off, pause or delete the routine, or
ask the Bot. Switching the routine to **Changes allowed** or to a single run
before an event turns it into an ordinary routine that reports every run.

### Diagnose failed routines

**Diagnose failed routines**, next to the Home check in **Settings → Bots**, has
the Bot look into a routine run that failed. Turn it on per project and write a
**Diagnostic brief**: what to look into and how to report it. When a routine run
fails, the Bot starts one diagnostic task with that brief. Its card in the
conversation says which routine run failed, and **Open failed run** opens that
run's work thread.

A diagnostic task always runs as **No changes**, in the failed routine's
project, on the Bot's model, whatever the routine itself was allowed to do, and
without the Bot's MCP connections. Like No changes, it needs a Mac server. Each
failed run gets at most one diagnosis, and a diagnosis that fails is not
diagnosed again. Only routine runs that fail count: cancelled, interrupted or
rolled-back runs, routines that could not start, and tasks you asked for
directly are not diagnosed, and neither are runs that failed before you turned
the setting on. Turning it off, detaching or archiving starts no new diagnoses;
cancel a running one from its card.

### Alerts and remit

**Alerts**, in a Bot's settings, limits how often its own work may notify your
phone. It counts results of work you didn't start yourself: scheduled routines,
diagnoses, and tasks or routine runs the Bot started without a message from you.
A task you asked for in the conversation and a routine you ran with **Run now**
always alert at once and never count, unless the result
[waits for you](#results-that-wait-for-you).

- **Alerts per day** (3 by default) counts per day in the server's time zone.
  Type any whole number. With 0, every counted alert is held.
- **Quiet hours** (22:00 to 07:00 server time by default) hold every counted
  alert. You can change the times or turn them off.

Held alerts are not dropped. They arrive as one alert for the Bot when quiet
hours end, or at the start of the next day when quiet hours are off. That alert
does not count against the next day's limit, and tapping it opens the Bot's
conversation. Results that wait for you are gathered for five minutes and then
arrive as one alert, which counts once against the day's limit. The settings show how many alerts went out today and how many
are held.

**Remit** is up to 500 characters, in your words, on what deserves a Waiting
item and what doesn't, for example "Only school deadlines and bills need me".
The Daily Home check and early checks follow it when they choose what to add
to Waiting. It gives the Bot no other permissions.

## Working notes

Each Bot keeps short working notes per project, and for its own Home, so it can
pick up unfinished business after a restart or a compacted conversation. They
sit under the project in **Settings → Bots** in four parts: **Open requests**, **Waiting on
you** (its questions and proposals), **Decided** and **Context**. A proposal
stays a proposal until you decide; only **Decided** records your choices.
Running tasks show under **Active work** from their live status, not from the
notes.

The Bot updates the notes when unfinished business changes, not after every
message. "3 messages since these notes were saved" tells you how much newer
conversation the notes don't cover yet. Each item shows where it came from;
a source that is gone or changed is marked unverified rather than dropped.

**Edit** the notes one item per line. If the Bot saved in the meantime, your
draft stays and you choose **Save mine** or **Discard mine**. **History** keeps
recent versions, and **Restore** saves an earlier one as the newest version, so
a restore can be undone too. Notes stay readable for archived Bots and detached
projects, but can't be edited or restored until they are active again.

## Earlier conversation

After a compaction or a fresh start, older messages are no longer in the Bot's
context, but they are still in its conversation. When you ask about something
discussed earlier, the Bot searches its own conversation for that project, from
the conversation itself or from one of its task threads, and links the message
it answers from. The search never reaches other Bots, other projects or your
other threads, and messages another agent sent into the conversation are not
searched. On web and desktop the link opens the conversation at that message;
on mobile it opens the conversation.

## Learning

A Bot keeps what it learns per project by default, so a lesson from one campaign or
codebase does not leak into another. You see it under each project in
**Settings → Bots**, with where it came from and its earlier versions.

- **Your standing instructions** ("from now on…", "always…", "never…") apply
  from the Bot's next turn under either Learning option. The Bot records them
  when you say them, and you can also add them in settings.
- **Lessons from your corrections** follow the Bot's **Learning** option. With
  **Learn automatically** they apply from the next turn. With **Only after I
  adopt it** they wait under the project until you choose **Adopt** or
  **Reject**.
  A Bot cannot adopt its own lessons.
- A task's work thread can propose one lesson. It counts only once the task has
  completed, then follows the **Learning** option like any other lesson. If the
  task fails or is interrupted or cancelled, the proposal stays visible as
  **Task didn't finish** and is never applied.
- A lesson never overrides one of your standing instructions on its own. If it
  would, it waits for you even when the Bot learns automatically.
- Learning applies to the project it came from. It applies to all of the Bot's
  projects only when you say so, or when you adopt a lesson the Bot proposed
  for all projects. You can explicitly ask the Bot to remember a fact across
  all its projects too. The Bot tells you where the learning applies; shared
  entries appear under **Learning for all projects** in settings. **Apply to
  all projects** moves a project's entry there; restore its earlier version to
  move it back. If all projects already have the same entry, that one stays
  and the project's copy is retired. A proposal that would move an entry says
  so, and the entry stays in its project until you adopt it.
- When a second project learns a lesson another project already has, the Bot
  marks the newer one **Suggested for all projects**, in settings and in that
  conversation's memory notices. Nothing moves until you choose **Apply to all
  projects**, which also retires the other project's copy. **Dismiss** keeps
  the lesson where it is and the suggestion does not come back for it; **Show
  again** undoes that. The Bot finds lessons with the same wording on its own,
  and reworded ones during nightly maintenance.
- A lesson from a correction that has not changed or come up again in 60 days
  is marked **Suggested to retire**, at most three per project at a time.
  **Keep** counts it as confirmed today, so it is not suggested again for
  another 60 days; **Retire** stops it. Nothing is retired on its own, and
  your standing instructions are never suggested.
- **Edit** rewords an entry as a new version, so its earlier wording stays in
  its history.
- **Retire** stops an entry, and **Restore** brings back an earlier version.
  A proposal made against a version that has since changed is marked outdated
  instead of being applied. The same lesson is not recorded twice.

**Maintenance**, under each project in **Settings → Bots**, reviews that
project's new messages and newly finished tasks once a night at 03:00 server
time and records lessons by the same **Learning** option. What a finished task
found, including the diagnosis of a failed routine, can add or correct a fact
or a procedure the Bot inferred. On its own it never changes one of your
standing instructions or a preference; that takes something you wrote to the
Bot. It needs the Bot on a
signed-in Codex or Claude model, and starts with what comes after you turn it
on. It always uses the Bot's own provider and model, never another one. A night
is skipped while the Bot's conversation or its tasks are still busy, while the
conversation is snoozed or archived, while maintenance is paused, or
while its model can't run.

**Run now**, under the Maintenance switch, runs the same pass right away, for
example after you corrected the Bot. Each step holds back for the same reasons
a night is skipped, and when the pass ends it shows what it learned, whether the
working notes were refreshed and whether the conversation was compacted. It does
not start while a pass is already running for that project.

Once the lessons and the Bot's working notes are saved, maintenance compacts a
long Bot conversation's context, so the next day starts small. The conversation
and its history stay as they were. A message you send before compaction starts
skips it for that night. Your Codex or Claude hooks run on the Bot's
conversation turns, including this compaction, and not on No changes routines,
the working notes refresh, the Daily Home check or the learning step.

The learning step is one model call without tools. When Claude's answer does not
fit the expected format, Claude Code asks it again, up to three answers in all;
more than that and the step fails for the night. On Claude it needs a Mac
server and Claude Code 2.1.331 or later, and it loads none of your Claude
settings: no hooks, plugins, skills, MCP servers, permission rules or
`CLAUDE.md` files, and it leaves no Claude session behind. Three things are
outside that seal:

- Settings your organization manages for Claude Code still apply, including its
  hooks and instructions, because Claude has no switch to turn them off.
- Claude Code adds its own context to every call, such as your account's email
  address and the empty temporary folder the call runs in.
- Claude Code's own background requests, for example its usage check, run as in
  every Claude process.

Because your Claude settings stay out, maintenance is unavailable on a Claude
Bot whose `settings.json` or `--settings` launch argument chooses its own API
backend, model mapping or key helper, where those settings can't be read, where
that argument or `CLAUDE_CONFIG_DIR` is a relative path, or where your
organization manages Claude's MCP servers. Otherwise the call could reach a
different service than the Bot's own turns. Set the backend in the provider's
environment in **Settings → Providers** instead, and give settings files and the
Claude config directory as absolute paths. A project's own Claude settings are not read
for this call, so a backend set only there applies to the Bot's turns in that
project and not to the learning step.

**Daily Home check**, next to Maintenance, has the Bot look over that
project's conversation once a day at the time you choose (08:00 server time by
default). It adds to **Waiting on you** what needs your decision or preparation
before the next check, each item quoting your message or naming its task, and
does nothing else: it starts no task and sends nothing. When it adds something,
the conversation turns unread; when there is nothing to add, you notice
nothing. A check waits until the conversation has been quiet for ten minutes,
skips while it is snoozed or archived, and runs only once after days the server
was off. It needs a Mac server, with Codex or with Claude Code 2.1.327 or later.
On Claude the check has no built-in tools at all, only T3 Code's tools for
reading the Home and adding to Waiting on you; your Claude MCP servers, plugins,
hooks, skills and permission rules can't give it more.

**Check early after finished work**, under the Daily Home check, runs the same
check soon after a routine, a diagnosis or a task you asked for finishes or
fails, so a decision it needs reaches Waiting on you the same day. Work that
finishes close together gets one check, once the conversation has been quiet
for ten minutes. A task that reports back to the conversation on its own, and
work that was cancelled, skipped or interrupted, do not count, and a failed
routine that **Diagnose failed routines** looks into waits for its diagnosis. A
Bot gets at most two early checks in any 24 hours across its projects, at least
an hour apart. What does not fit waits until an early check is allowed again or
the daily check runs, whichever comes first; a daily check covers everything
still waiting. An early check that fails still counts. It only works while the
Daily Home check is on and starts with work that finishes after you turn it on.

The Bot gets its current learning at the start of each turn, not its whole
history: at most 40 entries or 16,000 characters, your instructions first and
then the newest. A lesson you bring up again counts as new from that day, so
what you keep needing stays in context; Maintenance notices this in what you
wrote to the Bot. Each project's **Learning** section previews the next turn
there: how many entries are in context, how many characters they use, and
which entries are on demand, so the Bot reads them only when it looks them up.
Retire or merge entries to make room. Learning does
not add preferred sources, settle project decisions or
give the Bot more access. Research it did for one task stays in the
conversation but does not become a standing preference.

Bot conversations do not use Codex's own memories: nothing from them is added
to a Bot's turns, and Bot conversations are not used to build them. Your other
Codex threads keep your Codex memory settings.

## MCP connections

**Settings → MCP connections** stores an environment's MCP servers: one
connection per account, with its credentials as header or environment variable
values or secret-provider references. **Refresh** checks that those credentials
can be read; it does not start or contact the server. To change a connection's
URL or command, add a new connection.

In a Bot's settings, **MCP connections** lists them, and you choose which ones
this Bot may use. **Add connection** there adds a new one and gives it to this
Bot in one step. The Bot's conversations, tasks, routines, forks and subagents
load exactly those connections. So do threads the Bot starts with T3 Code's
tools, such as a new thread or a delegated task on this environment. Turn on
**Use my own Codex MCP servers** to load the MCP servers in your Codex config
as well; the switch lists them by name. A change applies from the Bot's next
turn. Connections work on Codex, Claude and Pi Bots; the switch needs a Codex
model, and a Claude or Pi Bot can only turn it off. A disabled connection stays granted but does not load until you enable it
again. A granted connection that can't start leaves its tools out, the turn runs
on, and the conversation says which connection it was. On Codex, T3 Code also
asks Codex which MCP servers the Bot's conversation loaded. If it loaded one the
Bot may not use, nothing runs and the conversation names that server.

On Pi, a changed connection or a renewed sign-in reconnects that connection at
the Bot's next turn, without restarting Pi. OAuth connections work on Pi:
T3 Code signs in and hands Pi the current token.

On Claude, a changed connection or a renewed sign-in restarts Claude at the
Bot's next turn. While the conversation still runs background agents or
commands, that turn is refused until they finish or you stop them. Removing a connection takes it away from every Bot that uses it; the
catalog shows which Bots those are and asks first.

These grants choose the connections loaded in the Bot's threads. They do not
limit which T3 Code features you can ask the Bot to use. Work a Bot delegates to
another environment runs with that environment's own setup, and a message the
Bot sends to one of your existing threads leaves that thread's setup unchanged.

A No changes routine uses only the tools a connection's server marks as
read-only. T3 Code cannot check that mark.

### Signing in with OAuth

For a service that signs you in with your account, such as a mail or calendar
server, choose **Add connection**, enter its URL, keep **Sign in with OAuth**
and choose **Connect**. Your browser opens the service's sign-in, and the
connection shows **Connected** once you finish. T3 Code keeps the tokens on the
environment and renews them on its own. For a second account of the same
service, add a second connection and sign in with the other account.

- **Use your own OAuth app** is for services that do not let T3 Code register
  itself. Enter the client ID and, if the app has one, its secret, and add the
  redirect URI shown there to the app in the service's developer settings.
- When the browser cannot reach the environment, for example a remote
  environment on plain http, the browser ends on a page that cannot load. Copy
  that page's address and paste it into the field T3 Code shows. The desktop
  app catches it for you.
- A **Signed out** connection, because you disconnected it or the service ended
  access, stays granted. Bots run without it until you choose **Reconnect**, in
  the catalog or in the Bot's settings.
- When you reconnect, sign in with the same account as before. T3 Code cannot
  tell which account you chose, and every Bot granted the connection gets the
  account you sign in with. If your browser is already signed in to another
  account of that service, switch accounts on the sign-in page.
- A sign-in that expires in the middle of a long turn fails that connection's
  later calls in that turn. The next turn renews it.

### Calendar (this Mac)

On a Mac with macOS 14 or later and the T3 Calendar Helper installed,
**Settings → MCP connections** lists **Calendar (this Mac)**. It reads the
calendars in Apple Calendar on that Mac, including Google and other accounts
synced into it. Elsewhere it explains why it is missing.

1. On the Mac itself, choose **Set up**, then **Check**. If access was never
   decided, choose **Connect Calendar** and allow Full Access for T3 Calendar
   Helper. From a phone or another computer, the dialog shows the state but
   setup has to happen on the Mac. A denied request is changed in System
   Settings > Privacy & Security > Calendars.
2. Select the calendars any Bot may read and choose **Save selection**. To make
   a selected calendar eligible for writing, check **Allow changes** beside
   that calendar.
3. Grant **Calendar (this Mac)** in a Bot's **MCP connections**. The Bot starts
   with **Read** access to every selected calendar. Uncheck calendars below the
   grant to limit this Bot to the rest, for example only your work calendar.
   **Use all selected calendars** undoes that. Turn on **Allow calendar
   changes** to grant **Read and write**.

A Bot that uses every selected calendar also gets calendars you select later. A
Bot limited to some calendars does not until you check them for it. A calendar
you remove from the selection is gone for every Bot, and selecting it again
does not give it back to Bots that were limited.

The Bot can then list events from its calendars, at most 92 days and
250 events per request: in its conversation, tasks, routines and No changes
routines, but not in the Daily Home check. It sees each event's title,
calendar, start, end and whether it lasts all day. When a question needs them,
it also reads the location, link, organizer, guests with their replies (the
first 50), notes (the first 2,000 characters) and reminders. Invitations and
notes often come from other people, and the Bot's model provider receives them
like anything else the Bot reads. Without calendars, or while disabled, the Bot
runs without it.

With **Read and write**, a Bot can create, rename, move in time, or delete
events in its calendars that allow changes, and set or clear their location,
notes and up to five reminders. It can create a repeating event (daily, weekly
on chosen days, monthly or yearly) that ends after a number of events or on a
date, at most two years out; it asks you for an end if you name none. It
changes or deletes one event of a series at a time; changing or deleting a
whole series, or this and future events, stays with you in Calendar. Events with
guests are excluded. In a Home turn you start, the Bot can also change events
you created. A routine set to **Changes allowed** can change or delete events
that Bot created; of a series it created, only the first event. No changes
routines and Home checks cannot write to calendars. A Bot can make up to three
calendar changes per turn; creating a series counts as one.

In Calendar, the notes of an event the Bot created end with a line starting
"T3 Code calendar write". It marks the event as the Bot's, and the Bot keeps it
when it writes notes. If you remove it, routines no longer change that event.

This needs the current T3 Calendar Helper. With an older helper, the Bot cannot
set locations, notes, reminders or repeats, or change one event of a series;
the oldest helpers also read at most 14 days and 100 events without details.
**Check** in the Calendar (this Mac) dialog asks you to update the helper.

To revoke writing, turn off **Allow calendar changes** for that Bot or clear
**Allow changes** for the calendar. If a write times out, check the calendar
before asking the Bot to try again.

## Current limits

- Bots run on Codex, Claude and Pi only.
- On Codex, MCP connections apply only to Codex 0.166.0 or later on a macOS or
  Linux server. With other Codex setups, a Bot without connections uses Codex's
  own MCP setup, and a Bot with connections does not run.
- On Claude, MCP connections apply only on a macOS server. Elsewhere a Claude
  Bot with connections does not run; one without loads only T3 Code's own tools.
- On a Claude Bot, plugins and hooks your organization manages for Claude still
  load, in No changes routines, Home checks and maintenance too. Own MCP servers
  are not available.
- On a Claude Bot, maintenance needs a Mac server and Claude Code 2.1.331 or
  later.
- On Pi, MCP connections apply only on a macOS server. Elsewhere a Pi Bot with
  connections does not run; one without loads only T3 Code's own tools. A Pi Bot
  runs without your Pi extensions and packages, so a model or tool that comes
  from one is not available to it. No changes routines, the Daily Home check,
  Diagnose failed routines, maintenance and own MCP servers are not available.
  A granted connection that can't start on Pi leaves its tools out without the
  conversation naming it.
- The Bot's own Home with read access needs a Codex or Claude model on a macOS
  server, and on Codex it can read the whole disk.
- Bots turn off Claude's automatic memory.
- Built-in email connections are not available. Calendar (this Mac) uses Apple
  Calendar on the Mac that runs the environment.

## Detach and archive

**Detach** stops the Bot in one project. Its conversation there is archived, and
its guidance and sources are kept. **Reattach** brings back the same conversation
with its history, switched to the Bot's current model.

**Archive** stops the Bot everywhere and archives all of its conversations. An
archived Bot cannot be edited or attached to projects. **Restore** brings back the
Bot, the conversations of its attached projects and its own Home. Bots cannot be
deleted.

Detach and archive also pause the Bot's routines there and stop its unfinished
tasks. Reattach and restore leave routines paused; resume each one when you want
it back.

Unarchiving a Bot conversation yourself does not reattach the project or restore
the Bot. Messages there fail until you do.

A project with an attached Bot cannot be deleted. Detach every Bot first.
Deleting the project then also removes those Bots' guidance and sources for it.

## Agents and Bots

[Outside agents](./outside-agents.md) and agents in T3 Code threads can manage
Bots through T3 Code's MCP tools. Any connected agent can list and read Bots.
Creating, editing, archiving, restoring, attaching and detaching Bots, and
changing a project's guidance and sources, need one of:

- an outside agent approved with **Full access**
- an agent in a T3 Code thread that runs in **Full access** and not in Plan mode

This is also what lets a Bot record a preferred source from its own conversation.

A Bot's Home, work threads and threads they create can change only their own
Bot through `t3_bot`. They can set up, change, run or delete only their own
Bot's routines and the schedules they set up themselves. These writes stay in
the Bot's environment.
A Bot can ask another Bot by messaging its Home. A message from another
thread's agent, Bot or linked environment always waits until the Home's
running turn ends, so it never lands in a turn you started. The receiving Bot
sees which Bot or thread sent it. Only you give standing instructions: a Bot
never records one from another agent's message, and a lesson it proposes in
such a turn waits for you to adopt it.

In the app, changing Bots needs the `orchestration:operate` permission, the same
one that starts and messages threads. See [Remote access](./remote-access.md)
for choosing a client's permissions.

## Back up or move Bots

Bots belong to the connected environment. To back up or move them, stop its
server and copy the whole T3 home, including both `userdata/bots.sqlite` and
`userdata/statev2.sqlite`. Keep the two databases from the same backup: Bot
conversations, work threads and schedules refer to records in both.
