#!/usr/bin/env python3
"""Behavioral tests using tiny real Git worktrees; no dependency installs."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("create-task-worktree.py")


class SparseWorktreeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="aglit-sparse-test-")
        self.addCleanup(self.temp.cleanup)
        self.parent = Path(self.temp.name)
        self.repo = self.parent / "repo"
        self.repo.mkdir()
        self.git("init", "-q")
        files = [
            "AGENTS.md", "package.json", "src/code.py", "other/unused.txt",
            "agents/README.md", "agents/tmp/task/note.txt",
            "agents/artifacts/task/result.png",
            "scripts/dev/example.py", "docs/agent-guidance/guide.md",
            "codex-skills/aglit-development-validation/SKILL.md",
            "docs/remote-access/screenshots/proof.png", "proof/result.png",
            "test-coverage-reports/report.json", ".agents/proofs/result.png",
            "src/.env.local", ".env.local", "src/dist/bundle.js",
            "src/node_modules/dependency/index.js",
            "src/.build/compiler-cache.bin",
            "src/.swift-cache/compiler.pcm", "QA_OK_fixture/Default/Cache/data",
            "release-proof/iphone/after.png",
            "packages/public-api/src/server.ts",
            "packages/public-api/remote-access-dev-dist/assets/bundle.js",
        ]
        for name in files:
            p = self.repo / name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("sample")
        self.git("add", ".")
        self.git("-c", "user.name=Sparse Test", "-c", "user.email=test@localhost",
                 "commit", "-qm", "fixture")
        self.head = self.git("rev-parse", "HEAD").stdout.strip()
        self.git("config", "extensions.worktreeConfig", "true")
        # Reproduce misleading inherited config without a sparse path file.
        self.git("config", "core.sparseCheckout", "true")
        self.git("config", "core.sparseCheckoutCone", "false")
        self.original_config = (self.repo / ".git/config").read_bytes()
        self.destination = self.parent / "task"

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.repo), *args],
                              capture_output=True, text=True, check=True)

    def invoke(self, *extra, base=None):
        return subprocess.run(
            ["python3", str(SCRIPT), str(self.destination), "--repo", str(self.repo),
             "--base", base or self.head, "--branch", "task/test",
             "--min-free-gib", "0", *extra],
            capture_output=True, text=True, timeout=30,
        )

    def test_narrow_source_materializes_without_media_or_dependencies(self):
        result = self.invoke("--include", "src", "--include", "packages/public-api",
                             "--include", "QA_OK_fixture", "--include", "release-proof")
        self.assertEqual(result.returncode, 0, result.stderr)
        receipt = json.loads(result.stdout)
        self.assertTrue(receipt["excludedFilesVerified"])
        self.assertFalse(receipt["dependenciesInstalled"])
        self.assertEqual(receipt["base"], self.head)
        self.assertTrue((self.destination / "src/code.py").is_file())
        self.assertTrue((self.destination / "AGENTS.md").is_file())
        self.assertTrue((self.destination / "agents/README.md").is_file())
        self.assertFalse((self.destination / "agents/tmp").exists())
        self.assertFalse((self.destination / "agents/artifacts").exists())
        self.assertTrue((self.destination / "scripts/dev/example.py").is_file())
        self.assertTrue((self.destination / "packages/public-api/src/server.ts").is_file())
        for name in ["docs/remote-access", "other", "proof", "src/.env.local",
                     "src/dist", "src/node_modules", ".env.local", "src/.build",
                     "packages/public-api/remote-access-dev-dist", "src/.swift-cache",
                     "QA_OK_fixture", "release-proof"]:
            self.assertFalse((self.destination / name).exists(), name)
        self.assertEqual((self.repo / ".git/config").read_bytes(), self.original_config)
        self.assertTrue((self.repo / "docs/remote-access/screenshots/proof.png").exists())

    def test_broad_docs_still_excludes_proof_directories(self):
        result = self.invoke("--include", "docs")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.destination / "docs/agent-guidance/guide.md").exists())
        self.assertFalse((self.destination / "docs/remote-access").exists())

    def test_agent_helpers_include_without_temporary_output(self):
        result = self.invoke("--include", "agents", "--with-proof-media")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.destination / "agents/README.md").exists())
        self.assertFalse((self.destination / "agents/tmp").exists())
        self.assertFalse((self.destination / "agents/artifacts").exists())

    def test_explicit_media_opt_in_does_not_allow_secrets_or_dependencies(self):
        result = self.invoke("--include", "docs", "--include", "src",
                             "--include", "packages/public-api",
                             "--include", "QA_OK_fixture", "--include", "release-proof",
                             "--include", "test-coverage-reports", "--with-proof-media")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.destination / "docs/remote-access/screenshots/proof.png").exists())
        self.assertFalse((self.destination / "src/.env.local").exists())
        self.assertFalse((self.destination / "src/node_modules").exists())
        self.assertFalse((self.destination / "test-coverage-reports/report.json").exists())
        self.assertFalse((self.destination / "src/.build/compiler-cache.bin").exists())
        self.assertFalse((self.destination / "src/.swift-cache/compiler.pcm").exists())
        self.assertFalse((self.destination / "QA_OK_fixture").exists())
        self.assertFalse((self.destination / "release-proof").exists())
        self.assertFalse((self.destination / "packages/public-api/remote-access-dev-dist/assets/bundle.js").exists())

    def test_existing_destination_is_preserved(self):
        self.destination.mkdir()
        marker = self.destination / "unique.txt"
        marker.write_text("preserve")
        result = self.invoke("--include", "src")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(marker.read_text(), "preserve")
        self.assertNotIn("task/test", self.git("branch", "--list").stdout)
        self.assertEqual((self.repo / ".git/config").read_bytes(), self.original_config)

    def test_bad_base_and_paths_fail_before_creating_branch(self):
        for flags, base in [(("--include", "../src"), None),
                            (("--include", "missing"), None),
                            (("--include", ".env.local"), None),
                            (("--include", "src"), "missing-commit")]:
            with self.subTest(flags=flags, base=base):
                result = self.invoke(*flags, base=base)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(self.destination.exists())
                self.assertNotIn("task/test", self.git("branch", "--list").stdout)

    def test_low_disk_space_fails_before_creation(self):
        result = self.invoke("--min-free-gib", "1000000000", "--include", "src")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Insufficient disk headroom", result.stderr)
        self.assertFalse(self.destination.exists())
        self.assertNotIn("task/test", self.git("branch", "--list").stdout)


if __name__ == "__main__":
    unittest.main()