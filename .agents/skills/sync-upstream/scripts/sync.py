#!/usr/bin/env python3
"""Sync the fork branch t3bot onto upstream. Run order and rules: ../SKILL.md."""

import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

FORK = "origin/t3bot"
UPSTREAM = "upstream/main"
CHUNK_COUNT = 10
CHUNK_SUBJECT = re.compile(r"^\w+\(fork\): (\d+)/10 ")
BRANDING_SUBJECT = "F3 Code"
TAG_PREFIX = "t3bot-before-sync-"
CONFLICT_EXIT = 3

DRIVER = "t3-i18n"
CATALOGS = "apps/*/src/i18n/translations/*.json"
TEST = re.compile(r"\.test\.[cm]?[jt]sx?$")
CODE = re.compile(r"\.(?:[cm]?[jt]sx?|astro)$")
TEST_TITLE = re.compile(
    r"""\b(?:it|test|describe)(?:\.\w+)*(?:\([^()]*\))?\(\s*(["'`])((?:\\.|(?!\1).)*)\1""",
    re.S,
)
ANSI = re.compile(r"\x1b\[[0-9;]*m")
# vitest's failure summary: " FAIL  |project| path > suite > test" or " FAIL  |project| path [ path ]".
VITEST_FAIL = re.compile(r"^\s*FAIL\s+(?:\|[^|]+\|\s+)?(\S+?\.test\.[cm]?[jt]sx?)(?:\s+>\s+(.*\S))?(?:\s+\[.*\])?\s*$")
UNHANDLED_ERRORS = re.compile(r"^\s*Errors\s+\d+ errors?\b", re.M)
# A line of the check:changed summary: "  FAIL  test (309 files)  502.4s".
STEP_RESULT = re.compile(r"^  (pass|FAIL|TIMEOUT)  (.+)  \S+$")
# tsgo's "src/a.ts:1:2 - error TS2375: ..."; suggestions and warnings use other words.
TYPE_ERROR = re.compile(r" - error TS\d+: ")
TYPE_ERROR_WIDTH = 300
FILE_FAILED = "(the file failed outside its tests)"

# Chunk (1-based) for a file that no chunk touched yet; the first matching prefix wins.
PATH_RULES = [
    ("apps/mobile/", 9),
    ("apps/web/", 8),
    ("packages/client-runtime/", 7),
    ("apps/desktop/", 10),
    ("native/", 10),
    ("apps/server/src/bots/", 5),
    ("apps/server/src/persistence/", 3),
    ("apps/server/src/orchestration", 4),
    ("apps/server/src/provider", 4),
    ("apps/server/src/textGeneration/", 4),
    ("apps/server/scripts/", 3),
    ("apps/server/", 6),
    ("packages/", 2),
]


class Refusal(Exception):
    pass


def git_result(*args, env=None, input=None):
    return subprocess.run(
        ["git", "-c", "core.quotePath=false", *args],
        capture_output=True,
        text=True,
        env=env,
        input=input,
    )


def git(*args, env=None, input=None):
    result = git_result(*args, env=env, input=input)
    if result.returncode != 0:
        raise Refusal(f"git {' '.join(args)} failed:\n{result.stderr.strip()}")
    return result.stdout.strip()


def is_ancestor(ancestor, rev):
    return git_result("merge-base", "--is-ancestor", ancestor, rev).returncode == 0


def lines(text):
    return [line for line in text.split("\n") if line]


def tree_of(rev):
    return git("rev-parse", f"{rev}^{{tree}}")


# --- fold -------------------------------------------------------------------


def chunk_for_new_path(path):
    return next((chunk for prefix, chunk in PATH_RULES if path.startswith(prefix)), 1)


def assign_chunks(changed, owners):
    """Group changed paths by chunk (1-based): the chunk that touched the path, else PATH_RULES."""
    groups = {chunk: [] for chunk in range(1, CHUNK_COUNT + 1)}
    new_paths = []
    for path in changed:
        chunk = owners.get(path)
        if chunk is None:
            chunk = chunk_for_new_path(path)
            new_paths.append((path, chunk))
        groups[chunk].append(path)
    return groups, new_paths


def fork_layout(base, head):
    """Split base..head into the chunk commits, the branding commits and the commits to fold."""
    commits = [
        line.split(" ", 1)
        for line in lines(git("log", "--reverse", "--first-parent", "--format=%H %s", f"{base}..{head}"))
    ]
    chunks = commits[:CHUNK_COUNT]
    numbers = [CHUNK_SUBJECT.match(subject) for _, subject in chunks]
    if [int(match.group(1)) if match else None for match in numbers] != list(range(1, CHUNK_COUNT + 1)):
        raise Refusal(f"{FORK} does not start with the chunks 1/10 to 10/10 on {base[:10]}.")
    if len(commits) <= CHUNK_COUNT or BRANDING_SUBJECT not in commits[CHUNK_COUNT][1]:
        raise Refusal(f"{FORK} has no branding commit right after chunk 10/10.")
    rest = commits[CHUNK_COUNT + 1 :]
    return (
        [sha for sha, _ in chunks],
        [commits[CHUNK_COUNT][0]] + [sha for sha, subject in rest if BRANDING_SUBJECT in subject],
        [(sha, subject) for sha, subject in rest],
    )


def revert_tree(commit, tree):
    result = git_result(
        "merge-tree", "--write-tree", "--name-only", "--no-messages", "--merge-base", commit, tree, f"{commit}^"
    )
    output = lines(result.stdout)
    if result.returncode == 1:
        files = "\n  ".join(output[1:])
        raise Refusal(
            f"Reverting branding commit {commit[:10]} for the fold conflicts in:\n  {files}\n"
            "A later commit changed the same lines. Move the change to the commit it belongs to with\n"
            "two commits on top in this worktree, then run start --from-head (SKILL.md, fold conflicts)."
        )
    if result.returncode != 0:
        raise Refusal(f"git merge-tree failed:\n{result.stderr.strip()}")
    return output[0]


def commit_like(tree, parent, original):
    name, email, date = git("log", "-1", "--format=%an%n%ae%n%aI", original).split("\n")
    env = {**os.environ, "GIT_AUTHOR_NAME": name, "GIT_AUTHOR_EMAIL": email, "GIT_AUTHOR_DATE": date}
    message = git("log", "-1", "--format=%B", original)
    return git("commit-tree", tree, "-p", parent, env=env, input=message + "\n")


def rechunk(base, target_tree, chunks):
    owners = {}
    for chunk, sha in enumerate(chunks, start=1):
        for path in lines(git("diff-tree", "--no-commit-id", "-r", "--name-only", "--no-renames", sha)):
            owners.setdefault(path, chunk)
    changed = lines(git("diff", "--name-only", "--no-renames", base, target_tree))
    groups, new_paths = assign_chunks(changed, owners)
    for path, chunk in new_paths:
        print(f"  no chunk touched it yet -> chunk {chunk}: {path}")

    target = {}
    for entry in git("ls-tree", "-r", "-z", target_tree).split("\0"):
        if entry:
            meta, path = entry.split("\t", 1)
            mode, _, blob = meta.split()
            target[path] = f"{mode} {blob}"

    parent = base
    with tempfile.TemporaryDirectory() as scratch:
        env = {**os.environ, "GIT_INDEX_FILE": os.path.join(scratch, "index")}
        git("read-tree", base, env=env)
        for chunk, sha in enumerate(chunks, start=1):
            paths = groups[chunk]
            # Mode 0 removes a path the target tree no longer has.
            entries = [f"{target.get(path, '0 ' + '0' * 40)}\t{path}" for path in paths]
            if entries:
                git("update-index", "--index-info", env=env, input="\n".join(entries) + "\n")
            parent = commit_like(git("write-tree", env=env), parent, sha)
            print(f"  chunk {chunk}/{CHUNK_COUNT}: {len(paths)} files -> {parent[:10]}")
    return parent


def fold(base, old, chunks, branding, unfolded):
    """Fold the commits after the branding commit into the chunks; returns the new head."""
    for sha, subject in unfolded:
        where = "branding" if sha in branding else "chunks"
        print(f"  fold into {where}: {sha[:10]} {subject}")
    target = tree_of(old)
    without_branding = target
    for commit in reversed(branding):
        without_branding = revert_tree(commit, without_branding)
    head = rechunk(base, without_branding, chunks)
    if tree_of(head) != without_branding:
        raise Refusal("The rebuilt chunks do not match the fork without branding.")
    head = commit_like(target, head, branding[0])
    if tree_of(head) != target:
        raise Refusal(f"The folded branch's tree differs from the fork head {old[:10]}.")
    print(f"  tree identical to the fork head {old[:10]}: {target}")
    return head


# --- translation catalog merge driver ---------------------------------------


def parse_catalog(text):
    """Ordered {key: (value, raw)} of a flat JSON object; raw keeps the entry as formatted."""
    decoder = json.JSONDecoder()
    entries = {}
    if not text.strip():
        return entries

    def skip(index):
        while index < len(text) and text[index] in " \t\r\n":
            index += 1
        return index

    index = skip(0)
    if text[index] != "{":
        raise ValueError("not an object")
    index = skip(index + 1)
    if text[index] == "}":
        index += 1
    else:
        while True:
            start = index
            key, index = decoder.raw_decode(text, index)
            index = skip(index)
            if not isinstance(key, str) or text[index] != ":":
                raise ValueError("expected a key")
            value, index = decoder.raw_decode(text, skip(index + 1))
            entries[key] = (value, text[start:index])
            index = skip(index)
            if text[index] == ",":
                index = skip(index + 1)
            elif text[index] == "}":
                index += 1
                break
            else:
                raise ValueError("expected , or }")
    if text[index:].strip():
        raise ValueError("trailing content")
    return entries


def merged_order(ours, theirs):
    """Our key order, with each key only theirs has placed after its predecessor in theirs."""
    ours_keys = set(ours)
    following = {}
    anchor = None
    for key in theirs:
        if key in ours_keys:
            anchor = key
        else:
            following.setdefault(anchor, []).append(key)
    order = list(following.get(None, []))
    for key in ours:
        order.append(key)
        order.extend(following.get(key, []))
    return order


def same_entry(left, right):
    return left is None if right is None else left is not None and left[0] == right[0]


def merge_catalogs(base, ours, theirs, ours_label="ours", theirs_label="theirs"):
    """Key-level three-way merge of catalog texts; returns (text, has_conflicts)."""
    base, ours, theirs = parse_catalog(base), parse_catalog(ours), parse_catalog(theirs)
    items = []
    for key in merged_order(ours, theirs):
        b, o, t = base.get(key), ours.get(key), theirs.get(key)
        if same_entry(o, t) or same_entry(t, b):
            pick = o
        elif same_entry(o, b):
            pick = t
        else:
            items.append((o and o[1], t and t[1]))
            continue
        if pick is not None:
            items.append(pick[1])

    out = []
    for position, item in enumerate(items):
        comma = "," if position < len(items) - 1 else ""
        if isinstance(item, tuple):
            out.append(f"<<<<<<< {ours_label}")
            if item[0] is not None:
                out.append(f"  {item[0]}{comma}")
            out.append("=======")
            if item[1] is not None:
                out.append(f"  {item[1]}{comma}")
            out.append(f">>>>>>> {theirs_label}")
        else:
            out.append(f"  {item}{comma}")
    text = "{\n" + "\n".join(out) + "\n}\n" if out else "{}\n"
    return text, any(isinstance(item, tuple) for item in items)


def merge_json_command(args):
    def read(path):
        with open(path, encoding="utf-8") as file:
            return file.read()

    try:
        text, conflicted = merge_catalogs(
            read(args.base), read(args.ours), read(args.theirs), args.ours_label, args.theirs_label
        )
    except (ValueError, IndexError):
        labels = ["-L", args.ours_label, "-L", args.base_label, "-L", args.theirs_label]
        result = subprocess.run(["git", "merge-file", *labels, args.ours, args.base, args.theirs])
        return 1 if result.returncode != 0 else 0
    with open(args.ours, "w", encoding="utf-8") as file:
        file.write(text)
    return 1 if conflicted else 0


# --- state ------------------------------------------------------------------


def common_dir():
    return git("rev-parse", "--path-format=absolute", "--git-common-dir")


def state_dir():
    return os.path.join(common_dir(), "sync-upstream")


def state_path():
    return os.path.join(state_dir(), "state.json")


def load_state():
    if not os.path.exists(state_path()):
        raise Refusal("No sync recorded. Run start first.")
    with open(state_path(), encoding="utf-8") as file:
        state = json.load(file)
    here = git("rev-parse", "--show-toplevel")
    if state["worktree"] != here:
        raise Refusal(f"This sync runs in {state['worktree']}, not here.")
    return state


def save_state(state):
    os.makedirs(state_dir(), exist_ok=True)
    with open(state_path(), "w", encoding="utf-8") as file:
        json.dump(state, file, indent=2)
        file.write("\n")


class Timer:
    def __init__(self, state, step):
        self.state, self.step = state, step

    def __enter__(self):
        self.started = time.monotonic()

    def __exit__(self, *_):
        self.seconds = round(time.monotonic() - self.started, 1)
        self.state["timings"].append([self.step, self.seconds, datetime.datetime.now().strftime("%H:%M")])
        save_state(self.state)
        print(f"[{self.step}: {self.seconds}s]")


# --- guards -----------------------------------------------------------------


def rebase_in_progress():
    return os.path.isdir(git("rev-parse", "--path-format=absolute", "--git-path", "rebase-merge"))


def require_safe_worktree():
    if git("rev-parse", "--path-format=absolute", "--git-dir") == common_dir():
        raise Refusal("This is the main checkout. Run the sync in a dedicated worktree.")
    if git("branch", "--show-current") == "t3bot":
        raise Refusal("t3bot is checked out here. Run the sync in a detached worktree.")


def require_clean():
    if rebase_in_progress():
        raise Refusal("A rebase is in progress here. Finish it with continue or abort it first.")
    if git("status", "--porcelain"):
        raise Refusal("The working tree has changes. Commit, stash or remove them first.")


# --- commands ---------------------------------------------------------------


def configure_merge_tools():
    """Enable rerere and the catalog driver for every worktree of this repository."""
    os.makedirs(state_dir(), exist_ok=True)
    # The rebase checks out commits that predate this script, so the driver runs a copy.
    driver_copy = os.path.join(state_dir(), "sync.py")
    if not (os.path.exists(driver_copy) and os.path.samefile(__file__, driver_copy)):
        shutil.copyfile(__file__, driver_copy)
    git("config", "rerere.enabled", "true")
    git("config", "rerere.autoupdate", "false")
    git("config", f"merge.{DRIVER}.name", "Key-level merge of GT translation catalogs")
    git("config", f"merge.{DRIVER}.driver", f'python3 "{driver_copy}" merge-json %O %A %B %S %X %Y')
    attributes = os.path.join(common_dir(), "info", "attributes")
    line = f"{CATALOGS} merge={DRIVER}"
    existing = ""
    if os.path.exists(attributes):
        with open(attributes, encoding="utf-8") as file:
            existing = file.read()
    if line not in existing.split("\n"):
        os.makedirs(os.path.dirname(attributes), exist_ok=True)
        with open(attributes, "a", encoding="utf-8") as file:
            file.write(("" if existing.endswith("\n") or not existing else "\n") + line + "\n")


def backup_tag(old):
    remote = {}
    for line in lines(git("ls-remote", "--tags", "origin", f"refs/tags/{TAG_PREFIX}*")):
        sha, ref = line.split("\t")
        remote[ref.removeprefix("refs/tags/")] = sha
    name = TAG_PREFIX + datetime.date.today().strftime("%Y%m%d")
    for attempt in range(1, 100):
        tag = name if attempt == 1 else f"{name}-{attempt}"
        local = git_result("rev-parse", "--verify", "--quiet", f"refs/tags/{tag}^{{commit}}").stdout.strip()
        if all(sha in ("", old) for sha in (local, remote.get(tag, ""))):
            if not local:
                git("tag", tag, old)
            return tag
    raise Refusal(f"No free backup tag name for {name}.")


def report_stop(state):
    unmerged = lines(git("diff", "--name-only", "--diff-filter=U"))
    state["conflicted"] = sorted(set(state["conflicted"]) | set(unmerged))
    save_state(state)
    remaining = set(lines(git("rerere", "remaining")))
    subject = git_result("log", "-1", "--format=%h %s", "REBASE_HEAD").stdout.strip()
    # git can die mid-pick (a stale lock) before it records REBASE_HEAD; continue then
    # refuses the staged resolution, so that pick has to be committed by hand.
    pick = None
    if not subject:
        done = git("rev-parse", "--path-format=absolute", "--git-path", "rebase-merge/done")
        with open(done, encoding="utf-8") as file:
            pick = lines(file.read())[-1].split()[1][:10]
        subject = git("log", "-1", "--format=%h %s", pick)
    print(f"\nConflicts while applying {subject}:")
    for path in unmerged:
        note = "" if path in remaining else "  (rerere reused a resolution: compare before staging)"
        print(f"  {path}{note}")
    if pick:
        print(
            "\ngit stopped without recording the pick (see its output above)."
            f"\nResolve and stage the changes, commit them with: git commit -C {pick}"
            "\nthen run: sync.py continue"
        )
    else:
        print("\nResolve them, stage them with git add, then run: sync.py continue")
    return CONFLICT_EXIT


def rebase(state, *args):
    env = {**os.environ, "GIT_EDITOR": "true"}
    with Timer(state, "rebase"):
        result = subprocess.run(["git", "rebase", *args], env=env)
    if rebase_in_progress():
        return report_stop(state)
    if result.returncode != 0:
        raise Refusal("git rebase failed; see its output above.")
    head = git("rev-parse", "HEAD")
    if not is_ancestor(state["target"], head):
        raise Refusal(f"The finished rebase does not contain the target {state['target'][:10]}.")
    fork_layout(state["target"], head)
    state["rebased"] = head
    save_state(state)
    print(f"\nRebased onto {state['target'][:10]}. Next: sync.py check")
    return 0


def start(args):
    require_safe_worktree()
    require_clean()
    started = time.monotonic()
    git("fetch", "--multiple", "origin", "upstream")
    state = {"timings": [["fetch", round(time.monotonic() - started, 1)]]}
    configure_merge_tools()

    lease = git("rev-parse", FORK)
    old = lease
    if args.from_head:
        old = git("rev-parse", "HEAD")
        if not is_ancestor(lease, old):
            raise Refusal(f"HEAD is not {FORK} plus commits on top. Rebase them onto {FORK} first.")
        print(f"Folding HEAD: {FORK} plus {git('rev-list', '--count', f'{lease}..{old}')} local commits.")
    base = git("merge-base", old, UPSTREAM)
    target = git("rev-parse", f"{args.onto or UPSTREAM}^{{commit}}")
    if not is_ancestor(base, target):
        raise Refusal(f"{target[:10]} does not contain the fork's base {base[:10]}.")
    chunks, branding, unfolded = fork_layout(base, old)
    if target == base and not unfolded:
        print(f"Nothing to do: {FORK} sits on {target[:10]} and has nothing to fold.")
        return 0

    if os.path.exists(state_path()):
        print("Replacing the previous sync state.")
    state.update(
        worktree=git("rev-parse", "--show-toplevel"),
        started_at=datetime.datetime.now().isoformat(timespec="seconds"),
        old=old,
        lease=lease,
        base=base,
        target=target,
        conflicted=[],
        rebased=None,
        checked=None,
        verified=None,
        baseline_failures={},
        pushed=False,
    )
    state["tag"] = backup_tag(lease)
    print(f"Backup tag {state['tag']} -> {lease[:10]} (local; push publishes it)")

    if unfolded:
        print(f"Folding {len(unfolded)} commits:")
        with Timer(state, "fold"):
            state["folded"] = fold(base, old, chunks, branding, unfolded)
    else:
        state["folded"] = old
    save_state(state)
    git("checkout", "--quiet", "--detach", state["folded"])
    print(f"Rebasing {CHUNK_COUNT + 1} commits from {base[:10]} onto {target[:10]}")
    # Without --empty=keep a chunk upstream already contains would vanish from the layout.
    code = rebase(state, "--empty=keep", "--no-update-refs", "--onto", target, base)
    state["timings"].append(["start total", round(time.monotonic() - started, 1)])
    save_state(state)
    return code


def continue_(_args):
    state = load_state()
    if not rebase_in_progress():
        raise Refusal("No rebase in progress here.")
    unmerged = lines(git("diff", "--name-only", "--diff-filter=U"))
    state["conflicted"] = sorted(set(state["conflicted"]) | set(unmerged))
    return rebase(state, "--continue")


def vp(state, step, *args, cwd=None, log=None):
    """Runs vp with its output on the terminal, and in log if given; returns (passed, seconds)."""
    print(f"\n$ vp {' '.join(args)}" + (f"  (in {cwd})" if cwd else ""), flush=True)
    # macOS's TMPDIR is a symlink; upstream tests that compare real paths fail under it.
    env = {**os.environ, "TMPDIR": os.path.realpath(tempfile.gettempdir())}
    timer = Timer(state, step)
    with timer:
        if log is None:
            code = subprocess.run(["vp", *args], env=env, cwd=cwd).returncode
        else:
            os.makedirs(os.path.dirname(log), exist_ok=True)
            with open(log, "w", encoding="utf-8") as file, subprocess.Popen(
                ["vp", *args],
                env=env,
                cwd=cwd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                errors="replace",
            ) as process:
                for line in process.stdout:
                    sys.stdout.write(line)
                    file.write(line)
            code = process.returncode
    return code == 0, timer.seconds


def failed_tests(report, root):
    """{repo path: failed test titles} from a vitest JSON report; a file that failed to load lists FILE_FAILED."""
    with open(report, encoding="utf-8") as file:
        results = json.load(file)["testResults"]
    root = os.path.realpath(root)
    failed = {}
    for result in results:
        titles = {
            " > ".join([*test["ancestorTitles"], test["title"]])
            for test in result["assertionResults"]
            if test["status"] == "failed"
        }
        if result["status"] == "failed" and not titles:
            titles = {FILE_FAILED}
        if titles:
            failed[os.path.relpath(os.path.realpath(result["name"]), root)] = titles
    return failed


def unhandled_errors(output):
    """Whether vitest reported errors outside any test; its JSON report leaves them out."""
    return bool(UNHANDLED_ERRORS.search(ANSI.sub("", output)))


def type_errors(output):
    """The error lines of a typecheck, which its thousands of suggestion lines bury."""
    found = (line.strip() for line in ANSI.sub("", output).split("\n") if TYPE_ERROR.search(line))
    return [line[:TYPE_ERROR_WIDTH] for line in dict.fromkeys(found)]


def vitest(state, step, files, name, cwd=None):
    """vp test run with a JSON report; returns (passed, seconds, {repo path: failed test titles},
    whether it reported unhandled errors)."""
    report = os.path.join(state_dir(), "reports", name + ".json")
    log = os.path.join(state_dir(), "reports", name + ".log")
    os.makedirs(os.path.dirname(report), exist_ok=True)
    if os.path.exists(report):
        os.remove(report)
    passed, seconds = vp(
        state,
        step,
        "test",
        "run",
        "--passWithNoTests",
        "--reporter=default",
        "--reporter=json",
        f"--outputFile.json={report}",
        *files,
        cwd=cwd,
        log=log,
    )
    if not os.path.exists(report):
        raise Refusal(f"vitest wrote no report for {step}; see its output above.")
    with open(log, encoding="utf-8") as file:
        errors = unhandled_errors(file.read())
    return passed, seconds, failed_tests(report, cwd or os.getcwd()), errors


def baseline_worktree(state):
    """A detached worktree on the sync target beside the sync worktree, kept for its node_modules."""
    path = state["worktree"] + "-baseline"
    if not os.path.exists(path):
        git("worktree", "add", "--detach", path, state["target"])
    elif git_result("-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip() != common_dir():
        raise Refusal(f"{path} is not a worktree of this repository (SKILL.md, When the script refuses).")
    elif git("-C", path, "status", "--porcelain"):
        raise Refusal(f"The baseline worktree {path} has changes (SKILL.md, When the script refuses).")
    else:
        git("-C", path, "checkout", "--quiet", "--detach", state["target"])
    if not vp(state, "baseline: install", "i", cwd=path)[0]:
        raise Refusal(f"vp i failed in the baseline worktree {path}.")
    return path


def split_failures(state, failed):
    """(fork regressions, baseline failures) as sorted "path::title" lists.

    Runs the failed test files on the sync target, pure upstream, in the baseline worktree, once
    per file and target. A test that fails there too is upstream's own failure; one that passes
    there, or that upstream does not have, is a fork regression.
    """
    if not failed:
        return [], []
    runs = state.get("baseline_runs")
    if not runs or runs["target"] != state["target"]:
        runs = state["baseline_runs"] = {"target": state["target"], "files": {}}
    todo = sorted(path for path in failed if path not in runs["files"])
    if todo:
        root = baseline_worktree(state)
        present = [path for path in todo if os.path.exists(os.path.join(root, path))]
        upstream = vitest(state, "baseline: test", present, "baseline", cwd=root)[2] if present else {}
        for path in todo:
            runs["files"][path] = sorted(upstream.get(path, ()))
        save_state(state)
    regressions, baseline = [], []
    for path, titles in sorted(failed.items()):
        for title in sorted(titles):
            (baseline if title in runs["files"][path] else regressions).append(f"{path}::{title}")
    return regressions, baseline


def step_blockers(steps, failed, unmatched=(), errors=False):
    """What blocks besides fork regressions. A failed test step passes only when its failed tests
    can all be read and all fail upstream too; any other failed step, or a timeout, blocks."""
    blockers = [f"{outcome}  {name}" for outcome, name in steps if outcome == "TIMEOUT" or not name.startswith("test (")]
    blockers += [f"FAIL line names no single test file: {name}" for name in unmatched]
    if errors:
        blockers.append("vitest reported errors outside any test; see its output")
    if any(name.startswith("test (") for _, name in steps) and not failed:
        blockers.append("a test step failed without naming a failed test; see its output")
    return blockers


def baseline_failures(state):
    """The baseline failures check and verify recorded for the current HEAD."""
    return sorted(set().union(*state.get("baseline_failures", {}).values()))


def print_failures(state, regressions, baseline):
    target = state["target"][:10]
    if regressions:
        print(f"\nFork regressions: fail here, pass on (or are missing from) upstream {target}")
        for key in regressions:
            print(f"  {key}")
    if baseline:
        print(f"\nBaseline failures: fail on upstream {target} too; upstream's own, leave them as they are")
        for key in baseline:
            print(f"  {key}")


def sibling_tests(files):
    """Tests beside each file, matched by name without case, so a measured JSON value such as
    agentContextBudget.json finds AgentContextBudget.test.ts."""
    tests = {path for path in files if TEST.search(path) and os.path.exists(path)}
    for path in files:
        if not (CODE.search(path) or path.endswith(".json")) or TEST.search(path):
            continue
        directory, name = os.path.split(path)
        prefix = os.path.splitext(name)[0].lower() + "."
        if not os.path.isdir(directory or "."):
            continue
        for entry in os.listdir(directory or "."):
            if entry.lower().startswith(prefix) and TEST.search(entry):
                tests.add(os.path.join(directory, entry))
    return sorted(tests)


def upstream_tests(state):
    """Test files upstream added or changed in this sync that still exist here."""
    changed = lines(git("diff", "--name-only", "--no-renames", "--diff-filter=AM", state["base"], state["target"]))
    return [path for path in changed if TEST.search(path) and os.path.exists(path)]


def fork_files(state):
    """Files the fork changes against the sync target, what check:changed compares."""
    return lines(git("diff", "--name-only", "--no-renames", state["target"], "HEAD"))


def check_changed_tests(files):
    """The test files check:changed selects for these files (scripts/check-changed.ts): changed tests
    and the tests beside changed code, matched by exact name. Missing a file here only runs it twice."""
    present = [path for path in files if CODE.search(path) and os.path.exists(path)]
    tests = {path for path in present if TEST.search(path)}
    for path in present:
        directory, name = os.path.split(path)
        prefix = CODE.sub("", name) + "."
        for entry in os.listdir(directory or "."):
            if entry.startswith(prefix) and TEST.search(entry):
                tests.add(os.path.join(directory, entry))
    return tests


def resolve_test_path(name, selected, tracked):
    """The one repo path a project-relative vitest path names, preferring the files check:changed ran."""
    for candidates in (selected, tracked):
        paths = [path for path in candidates if path == name or path.endswith("/" + name)]
        if paths:
            return paths[0] if len(paths) == 1 else None
    return None


def check_changed_failures(output, selected, tracked):
    """Reads a check:changed run: ({repo path: failed test titles}, failed steps, unresolved FAIL paths).

    vitest prints test paths relative to their project's root, so each is matched to a repo path.
    Its FAIL lines join suite and test titles with " > ", as failed_tests does.
    """
    failed, unmatched, steps, in_summary = {}, set(), [], False
    for line in ANSI.sub("", output).split("\n"):
        if line.startswith("check:changed summary"):
            in_summary = True
            continue
        step = STEP_RESULT.match(line) if in_summary else None
        if step and step.group(1) != "pass":
            steps.append((step.group(1), step.group(2)))
        match = VITEST_FAIL.match(line)
        if not match or in_summary:
            continue
        name, title = match.groups()
        path = resolve_test_path(name, selected, tracked)
        if path is None:
            unmatched.add(name)
        else:
            failed.setdefault(path, set()).add(title or FILE_FAILED)
    return failed, steps, sorted(unmatched)


def test_blocks(text):
    """{title: text up to the next test title}, whitespace-collapsed; the first of equal titles wins."""
    matches = list(TEST_TITLE.finditer(text))
    blocks = {}
    for match, following in zip(matches, matches[1:] + [None]):
        block = text[match.start() : following.start() if following else len(text)]
        blocks.setdefault(" ".join(match.group(2).split()), " ".join(block.split()))
    return blocks


def read_blobs(specs):
    """Contents of rev:path specs from one git process; None where the path is missing."""
    result = subprocess.run(
        ["git", "cat-file", "--batch"], input="\n".join(specs).encode() + b"\n", capture_output=True
    )
    if result.returncode != 0:
        raise Refusal(f"git cat-file failed:\n{result.stderr.decode().strip()}")
    out, index, contents = result.stdout, 0, []
    for _ in specs:
        end = out.index(b"\n", index)
        header = out[index:end].split()
        index = end + 1
        if header[-1] == b"missing":
            contents.append(None)
            continue
        size = int(header[2])
        contents.append(out[index : index + size].decode("utf-8", "replace"))
        index += size + 1
    return contents


def title_findings(blocks, accepted):
    """Test titles the sync must restore, drop or decide on; returns [(path::title, reason)].

    blocks maps a test file to its test_blocks at (base, target, old fork, head). A test both
    sides kept, or one side added, must stay; one either side deleted must be gone. A test
    upstream deleted after the fork changed it needs a recorded decision either way.
    """
    in_head_anywhere = set().union(*(head.keys() for *_, head in blocks.values()))
    findings = []
    for path, (base, target, fork, head) in sorted(blocks.items()):
        for title in sorted(base.keys() | target.keys() | fork.keys()):
            key = f"{path}::{title}"
            if key in accepted:
                continue
            if title not in base or (title in target and title in fork):
                # A file upstream moved carries the title to another path.
                if title not in head and title not in in_head_anywhere:
                    side = "upstream" if title not in fork else "fork" if title not in target else "both"
                    findings.append((key, f"lost, added or kept by {side}"))
            elif title in fork and fork[title] != base[title]:
                outcome = "kept" if title in head else "dropped"
                findings.append((key, f"decide, upstream deleted it after the fork changed it ({outcome})"))
            elif title in head:
                findings.append((key, f"kept, deleted by {'fork' if title in target else 'upstream'}"))
    return findings


def title_guard(state):
    """Prints test titles the sync lost or kept against both sides; returns whether none are left."""
    revs = (state["base"], state["target"], state["old"], "HEAD")
    pairs = ((revs[0], revs[1]), (revs[0], revs[2]), (revs[1], revs[3]))
    paths = sorted(
        {
            path
            for left, right in pairs
            for path in lines(git("diff", "--name-only", "--no-renames", left, right))
            if TEST.search(path)
        }
    )
    blobs = read_blobs([f"{rev}:{path}" for path in paths for rev in revs])
    blocks = {
        path: [test_blocks(blob or "") for blob in blobs[index * 4 : index * 4 + 4]]
        for index, path in enumerate(paths)
    }
    findings = title_findings(blocks, set(state.get("accepted_tests", [])))
    print(f"\nTest titles in {len(paths)} changed test files")
    for key, reason in findings:
        print(f"  {reason}: {key}")
    for key in state.get("accepted_tests", []):
        print(f"  accepted: {key}")
    if findings:
        print('Restore or drop each one; record decisions and exceptions: check --accept "<path>::<title>"')
    return not findings


def affected_packages(files):
    with tempfile.NamedTemporaryFile("w", suffix=".txt") as paths:
        paths.write("\n".join(files) + "\n")
        paths.flush()
        result = subprocess.run(
            ["node", ".github/scripts/ci-changes.cjs", "--paths", paths.name],
            capture_output=True,
            text=True,
        )
    if result.returncode != 0:
        raise Refusal(f"ci-changes.cjs failed:\n{result.stderr.strip()}")
    line = next(line for line in result.stderr.split("\n") if line.startswith("Affected packages: "))
    names = line.removeprefix("Affected packages: ")
    return [] if names == "none" else names.split(", ")


def check(args):
    """The fast gate before the broad run: test titles, typecheck, and the tests at the conflicts."""
    state = load_state()
    require_clean()
    os.chdir(state["worktree"])
    head = require_rebased_head(state)
    if args.accept:
        state["accepted_tests"] = sorted(set(state.get("accepted_tests", [])) | set(args.accept))
        save_state(state)
    files = state["conflicted"]
    print("Files that had a conflict:" if files else "No file had a conflict.")
    for path in files:
        print(f"  {path}")
    fixes = lines(git("diff", "--name-only", "--no-renames", state["rebased"], head))
    if fixes:
        print("Files changed after the rebase:")
        for path in fixes:
            print(f"  {path}")

    timer = Timer(state, "check: test titles")
    with timer:
        titles_ok = title_guard(state)
    results = {"test titles": (titles_ok, timer.seconds)}
    results["install"] = vp(state, "check: install", "i")
    results["i18n"] = vp(state, "check: i18n", "run", "i18n:check")
    # The packages check:changed typechecks; with --cache its own typecheck then replays this one.
    changed = fork_files(state)
    packages = affected_packages(changed) if changed else []
    typing = []
    if packages:
        filters = [arg for name in packages for arg in ("--filter", name)]
        log = os.path.join(state_dir(), "reports", "typecheck.log")
        result = vp(state, "check: typecheck", "run", "--cache", "--parallel", *filters, "typecheck", log=log)
        results[f"typecheck ({len(packages)} packages)"] = result
        if not result[0]:
            with open(log, encoding="utf-8") as file:
                typing = type_errors(file.read())
    tests = sibling_tests(sorted(set(files) | set(fixes)))
    node_tests = [path for path in tests if path.startswith(".github/scripts/")]
    vitest_tests = [path for path in tests if path not in node_tests]
    regressions, baseline = [], []
    if vitest_tests:
        ok, seconds, failed, errors = vitest(state, "check: test", vitest_tests, "check")
        regressions, baseline = split_failures(state, failed)
        only_baseline = bool(failed) and not regressions and not errors
        results[f"test ({len(vitest_tests)} files)"] = (ok or only_baseline, seconds)
    if node_tests:
        results[f"node --test ({len(node_tests)} files)"] = vp(
            state, "check: node test", "exec", "node", "--test", *node_tests
        )

    print_failures(state, regressions, baseline)
    if typing:
        print("\nType errors")
        for line in typing:
            print(f"  {line}")
    print("\ncheck summary")
    for name, (ok, seconds) in results.items():
        print(f"  {'pass' if ok else 'FAIL'}  {name}  {seconds}s")
    if baseline and not regressions:
        print(f"  {len(baseline)} baseline failures, listed above, do not block")
    if not all(ok for ok, _ in results.values()):
        return 1
    if git("rev-parse", "HEAD") != head:
        raise Refusal("HEAD moved while check ran. Run sync.py check again.")
    state["checked"] = head
    state["baseline_failures"] = {"check": baseline}
    save_state(state)
    print(f"Checked {head[:10]}. Next: sync.py verify")
    return 0


def require_rebased_head(state):
    """HEAD, which must be the finished rebase or fixes committed on top of it."""
    head = git("rev-parse", "HEAD")
    if not state["rebased"] or not is_ancestor(state["rebased"], head):
        raise Refusal("HEAD is not the finished rebase of this sync. Finish it with continue first.")
    return head


def verify(_args):
    """The broad run, once per commit: upstream's changed tests, then check:changed against the target."""
    state = load_state()
    require_clean()
    os.chdir(state["worktree"])
    head = require_rebased_head(state)
    if state["verified"] == head:
        print(f"verify already passed on {head[:10]}; the broad run does not repeat on the same commit.")
        return 0
    if state.get("checked") != head:
        raise Refusal("check has not passed on the current HEAD. Run sync.py check first.")
    if not vp(state, "verify: install", "i")[0]:
        return 1

    summary, regressions, baseline, blockers = [], [], [], []

    def judge(name, ok, failed, steps, unmatched=(), errors=False):
        found = split_failures(state, failed)
        regressions.extend(found[0])
        baseline.extend(found[1])
        blockers.extend(step_blockers(steps, failed, unmatched, errors))
        summary.append(f"  {'pass' if ok else 'FAIL'}  {name}")

    selected = check_changed_tests(fork_files(state))
    # Upstream's changed tests that check:changed does not select run first: they caught the last
    # syncs' fork regressions, and a regression there skips the longer check:changed.
    extra = sorted(set(upstream_tests(state)) - selected)
    if extra:
        ok, _, failed, errors = vitest(state, "verify: upstream tests", extra, "upstream-tests")
        steps = [] if ok else [("FAIL", f"test (upstream's {len(extra)} files)")]
        judge(f"upstream's changed tests beyond check:changed ({len(extra)} files)", ok, failed, steps, (), errors)
    if regressions or blockers:
        summary.append("  skipped  check:changed: fix the fork regressions first")
    else:
        log = os.path.join(state_dir(), "reports", "check-changed.log")
        ok = vp(state, "verify: check:changed", "run", "check:changed", state["target"], log=log)[0]
        with open(log, encoding="utf-8") as file:
            output = file.read()
        failed, steps, unmatched = check_changed_failures(output, sorted(selected), lines(git("ls-files")))
        if not ok and not steps:
            steps = [("FAIL", "check:changed, without a summary")]
        judge(f"check:changed against {state['target'][:10]}", ok, failed, steps, unmatched, unhandled_errors(output))

    print_failures(state, regressions, baseline)
    print(f"\nverify summary for {head[:10]}")
    print("\n".join(summary))
    for blocker in blockers:
        print(f"  blocks: {blocker}")
    print(f"  {len(regressions)} fork regressions, {len(baseline)} baseline failures")
    state["baseline_failures"] = {**state.get("baseline_failures", {}), "verify": baseline}
    save_state(state)
    if regressions or blockers:
        return 1
    require_clean()
    if git("rev-parse", "HEAD") != head:
        raise Refusal("HEAD moved while verify ran. Run sync.py check and verify again.")
    state["verified"] = head
    save_state(state)
    print(f"\nVerified {head[:10]}. Next: sync.py push")
    return 0


def push(_args):
    state = load_state()
    require_clean()
    head = require_rebased_head(state)
    if state["verified"] != head:
        raise Refusal("verify has not passed on the current HEAD. Run sync.py verify first.")
    lease = state.get("lease", state["old"])
    git("push", "origin", f"{lease}:refs/tags/{state['tag']}")
    print(f"Pushed backup tag {state['tag']}")
    git("push", f"--force-with-lease=refs/heads/t3bot:{lease}", "origin", f"{head}:refs/heads/t3bot")
    state["pushed"] = True
    save_state(state)
    record = {
        "date": state["started_at"][:10],
        "target": state["target"],
        "conflicted": state["conflicted"],
        "baseline_failures": baseline_failures(state),
    }
    with open(os.path.join(state_dir(), "history.jsonl"), "a", encoding="utf-8") as file:
        file.write(json.dumps(record) + "\n")
    print(f"Replaced t3bot: {lease[:10]} -> {head[:10]}")
    stale = stale_branches()
    print("Local branches on an old t3bot:" if stale else "No local branch is on an old t3bot.")
    for name, tag in stale.items():
        print(f"  git rebase --onto {FORK} {tag} {name}")
    return 0


def stale_branches():
    """{branch: newest backup tag it builds on} for local branches with own commits on an old t3bot."""
    stale = {}
    for tag in lines(git("tag", "--list", f"{TAG_PREFIX}*", "--sort=-creatordate")):
        for name in lines(git("for-each-ref", "--format=%(refname:short)", "--contains", tag, "refs/heads")):
            if name in stale or name == "t3bot" or is_ancestor(name, tag) or is_ancestor(FORK, name):
                continue
            stale[name] = tag
    return stale


def status(_args):
    if not os.path.exists(state_path()):
        print("No sync recorded.")
        return 0
    with open(state_path(), encoding="utf-8") as file:
        state = json.load(file)
    keys = ("worktree", "started_at", "old", "lease", "base", "target", "folded", "tag", "checked", "verified", "pushed")
    for key in keys:
        print(f"{key:>10}: {state.get(key)}")
    print(f"{'conflicted':>10}: {len(state['conflicted'])} files")
    for path in state["conflicted"]:
        print(f"            {path}")
    baseline = baseline_failures(state)
    print(f"  baseline: {len(baseline)} tests also fail on upstream {state['target'][:10]}")
    for key in baseline:
        print(f"            {key}")
    print("   timings:")
    for step, seconds, *ended in state["timings"]:
        print(f"            {step}: {seconds}s" + (f"  (ended {ended[0]})" if ended else ""))
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    start_parser = commands.add_parser("start", help="fetch, back up, fold and rebase onto upstream")
    start_parser.add_argument("--onto", help=f"upstream commit to rebase onto (default {UPSTREAM})")
    start_parser.add_argument(
        "--from-head",
        action="store_true",
        help=f"fold HEAD ({FORK} plus local commits on top) instead of {FORK}",
    )
    start_parser.set_defaults(run=start)
    check_parser = commands.add_parser("check", help="test titles and fast checks for the conflicted files")
    check_parser.add_argument(
        "--accept",
        action="append",
        metavar="PATH::TITLE",
        help="record a deliberate test title difference the title check should pass",
    )
    check_parser.set_defaults(run=check)
    for name, run, text in [
        ("continue", continue_, "continue the rebase after resolving conflicts"),
        ("verify", verify, "vp run check:changed on the final commit"),
        ("push", push, "push the backup tag and replace t3bot"),
        ("status", status, "print the recorded sync state"),
    ]:
        commands.add_parser(name, help=text).set_defaults(run=run)
    driver = commands.add_parser("merge-json", help="git merge driver for translation catalogs")
    for name in ("base", "ours", "theirs"):
        driver.add_argument(name)
    for name in ("base_label", "ours_label", "theirs_label"):
        driver.add_argument(name, nargs="?", default=name.removesuffix("_label"))
    driver.set_defaults(run=merge_json_command)

    args = parser.parse_args()
    # Keeps this script's lines in order with the output of the git and vp children.
    sys.stdout.reconfigure(line_buffering=True)
    try:
        return args.run(args)
    except Refusal as refusal:
        print(f"sync: {refusal}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
