import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest

SPEC = importlib.util.spec_from_file_location(
    "census", Path(__file__).with_name("registered-worktree-census.py")
)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def git(repo, *args, input=None):
    return subprocess.run(["git", "-C", str(repo), *args], input=input,
                          text=True, capture_output=True, check=True).stdout


class CensusBehavior(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="aglit-census-test-")
        self.base = Path(self.temp.name).resolve()
        self.repo = self.base / "repo"
        self.repo.mkdir()
        git(self.repo, "init", "-q")
        git(self.repo, "config", "user.name", "Census fixture")
        git(self.repo, "config", "user.email", "fixture@example.invalid")
        (self.repo / "source.txt").write_text("source")
        (self.repo / "docs/remote-access").mkdir(parents=True)
        (self.repo / "docs/remote-access/capture.png").write_bytes(b"fixture")
        git(self.repo, "add", ".")
        git(self.repo, "commit", "-qm", "fixture")
        self.tree = self.base / "tree with spaces"
        git(self.repo, "worktree", "add", "-qb", "task", str(self.tree))

    def tearDown(self):
        self.temp.cleanup()

    def row(self, result, path):
        return next(r for r in result["worktrees"] if r["worktree"] == str(path))

    def test_full_checkout_with_unset_flag_is_measured_and_preserved(self):
        result = MODULE.census(self.repo)
        row = self.row(result, self.tree)
        self.assertEqual(result["registeredCount"], 2)
        self.assertEqual(result["representedCount"], 2)
        self.assertEqual(row["sparseStatus"], "full-checkout")
        self.assertIn("docs/remote-access", row["mediaRootsPresent"])
        self.assertEqual(row["ownerStatus"], "unknown")
        self.assertEqual(row["disposition"], "preserve")
        self.assertTrue((self.tree / "docs/remote-access/capture.png").exists())

    def test_inherited_flag_without_checkout_rules_is_not_verified(self):
        git(self.repo, "config", "core.sparseCheckout", "true")
        row = self.row(MODULE.census(self.repo), self.tree)
        self.assertTrue(row["sparseEnabled"])
        self.assertFalse(row["actualRulesPresent"])
        self.assertEqual(row["sparseStatus"], "enabled-without-rules")

    def test_real_explicit_exclusions_require_absent_media(self):
        git(self.tree, "sparse-checkout", "init", "--no-cone")
        patterns = "/source.txt\n" + "".join("!/" + p + "/\n" for p in MODULE.MEDIA_ROOTS)
        git(self.tree, "sparse-checkout", "set", "--no-cone", "--stdin", input=patterns)
        row = self.row(MODULE.census(self.repo), self.tree)
        self.assertEqual(row["sparseStatus"], "explicit-exclusions-and-absent-media")
        self.assertEqual(row["mediaRootsPresent"], [])
        self.assertEqual(len(row["explicitMediaExclusions"]), 4)
        (self.tree / "docs/remote-access").mkdir(parents=True)
        (self.tree / "docs/remote-access/untracked.png").write_bytes(b"protected")
        row = self.row(MODULE.census(self.repo), self.tree)
        self.assertEqual(row["sparseStatus"], "media-materialized")
        self.assertEqual(row["disposition"], "preserve")

    def test_missing_registered_path_remains_in_census(self):
        self.tree.rename(self.base / "moved")
        result = MODULE.census(self.repo)
        self.assertEqual(result["representedCount"], result["registeredCount"])
        self.assertEqual(self.row(result, self.tree)["inspection"], "missing-path")
        self.assertTrue(result["registrationComplete"])
        self.assertFalse(result["metadataComplete"])

    def test_budget_exhaustion_keeps_all_unknown_rows(self):
        result = MODULE.census(self.repo, 0.000000001)
        self.assertEqual(result["registeredCount"], result["representedCount"])
        self.assertTrue(result["registrationComplete"])
        self.assertFalse(result["metadataComplete"])
        self.assertTrue(all(r["disposition"] == "preserve" for r in result["worktrees"]))
        self.assertTrue(any(r["inspection"] == "budget-exhausted" for r in result["worktrees"]))

    def test_invalid_budget_and_oversized_rules_cannot_be_verified(self):
        with self.assertRaises(ValueError):
            MODULE.census(self.repo, -1)
        git_dir = Path(git(self.tree, "rev-parse", "--absolute-git-dir").strip())
        (git_dir / "info").mkdir(exist_ok=True)
        (git_dir / "info/sparse-checkout").write_text("x" * (MODULE.MAX_METADATA_BYTES + 1))
        row = self.row(MODULE.census(self.repo), self.tree)
        self.assertEqual(row["inspection"], "unknown")
        self.assertEqual(row["disposition"], "preserve")


if __name__ == "__main__":
    unittest.main()
