import unittest

from sync import assign_chunks, merge_catalogs, merged_order, parse_catalog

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


if __name__ == "__main__":
    unittest.main()
