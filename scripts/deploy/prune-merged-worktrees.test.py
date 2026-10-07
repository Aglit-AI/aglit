import importlib.util
import os
import time
from pathlib import Path
import subprocess
import tempfile
import unittest


MODULE_PATH = Path(__file__).with_name("prune-merged-worktrees.py")
SPEC = importlib.util.spec_from_file_location("prune_merged_worktrees", MODULE_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def git(path, *args):
    return subprocess.run(["git", "-C", str(path), *args], capture_output=True,
                          text=True, check=True).stdout.strip()


class PruneMergedWorktreesTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.repo = self.base / "repo"
        self.repo.mkdir()
        git(self.repo, "init", "-q", "-b", "master")
        git(self.repo, "config", "user.email", "test@example.com")
        git(self.repo, "config", "user.name", "Test")
        (self.repo / ".gitignore").write_text("node_modules/\n.env\n")
        git(self.repo, "add", ".gitignore")
        git(self.repo, "commit", "-qm", "init")
        self.worktree = self.base / "trees" / "feature"
        self.worktree.parent.mkdir()
        git(self.repo, "worktree", "add", "-q", "-b", "feature", str(self.worktree))

    def inspect(self):
        entry = next(e for e in MODULE.worktrees(self.repo)
                     if e["worktree"] == str(self.worktree))
        return MODULE.inspect(self.repo, self.worktree, entry,
                              allowed_roots=(self.worktree.parent,),
                              min_age_seconds=0, refs="")

    def test_merged_clean_worktree_with_rebuildable_cache_is_eligible(self):
        (self.worktree / "node_modules").mkdir()
        (self.worktree / "node_modules" / "cache").write_text("rebuildable")
        self.assertEqual(self.inspect()["action"], "would-remove")

    def test_nested_rebuildable_outputs_are_allowed_but_secrets_are_not(self):
        self.assertTrue(MODULE.disposable_ignored(
            "packages/default-workspace/src/tools/custom_web_example/shared/generated/"))
        self.assertTrue(MODULE.disposable_ignored(
            "packages/desktop-app/native/camera-capture-helper/.build/release/"))
        self.assertTrue(MODULE.disposable_ignored(
            "packages/desktop-app/tsconfig.tsbuildinfo"))
        self.assertTrue(MODULE.disposable_ignored(
            "packages/desktop-app/api/node_modules/"))
        self.assertFalse(MODULE.disposable_ignored(
            "packages/desktop-app/api/secrets/node_modules/"))
        self.assertFalse(MODULE.disposable_ignored(
            "packages/managed-devices/secrets/"))
        self.assertFalse(MODULE.disposable_ignored(".env.production"))

    def test_ignored_environment_file_is_protected(self):
        (self.worktree / ".env").write_text("important")
        result = self.inspect()
        self.assertEqual(result["reason"], "protected-ignored-content")

    def test_unmerged_commit_and_dirty_file_are_protected(self):
        (self.worktree / "change").write_text("work")
        git(self.worktree, "add", "change")
        git(self.worktree, "commit", "-qm", "work")
        self.assertEqual(self.inspect()["reason"], "unmerged-commit")
        git(self.repo, "merge", "-q", "--ff-only", "feature")
        (self.worktree / "change").write_text("more work")
        self.assertEqual(self.inspect()["reason"], "dirty-or-untracked")

    def test_live_worktree_is_protected(self):
        entry = next(e for e in MODULE.worktrees(self.repo)
                     if e["worktree"] == str(self.worktree))
        result = MODULE.inspect(self.repo, self.worktree, entry,
                                allowed_roots=(self.worktree.parent,),
                                min_age_seconds=0, refs=str(self.worktree) + "/file")
        self.assertEqual(result["reason"], "live-process-or-open-file")

    def test_second_allowed_root_is_eligible(self):
        entry = next(e for e in MODULE.worktrees(self.repo)
                     if e["worktree"] == str(self.worktree))
        result = MODULE.inspect(self.repo, self.worktree, entry,
                                allowed_roots=(self.base / "other", self.worktree.parent),
                                min_age_seconds=0, refs="")
        self.assertEqual(result["action"], "would-remove")

    def test_status_index_refresh_does_not_reset_checkout_age(self):
        git_dir = Path(git(self.worktree, "rev-parse", "--absolute-git-dir"))
        old = time.time() - 7200
        for p in [self.worktree, self.worktree / ".git", git_dir / "HEAD", git_dir / "logs" / "HEAD"]:
            os.utime(p, (old, old))
        os.utime(git_dir / "index", None)
        entry = next(e for e in MODULE.worktrees(self.repo)
                     if e["worktree"] == str(self.worktree))
        result = MODULE.inspect(self.repo, self.worktree, entry,
                                allowed_roots=(self.worktree.parent,),
                                min_age_seconds=3600, refs="")
        self.assertEqual(result["action"], "would-remove")

    def test_recent_checkout_head_is_protected_even_with_old_index(self):
        git_dir = Path(git(self.worktree, "rev-parse", "--absolute-git-dir"))
        old = time.time() - 7200
        for p in [self.worktree, self.worktree / ".git", git_dir / "index", git_dir / "logs" / "HEAD"]:
            os.utime(p, (old, old))
        entry = next(e for e in MODULE.worktrees(self.repo)
                     if e["worktree"] == str(self.worktree))
        result = MODULE.inspect(self.repo, self.worktree, entry,
                                allowed_roots=(self.worktree.parent,),
                                min_age_seconds=3600, refs="")
        self.assertEqual(result["reason"], "recent-checkout")

    def test_apply_removes_only_eligible_worktree(self):
        (self.worktree / "node_modules").mkdir()
        (self.worktree / "node_modules" / "cache").write_text("rebuildable")
        completed = subprocess.run(
            ["python3", str(MODULE_PATH), "--repo", str(self.repo),
             "--allowed-root", str(self.base / "other"),
             "--allowed-root", str(self.worktree.parent), "--min-age-hours", "0",
             "--apply", "--max-removals", "1"],
            capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertFalse(self.worktree.exists())
        self.assertIn('"action": "removed"', completed.stdout)


if __name__ == "__main__":
    unittest.main()
