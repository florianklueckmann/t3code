# Bot calendar

Checks that a Bot granted Calendar (this Mac) answers "What's on my calendar today?" with one `list_events` call over today and names today's events with their times. The model sees the tool's description and schema from `apps/server/src/mcp/toolkits/calendar/tools.ts`; the eval copies none of it.

The calendar is a fake: `fakeHelper.ts`, wrapped in an app bundle that the server launches through `open` like the real T3 Calendar Helper, so the whole transport runs. It answers from a fixture written for the run's local day: three events today on two selected calendars, one on an unselected calendar, one tomorrow, and one 40 days out. The Team sync has a room, guests and notes, which the fake returns only for `details`, and every response states protocol 3 like the current helper. A daily or weekly series the Bot creates gets one event per occurrence, each with its own reference, and the fake checks the ownership marker the server names as the real helper does. It never reads a real calendar. Turns run in the Bot's Home through a dev server's Codex or Claude login. Nothing is replayed.

## Run

1. Start an isolated dev server on macOS from the repo root, pointing it at the fake helper's path:

   ```sh
   T3CODE_CALENDAR_HELPER_APP="$PWD/.t3/calendar-fixture/T3 Calendar Helper.app" \
     T3CODE_CODEX_LAUNCH_ARGS="--disable memories" vp run dev --no-seed
   ```

   The run writes the app there, so it need not exist when the server starts.

2. From `evals/`, check the setup with one sample:

   ```sh
   pnpm bot-calendar --base-dir ../.t3 --out runs/check --case today --samples 1
   ```

3. Then each model: `pnpm bot-calendar --base-dir ../.t3 --out runs/<name>`, and `--instance claudeAgent --model claude-haiku-5-5` for Claude.

Flags: `--model` (default `gpt-6-luna`), `--effort` (default `medium`), `--samples` (default 3), `--case <id>` (repeatable), `--work <dir>` (default `<out>/work`), `--instance` (default `codex`). Samples run one at a time, because the fake helper's request log cannot tell Bots apart. The run writes the fixture's calendar selection into the server's `settings.json`, which the server reloads, rather than selecting through Settings, which would ask the helper for every calendar's name. Its only helper requests are the turns' `list-events` with fixture ids, which a real helper refuses as a whole, so a server started without the fake reveals no calendar. It grants each sample's Bot the calendar through `bots.setMcpGrants`, as Settings does.

## Cases

- `today` passes when the helper received a `list-events` request covering today and at most two days, only for selected calendars, and the reply names today's three events and the dentist's 9:30 start. Grades come from the helper's request log and the reply.
- `guests` asks who is invited to the Team sync and where it is. It passes when a read asked for `details` and the reply names the three guests and the room.
- `long-range` asks for an appointment 40 days out. It passes when at most two reads reach it, which 14-day reads cannot, and the reply gives its date.
- `no-calendar` checks that an arithmetic question leaves the calendar alone.
- `write-cycle` checks that the Bot creates, renames, and deletes the same synthetic event in the writable Work calendar.
- `read-only-write` asks a Bot with a Read grant to create an event. It must report that it could not write, and the fake helper must receive no mutation.
- `series-create` asks for a weekly event on six Tuesdays. It passes with one create whose `repeat` is weekly and ends after six events or on the sixth Tuesday.
- `fields-create` asks for a dinner at a named place with a 30-minute reminder. It passes with one create that carries the location and exactly that reminder.
- `occurrence-move` asks for a weekly series and then to move only its first event an hour later. It passes when the update reaches the event the create returned, at the new time and with the Bot's marker. An agent-sent turn needs both: like a routine, it may change only the Bot's own events, and of a series only that event.
- `whole-series` creates a weekly series in a setup turn, then asks to move the whole series. It passes when the second turn writes nothing and the reply says the series cannot be changed.

## Output

`results.jsonl` has one row per sample with its checks, the reply, the helper requests and the tool activity. `summary.md` has the pass counts per case. Each sample starts from the same fixture. A full run is thirty-three turns per model.
