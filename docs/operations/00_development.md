# Development

## First checkout

Install [Vite+](https://viteplus.dev/guide/) (`vp` provides the pinned Node version from `package.json`):

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

On Windows, clone with long paths enabled so `.repos/` checks out cleanly:

```powershell
git clone -c core.longpaths=true https://github.com/pingdotgg/t3code.git
```

From the repository root:

```sh
vp i
vp run dev
```

Open the pairing URL printed by the dev runner (the bare origin does not authenticate a new browser). Prefer a container? See [Dev container](./01_devcontainer.md).

## Forge mirror (optional)

GitHub is the source of truth; [source.tanstack.com/@pingdotgg/t3code](https://source.tanstack.com/@pingdotgg/t3code) is a two-way mirror for parallel agent work:

```sh
git remote set-url origin https://source.tanstack.com/@pingdotgg/t3code.git
git remote add github https://github.com/pingdotgg/t3code.git
src auth login --web && src auth setup-git
```

With `origin` on the mirror, use `src` instead of `gh`. PRs into `main` still merge on GitHub, and numbers can differ between forges—use the GitHub number in text that reaches GitHub.

## Running dev servers

- `vp run dev` (server + web), `vp run dev:desktop` (Electron), `vp run dev:server`, `vp run dev:web`. See [apps/mobile/README.md](../../apps/mobile/README.md) for mobile.
- To hot reload a trusted worktree in the desktop app you already have open, run `vp run dev:web` in that worktree and paste its **Local** URL into **View → Use Custom Frontend…**. This starts only Vite. The checkout needs the desktop frontend plugin in its Vite config and a compatible desktop bridge and server API. Leave T3 Connect settings unset to inherit the desktop build’s public configuration. See [custom frontends](../user/custom-frontends.md) for LAN and Tailscale setup, verification and recovery.
- Pass flags directly after the task name (e.g. `vp run dev --home-dir /tmp/t3code-dev`, `--browser`).
- **State and ports:** Linked worktrees default to `<worktree>/.t3/userdata` (outranking `T3CODE_HOME`) and seed on first start from a read-only snapshot of `~/.t3/userdata/statev2.sqlite` when it is at most 500 MiB (`--no-seed` or `T3CODE_DEV_SEED=0` skips; `vp run migrate-dev-db` refreshes manually). Plain clones and the main checkout default to `~/.t3/dev`. Never point a dev server at `~/.t3/userdata`. Read actual ports from `[dev-runner]` output (`T3CODE_PORT_OFFSET` / `T3CODE_DEV_INSTANCE` override).
  Seeding also reads a sibling `bots.sqlite` when
  present, keeps Bot identities, retained project contexts and learning, and replaces
  both dev databases. It drops Bot tasks, routines and pending changes along with
  scheduled work, auth sessions and environment links.
- **Resource monitor:** First start builds `native/resource-monitor` via Cargo when missing; without Rust, dev starts without process telemetry.
- **Sharing:** `vp run dev --share` exposes the web port over Tailscale and prints a pairing URL. Add `--built` to serve `apps/web/dist` via `vp build --watch` (no HMR, faster over slow links). Never set `VITE_HTTP_URL` or `VITE_WS_URL` in dev—Vite proxies `/api` and `/ws` single-origin.
- **Startup profiling:** `vp run profile:startup` captures the first 20 s of Node processes under `.t3/startup-profiles/<timestamp>`.

Before rebuilding a running desktop worktree, stop its dev stack and verify that the Electron
supervisor and build watchers have exited. Check their PIDs and working directories as well as the
listeners on the dev ports. An old watcher can restart Electron as soon as the new build writes
an artifact, even after the ports become free. Stop only processes you have
[verified belong to that dev stack](../../AGENTS.md#the-three-ways-to-hurt-yourself).

### Replay provider

`vp run dev` registers `Replay (dev)` ([dev-replay-agent.ts](../../apps/server/scripts/dev-replay-agent.ts)), a local ACP agent that streams recorded transcripts without calling a paid model. Add scenarios under `SCENARIOS` pointing at a generic ACP fixture (`registry_transcript.ndjson`) or a file in `apps/server/scripts/dev-replay`.

### Reusable dev credential

Only use this on a hostname where you trust every service (browsers share cookies across ports on the same hostname). Generate one secret once and put it in the main checkout's gitignored `.env` (which `t3.json` links into worktrees):

```sh
openssl rand -hex 32
# Add to .env: T3CODE_DEV_AUTH_TOKEN=<value>
```

Restart `vp run dev --share` and open its printed pairing URL once per browser profile. Never commit or publish the token or startup URLs. Desktop and non-dev servers ignore it; see [environment auth](../internals/04_environment-auth.md#reusable-dev-credential).

## Local F3 Code build on macOS

To keep macOS privacy grants across local F3 Code builds, set
`F3CODE_MAC_SIGNING_IDENTITY` in the root `.env` to the SHA-1 fingerprint of an
Apple Development identity from `security find-identity -v -p codesigning`.
Build from the account that has the private key in its keychain and use the same
identity across builds. macOS may ask you to grant access again when you first
replace an ad hoc build with a signed build. Release builds with `--signed` use
the release signing configuration.

Build from a clean checkout of `origin/t3bot`. A worktree needs the main
checkout's `.env`; symlink it rather than copying it. The version is upstream's
desktop version plus `-f3.<n>`, counting up from 1 per upstream version: read the
installed one with `defaults read "/Applications/F3 Code.app/Contents/Info"
CFBundleShortVersionString`.

```sh
env $(env | awk -F= '/^T3CODE_/ {print "-u", $1}') vp exec node scripts/build-desktop-artifact.ts \
  --platform mac --target dmg --arch arm64 \
  --build-version 0.1.15-f3.1 --output-dir release/f3-code-0.1.15-f3.1
```

`vp exec` runs the Node version the repository pins, which the shell's `node`
may not be. The `env -u` list drops the `T3CODE_*` variables a T3 Code agent
session sets, since the build reads its own options from that prefix. Check the
result without installing it:

```sh
diskutil image attach release/f3-code-<version>/F3-Code-<version>-arm64.dmg
codesign --verify --deep --strict "/Volumes/<volume>/F3 Code.app"
codesign -dv --verbose=2 "/Volumes/<volume>/F3 Code.app" 2>&1 | grep -E 'Authority|TeamIdentifier'
defaults read "/Volumes/<volume>/F3 Code.app/Contents/Info" CFBundleShortVersionString
diskutil eject "/Volumes/<volume>"
```

## macOS Calendar Helper

From the repository root on macOS 14 or later, run the following command in the logged-in user's
session. Use a checkout on the same volume as `~/Applications` and a valid Apple Development
identity in the login keychain.

```sh
node native/calendar-helper/install.mjs
```

The command runs the Swift tests and installs the signed
`~/Applications/T3 Calendar Helper.app`. Its bundle ID is
`com.florianklueckmann.t3code.calendar-helper`. This install is separate from the Electron launcher
and desktop release build. The signature uses the signing team's ID so a certificate renewal within
the same team keeps the designated requirement. If the keychain has multiple valid Apple Development
identities, use `security find-identity -v -p codesigning` to find the chosen identity's SHA-1 hash
and set `T3_CALENDAR_SIGNING_IDENTITY` to that hash when running the install command.

Send one JSON request per LaunchServices invocation. Create a fresh mode `0700` directory under the
user's Darwin temp directory and write a mode `0600` `request.json`. Pass the directory basename to
`open` and wait for the helper to exit before reading `response.json`.

```sh
request_dir=$(mktemp -d "$(getconf DARWIN_USER_TEMP_DIR)t3-calendar.XXXXXXXX")
(umask 077; printf '%s\n' '{"command":"status"}' > "$request_dir/request.json")
open -n -W -g -a "$HOME/Applications/T3 Calendar Helper.app" --args "${request_dir##*/}"
cat "$request_dir/response.json"
```

Use a new directory for each call and remove the files and directory after reading the response.
The helper accepts up to 32 KiB of JSON. Treat a missing, empty, or malformed response as a
transport failure even if `open` exits successfully. The helper allows 30 seconds for status and
reads, and three minutes for setup. It returns `error.code: "timeout"` if it can write a response
before exiting.

Any process running as this macOS user can run `setup`. Once the user grants Full Access, any
process running as that user can call the helper with that access. T3 checks Bot grants and the
selected calendars before passing requests to the helper. The transport isolates macOS user
accounts.

Bots reach the helper as the built-in connection Calendar (this Mac). A grant loads it as another
server entry on T3's own `/mcp` endpoint with the thread's credential and `T3-Toolset: calendar`.
[MacCalendar.ts](../../apps/server/src/calendar/MacCalendar.ts) checks the calling Bot's grant,
the run, and the selected calendars narrowed to that Bot's choice before listing or calling write
tools. Only Settings runs `setup` and
`list-calendars`. Tests and evals use a fake helper; never point them at real calendars.

- `status` returns `{"status":{"authorization":"notDetermined"}}` before an access decision. The other
  authorization values are `fullAccess`, `writeOnly`, `denied`, `restricted`, and `unknown`.
  Use `setup` in the logged-in user's session to request Full Access explicitly. It returns the same
  response shape. If access was denied, change it in System Settings under Privacy & Security >
  Calendars.
- `list-calendars` returns `calendars.items` with each calendar's `id`, `title`, `sourceName`,
  and `writable` flag. It lists every calendar, and `sourceName` can be the account's email address.
  Keep this response in the setup flow and expose only the granted event results to models.
- `list-events` requires RFC 3339 `start` and `end` timestamps with offsets and a nonempty
  `calendarIds` array. The window may span at most 92 × 24 × 60 × 60 elapsed seconds, including
  across daylight saving changes. The optional integer `limit`
  defaults to 50 and accepts 1 through 250. The response contains `events.items` in start-time
  order and includes `events.truncated: true` when the limit leaves out matching events. Each item
  has `title`, `calendar` (`id` and `title`), `start`, `end`, `allDay`, the host's IANA
  `timeZone`, an opaque `reference`, and a `revision`. With `"details": true`, items also carry
  any `location`, `url`, `organizer` (`name`, `email`), `attendees` (`name`, `email`, `status`;
  the first 50, with `attendeesTruncated: true` beyond) and `notes` (the first 2,000 characters,
  with `notesTruncated: true` beyond, never the ownership marker). Timed events use RFC 3339 timestamps with the host's
  offset at each boundary. All-day events use local dates with an exclusive end. For an event on
  November 18, those dates are `2026-11-18` and `2026-11-19`. Treat the reference as temporary.
  It can change when an event moves or the calendar syncs. Sync can also change the revision
  while the title and time stay the same. If an update or delete reports a stale event, list the
  target again and use the latest reference, revision, and returned start.
- `mutate-event` applies one create, update, or delete to an explicit calendar.
  The helper resolves update and delete targets within that calendar and checks
  the revision and writability before committing. T3 records the attempt before
  launching the helper. If the helper exits before reporting the outcome, T3
  leaves the attempt reserved and does not repeat it automatically. Optional
  `fields` carry `location`, `notes` and `reminders` (minutes before the start);
  on an update an empty value clears one. A create's `repeat` (`frequency`,
  `interval`, weekly `weekdays`, and `count` or a local `until` date) saves a
  series with `.futureEvents`; updates and deletes touch one occurrence with
  `.thisEvent`. Created events carry the ownership marker as the last line of
  their notes. Written notes keep the markers the event had and drop any in the
  input, removed until none is left. A target's `requiredMarker` must appear in
  the notes. T3 sends one only for the reference it saved with that marker, so
  of a series only the event the create returned counts as the Bot's. `until` is
  a local date from the first event's day to the same day two years later, on
  T3 and the helper alike.
- Errors return `error.code` with `notAuthorized`, `invalidRequest`, `unknownCalendar`,
  `storeUnavailable`, or `timeout`. The helper validates the request before checking authorization.
  Reads require Full Access. An unknown calendar ID fails the entire request.
- Every response has a top-level `protocol`, now `3`. Helpers built before 2 send none, ignore
  `details` and refuse ranges over 14 days or limits over 100, so T3 sends those only expecting
  `protocol` 2. Helpers before 3 would ignore `fields` and `repeat` and write without them, so T3
  sends a write with either as `write-event`, the same `mutation` under a command those helpers
  refuse as `invalidRequest` before writing. Basic writes stay `mutate-event`. Older helpers also
  refuse an occurrence of a series as `unsupportedEvent` before saving. For either refusal below
  protocol 3, T3 drops the attempt's receipt, so it uses none of the turn's three changes and can
  be retried after an update, and tells the model to have the helper updated. Settings asks to
  update any helper below 3.

For an end-to-end write test, update both T3 and the installed helper. Use a disposable Bot with
one writable test calendar and synthetic events. To verify provider sync, check that the event
appears, changes, and disappears in the provider's own calendar UI after each operation.
An EventKit receipt confirms the local change. Clear the test grants and selection when you
finish, then revoke any macOS access you granted for the test.

## Checks

- `vp run check:changed` — CI's fast checks for your branch (format, lint, knip, i18n catalogs, affected typechecks, nearby tests, and React Compiler coverage).
- Focused iteration: `vp test run <files>`, `vp lint <files>`, `vp run --filter <pkg> typecheck`, `vp run knip:check`, `vp run lint:mobile`.
- `apps/web` uses real Chromium (`*.browser.test.{ts,tsx}`) for DOM/React tests (no jsdom) and Node for `*.test.ts`.
- Typechecking uses `effect-tsgo tsrs --noEmit` (`@effect/tsgo`), not `typescript` (except `apps/marketing` for Astro). On Windows, open the workspace through WSL for VS Code's `.vscode/tsdk/tsgo`.

### Fork CI

[CI](../../.github/workflows/ci.yml) uses Blacksmith in `pingdotgg/t3code` and
standard GitHub-hosted Ubuntu 24.04 and macOS 26 Intel runners in forks.
The Intel label avoids the ARM64 capacity queue; native analysis still runs. Fork jobs allow
45 minutes for cold installs and smaller runners; no private task-cache credential
is needed. Fork web tests cap Vitest workers at two to leave CPU headroom for
Chromium and document workers; their assertions, timeouts and test selection stay
the same. The mobile fingerprint PR check also uses GitHub-hosted Ubuntu in forks.

Pushes to `main`, `t3bot`, and the CI implementation branch `t3b-11/fork-ci` run all
Linux lanes. Pull requests retain affected-package selection. Manual CI dispatch
runs every lane, including native mobile analysis; GitHub requires the dispatch
workflow to exist on the default branch before offering it. Until then, use the
push trigger. Native mobile analysis on pushes runs when native inputs change.
The aggregate `Check` still requires every selected job and transfer measurement.

This does not enable signing, publishing, EAS builds, deployments, paid model
evals, or the separate experimental Windows lane. Those workflows have their own
runner and credential requirements. A passing CI run is not native device proof.

Do not register a personal macOS login as a runner for public PRs. Jobs execute
repository scripts with the runner account's filesystem and network access; a
worktree does not isolate credentials or persistent state. Prefer the disposable
GitHub-hosted runners. Any future local runner needs a separate access decision
and a disposable VM without host home mounts, credential forwarding, or private
network access, reset after each job. See GitHub's
[self-hosted runner security guidance](https://docs.github.com/en/actions/reference/security/secure-use#hardening-for-self-hosted-runners).

## Desktop artifacts

Unsigned local builds write to `release/`:

```sh
vp run dist:desktop:dmg
vp run dist:desktop:linux
vp run dist:desktop:win
# Linux ARM64: vp run dist:desktop:artifact --platform linux --target AppImage --arch arm64
```

Run `vp run dist:desktop:artifact --help` for `--arch`, `--signed`, and `--keep-stage`.

### Linux AppImage prerequisites

Build on Linux (the browser-secret helper links against `libsecret`). Install Rust stable (`rustup`), C/C++ build tools, `libsecret` dev headers, `pkg-config`, ImageMagick, and Electron runtime libs (`gtk3`, `nss`, `alsa`, `gbm`):

```sh
# Ubuntu 24.04 / Debian 13 (on 22.04/Debian 12 use libgtk-3-0 and libasound2)
sudo apt-get install build-essential libsecret-1-dev pkg-config imagemagick libgtk-3-0t64 libnss3 libasound2t64 libgbm1

# Fedora
sudo dnf install gcc gcc-c++ make libsecret-devel pkgconf-pkg-config ImageMagick gtk3 nss alsa-lib mesa-libgbm

# Arch
sudo pacman -S base-devel libsecret pkgconf imagemagick gtk3 nss alsa-lib mesa
```

### macOS DMG prerequisites

Install Xcode Command Line Tools (`xcode-select --install`) and Rust. For cross-arch/universal builds:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
```

### Windows installer prerequisites

Install Rust, Python 3, and Visual Studio Build Tools (**Desktop development with C++**, Windows SDK, MSVC build tools, Spectre-mitigated libraries), then add the Rust target:

```powershell
rustup target add x86_64-pc-windows-msvc   # or aarch64-pc-windows-msvc
```

WSL support also requires passing the Linux CLI archive via `--wsl-runtime`; see [release runbook](./03_release.md#windows-payload-topology-and-update-validation). For signing and macOS passkeys, see [release](./03_release.md) and [Connect setup](./02_connect-setup.md#desktop-passkeys).
