import json
import os
import subprocess
import tempfile
import unittest

from sync import (
    FILE_FAILED,
    Refusal,
    assign_chunks,
    check_changed_failures,
    failed_tests,
    fold,
    fork_layout,
    git,
    merge_catalogs,
    merged_order,
    parse_catalog,
    test_blocks,
    title_findings,
    tree_of,
    type_errors,
)

BASE = """{
  "a": "A",
  "b": ["Hello ", ["name"]],
  "c": "C"
}
"""


class AssignChunksTest(unittest.TestCase):
    def test_owned_paths_stay_with_their_chunk_and_new_paths_follow_the_rules(self):
        groups, new_paths = assign_chunks(
            ["apps/web/src/a.ts", "apps/server/src/bots/New.ts", "apps/server/src/ws.ts", "README.md"],
            {"apps/web/src/a.ts": 3},
        )
        self.assertEqual(groups[3], ["apps/web/src/a.ts"])
        self.assertEqual(groups[5], ["apps/server/src/bots/New.ts"])
        self.assertEqual(groups[6], ["apps/server/src/ws.ts"])
        self.assertEqual(groups[1], ["README.md"])
        self.assertEqual(len(new_paths), 3)


class FoldTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(scratch.name)
        subprocess.run(["git", "init", "--quiet"], check=True)
        for key, value in [("user.name", "Sync"), ("user.email", "sync@example.com"), ("commit.gpgsign", "false")]:
            git("config", key, value)

    def commit(self, subject, path, text):
        with open(path, "w", encoding="utf-8") as file:
            file.write(text)
        git("add", path)
        git("commit", "--quiet", "-m", subject)
        return git("rev-parse", "HEAD")

    def fork(self):
        base = self.commit("upstream", "config.ts", "name\n")
        for chunk in range(1, 11):
            self.commit(f"feat(fork): {chunk}/10 area", f"chunk{chunk}.ts", f"{chunk}\n")
        self.commit("feat(fork): F3 Code branding", "config.ts", "brand\n")
        return base

    def test_a_later_change_to_branding_lines_folds_after_moving_it_into_branding(self):
        base = self.fork()
        self.commit("chore: format", "config.ts", "brand formatted\n")
        with self.assertRaisesRegex(Refusal, "start --from-head"):
            fold(base, "HEAD", *fork_layout(base, "HEAD"))

        self.commit("chore(fork): take the formatting out of the chunks", "config.ts", "brand\n")
        head = self.commit("chore(fork): F3 Code formatting", "config.ts", "brand formatted\n")
        folded = fold(base, head, *fork_layout(base, head))
        self.assertEqual(tree_of(folded), tree_of(head))
        self.assertEqual(git("show", f"{folded}^:config.ts"), "name")


def tests(*bodies):
    return "".join(f'it("{title}", () => {{ {body} }});\n' for title, body in bodies)


class TitleFindingsTest(unittest.TestCase):
    def findings(self, base, target, fork, head, accepted=(), elsewhere=""):
        blocks = {"a.test.ts": [test_blocks(text) for text in (base, target, fork, head)]}
        if elsewhere:
            blocks["b.test.ts"] = [{}, test_blocks(elsewhere), {}, test_blocks(elsewhere)]
        return title_findings(blocks, set(accepted))

    def test_a_test_either_side_added_must_stay(self):
        shared = ("shared", "a()")
        fork = tests(shared, ("fork only", "f()"))
        self.assertEqual(
            self.findings(tests(shared), tests(shared, ("upstream only", "u()")), fork, tests(shared)),
            [
                ("a.test.ts::fork only", "lost, added or kept by fork"),
                ("a.test.ts::upstream only", "lost, added or kept by upstream"),
            ],
        )
        # Upstream moved the file; the rebase carried the fork's test along.
        self.assertEqual(self.findings(tests(shared), "", fork, "", elsewhere=fork), [])

    def test_a_test_upstream_deleted_and_the_fork_left_alone_must_go(self):
        base = tests(("old", "a()"), ("kept", "b()"))
        upstream = tests(("kept", "b()"))
        self.assertEqual(self.findings(base, upstream, base, upstream), [])
        kept = self.findings(base, upstream, base, base)
        self.assertEqual(kept, [("a.test.ts::old", "kept, deleted by upstream")])

    def test_a_test_upstream_deleted_after_the_fork_changed_it_needs_a_decision(self):
        base = tests(("old", "a()"))
        fork = tests(("old", "a(fork)"))
        for head, outcome in ((fork, "kept"), ("", "dropped")):
            self.assertEqual(
                self.findings(base, "", fork, head),
                [("a.test.ts::old", f"decide, upstream deleted it after the fork changed it ({outcome})")],
            )
            self.assertEqual(self.findings(base, "", fork, head, accepted=["a.test.ts::old"]), [])


class CatalogMergeTest(unittest.TestCase):
    def test_parse_keeps_each_entry_as_formatted(self):
        text = '{\n  "a": [\n    "long",\n    ["name"]\n  ],\n  "b": "B"\n}\n'
        entries = parse_catalog(text)
        self.assertEqual(entries["a"], (["long", ["name"]], '"a": [\n    "long",\n    ["name"]\n  ]'))
        self.assertEqual(merge_catalogs(text, text, text), (text, False))

    def test_keys_added_on_each_side_keep_their_neighbours(self):
        self.assertEqual(merged_order(["a", "x", "b", "c"], ["a", "b", "y", "c", "z"]), ["a", "x", "b", "y", "c", "z"])
        self.assertEqual(merged_order(["a"], ["y", "a"]), ["y", "a"])

    def test_changes_on_different_keys_merge(self):
        ours = BASE.replace('"A"', '"A2"').replace('  "c": "C"\n', '  "c": "C",\n  "d": "D"\n')
        theirs = BASE.replace('  "b": ["Hello ", ["name"]],\n', "")
        self.assertEqual(merge_catalogs(BASE, ours, theirs), ('{\n  "a": "A2",\n  "c": "C",\n  "d": "D"\n}\n', False))

    def test_the_same_change_on_both_sides_merges(self):
        both = BASE.replace('"C"', '"C2"')
        self.assertEqual(merge_catalogs(BASE, both, both), (both, False))

    def test_different_changes_to_one_key_conflict(self):
        ours = BASE.replace('"A"', '"ours"')
        theirs = BASE.replace('"A"', '"theirs"')
        text, conflicted = merge_catalogs(BASE, ours, theirs, "HEAD", "fork")
        self.assertTrue(conflicted)
        self.assertEqual(
            text.split("\n")[:6],
            ["{", "<<<<<<< HEAD", '  "a": "ours",', "=======", '  "a": "theirs",', ">>>>>>> fork"],
        )

    def test_a_change_against_a_deletion_conflicts(self):
        ours = BASE.replace('"C"', '"C2"')
        theirs = BASE.replace(',\n  "c": "C"', "")
        text, conflicted = merge_catalogs(BASE, ours, theirs)
        self.assertTrue(conflicted)
        self.assertTrue(text.endswith('<<<<<<< ours\n  "c": "C2"\n=======\n>>>>>>> theirs\n}\n'))

    def test_a_file_added_on_both_sides_merges_against_an_empty_base(self):
        text, conflicted = merge_catalogs("", '{\n  "a": "A"\n}\n', '{\n  "b": "B"\n}\n')
        self.assertFalse(conflicted)
        self.assertEqual(parse_catalog(text).keys(), {"a", "b"})


CHECK_CHANGED_OUTPUT = """\
 ❯ |t3| src/orchestration-v2/ThreadStop.test.ts (54 tests | 1 failed) 7731ms
   × Stop settles a delegated row 132ms
stderr | src/orchestration-v2/ThreadStop.test.ts > Stop settles a delegated row
 FAIL  |@t3tools/web (browser) (chromium)| src/components/ChatView.browser.test.tsx > a comment [draft] survives
 FAIL  |t3| src/orchestration-v2/ThreadStop.test.ts > Stop > settles a delegated row
 FAIL  |t3| src/vcs/Broken.test.ts [ src/vcs/Broken.test.ts ]
 FAIL  |t3| src/Other.test.ts > ambiguous

check:changed summary
  pass  lint  7.3s
  FAIL  test (314 files)  616.5s
  TIMEOUT  react compiler (211 files)  900.0s
"""


class FailureReadingTest(unittest.TestCase):
    def test_check_changed_output_names_failed_tests_and_steps(self):
        tracked = [
            "apps/web/src/components/ChatView.browser.test.tsx",
            "apps/server/src/orchestration-v2/ThreadStop.test.ts",
            "apps/server/src/vcs/Broken.test.ts",
            "apps/server/src/Other.test.ts",
            "apps/mobile/src/Other.test.ts",
        ]
        failed, steps, unmatched = check_changed_failures(
            "\x1b[31m" + CHECK_CHANGED_OUTPUT, tracked[:3], tracked
        )
        self.assertEqual(
            failed,
            {
                "apps/web/src/components/ChatView.browser.test.tsx": {"a comment [draft] survives"},
                "apps/server/src/orchestration-v2/ThreadStop.test.ts": {"Stop > settles a delegated row"},
                "apps/server/src/vcs/Broken.test.ts": {FILE_FAILED},
            },
        )
        self.assertEqual(steps, [("FAIL", "test (314 files)"), ("TIMEOUT", "react compiler (211 files)")])
        self.assertEqual(unmatched, ["src/Other.test.ts"])

    def test_typecheck_output_keeps_each_error_line_once(self):
        error = "src/a.ts:1:2 - error TS2375: Type 'A' is not assignable."
        output = f"src/a.ts:1:2 - suggestion TS377141: Add a brand.\n{error}\n\x1b[31m{error}\x1b[0m\n1 const a\n"
        self.assertEqual(type_errors(output), [error])

    def test_a_json_report_names_failed_tests_and_files_that_failed_to_load(self):
        with tempfile.TemporaryDirectory() as root:
            report = os.path.join(root, "report.json")
            test = lambda title, status, *ancestors: {"ancestorTitles": list(ancestors), "title": title, "status": status}
            results = [
                {"name": f"{root}/a.test.ts", "status": "failed", "assertionResults": [test("x", "failed", "Suite"), test("y", "passed")]},
                {"name": f"{root}/b.test.ts", "status": "failed", "assertionResults": []},
                {"name": f"{root}/c.test.ts", "status": "passed", "assertionResults": [test("z", "passed")]},
            ]
            with open(report, "w", encoding="utf-8") as file:
                json.dump({"testResults": results}, file)
            self.assertEqual(failed_tests(report, root), {"a.test.ts": {"Suite > x"}, "b.test.ts": {FILE_FAILED}})


if __name__ == "__main__":
    unittest.main()
