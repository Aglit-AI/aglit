import contextlib
import ast
import base64
import importlib.util
import io
import os
import re
import shlex
import subprocess
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location(
    "retention", Path(__file__).with_name("managed-macos-deploy-retention.py")
)
retention = importlib.util.module_from_spec(spec)
spec.loader.exec_module(retention)


class RetentionTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve() / "deploy"
        (self.root / "current").mkdir(parents=True)
        (self.root / "generations").mkdir()
        self.old = self.generation("20260901", 1)
        self.active = self.generation("20260905", 2)
        (self.root / "current/dev.app-path").write_text(str(self.active / "Aglit AI.app"))
        self.history = Path(self.temp.name) / "user-data/.codex/sessions/rollout-test.jsonl"
        self.history.parent.mkdir(parents=True)
        self.history.write_text('preserve native resume history\n')

    def generation(self, date, mtime):
        path = self.root / "generations" / ("deploy-" + date + "-120000-dev-base")
        (path / "Aglit AI.app/Contents/MacOS").mkdir(parents=True)
        (path / "Aglit AI.app/Contents/MacOS/Aglit AI").write_text("binary")
        resources = path / "Aglit AI.app/Contents/Resources"
        resources.mkdir(parents=True, exist_ok=True)
        (resources / "app.asar").write_bytes(b"archive")
        os.utime(path, (mtime, mtime))
        return path

    def run_prune(self, **kwargs):
        options = dict(apply=True, keep=1, homes=[self.history.parents[1]], now=10000,
                       get_references=lambda: "")
        options.update(kwargs)
        with contextlib.redirect_stdout(io.StringIO()):
            return retention.prune(self.root, **options)

    def test_demo_cleanup_removes_only_source_artifacts_and_keeps_live_backup(self):
        def source_audit(app):
            return {'findings': ['first_party_typescript_source'] if (app / 'source.ts').exists() else []}
        (self.old / 'Aglit AI.app/source.ts').write_text('old source')
        backup = self.root / 'backups/Aglit AI-deploy-20260901-000000-test.app'
        backup.mkdir(parents=True)
        (backup / 'source.ts').write_text('old source')
        os.utime(backup, (1, 1))
        results = self.run_prune(source_audit=source_audit, get_references=lambda: str(backup) + '/Contents/MacOS/Aglit AI')
        self.assertFalse(self.old.exists())
        self.assertTrue(backup.exists())
        self.assertTrue(self.active.exists())
        self.assertTrue(any(r.get('reason') == 'live-process-or-open-file' for r in results))
        self.run_prune(source_audit=source_audit)
        self.assertFalse(backup.exists())
        self.assertEqual(self.history.read_text(), 'preserve native resume history\n')

    def test_demo_cleanup_rejects_unreadable_or_symlinked_retained_artifacts(self):
        with self.assertRaisesRegex(
            RuntimeError,
            r'Unreadable or unsafe retained bundle deploy-20260905-120000-dev-base: '
            r'runtime_archive_inventory_unavailable; refusing demo cleanup',
        ):
            self.run_prune(source_audit=lambda _: {'findings': ['runtime_archive_inventory_unavailable']})
        self.assertTrue(self.old.exists())
        (self.root / 'backups').mkdir()
        (self.root / 'backups/Aglit AI-deploy-hidden.app').symlink_to(self.old, target_is_directory=True)
        with self.assertRaisesRegex(RuntimeError, 'Symlinked'):
            self.run_prune(source_audit=lambda _: {'findings': []})

    def test_demo_cleanup_skips_empty_stage_but_rejects_nonempty_missing_bundle(self):
        stage = self.root / 'deploy-20260910-152334-tahoe-base.stage'
        stage.mkdir()
        audited = []

        def source_audit(app):
            audited.append(app)
            return {'findings': [] if app.is_dir() else ['runtime_archive_inventory_unavailable']}

        self.run_prune(source_audit=source_audit)
        self.assertNotIn(stage / 'Aglit AI.app', audited)
        (stage / 'unexpected.txt').write_text('must not bypass audit')
        with self.assertRaisesRegex(RuntimeError, 'runtime_archive_inventory_unavailable'):
            self.run_prune(source_audit=source_audit)
        self.assertTrue(stage.exists())

    def test_removes_only_unused_bundle_preserving_history_and_current(self):
        self.run_prune()
        self.assertFalse(self.old.exists())
        self.assertTrue(self.active.exists())
        self.assertEqual(self.history.read_text(), 'preserve native resume history\n')

    def test_dry_run_does_not_delete(self):
        result = self.run_prune(apply=False)
        self.assertTrue(self.old.exists())
        self.assertEqual(result[-1]["action"], "would-remove")

    def test_chrome_mcp_open_file_and_cwd_references_protect_old_bundle(self):
        for refs in (str(self.old) + "/Aglit AI.app/bridge.js", "n" + str(self.old) + "/cwd"):
            self.run_prune(get_references=lambda: refs)
            self.assertTrue(self.old.exists())

    def test_new_process_between_scan_and_delete_is_protected(self):
        refs = iter(["", str(self.old) + "/new-mcp-process"])
        result = self.run_prune(get_references=lambda: next(refs))
        self.assertTrue(self.old.exists())
        self.assertEqual(result[-1]["reason"], "live-reference-recheck")

    def test_embedded_history_is_never_removed(self):
        home = self.old / "Aglit AI.app/Contents/MacOS/.codex-home"
        home.mkdir()
        (home / "history.jsonl").write_text("old resume data")
        result = self.run_prune()
        self.assertTrue(home.exists())
        self.assertEqual(result[-1]["reason"], "embedded-session-data-needs-migration")

    def test_session_symlink_protects_target_generation(self):
        (self.history.parent / "runtime").symlink_to(self.old, target_is_directory=True)
        result = self.run_prune()
        self.assertTrue(self.old.exists())
        self.assertEqual(result[-1]["reason"], "persistent-session-symlink")

    def test_session_home_with_symlinked_parent_protects_generation(self):
        alias = Path(self.temp.name) / "session-alias"
        alias.symlink_to(self.old, target_is_directory=True)
        self.run_prune(homes=[alias / "Aglit AI.app"])
        self.assertTrue(self.old.exists())

    def test_generation_symlink_never_followed(self):
        alias = self.root / "generations/deploy-20260801-000000-dev-base"
        alias.symlink_to(self.history.parents[1], target_is_directory=True)
        self.run_prune()
        self.assertTrue(alias.is_symlink())
        self.assertTrue(self.history.exists())

    def test_codex_helper_migration_preserves_exact_executable_and_resume_data(self):
        binary = self.old / ('Aglit AI.app/Contents/Resources/app/node_modules/'
                             '@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex')
        binary.parent.mkdir(parents=True)
        binary.write_bytes(b'exact old provider version')
        binary.chmod(0o755)
        link = self.history.parents[1] / 'tmp/arg0/codex-arg0example/apply_patch'
        link.parent.mkdir(parents=True)
        link.symlink_to(binary)
        self.run_prune(apply=False)
        self.assertEqual(link.resolve(), binary)
        self.run_prune()
        self.assertFalse(self.old.exists())
        self.assertEqual(link.read_bytes(), b'exact old provider version')
        self.assertTrue(os.access(link, os.X_OK))
        self.assertTrue(link.resolve().is_relative_to(self.root / 'session-runtime'))
        self.assertEqual(self.history.read_text(), 'preserve native resume history\n')

    def test_corrupt_preserved_binary_aborts_without_changing_original_link(self):
        binary = self.old / ('Aglit AI.app/Contents/Resources/app/node_modules/'
                             '@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex')
        binary.parent.mkdir(parents=True)
        binary.write_bytes(b'provider')
        link = self.history.parents[1] / 'tmp/arg0/codex-arg0example/apply_patch'
        link.parent.mkdir(parents=True)
        link.symlink_to(binary)
        bad = self.root / 'session-runtime/codex' / retention.file_digest(binary) / 'codex'
        bad.parent.mkdir(parents=True)
        bad.write_bytes(b'corrupted')
        with self.assertRaises(RuntimeError):
            self.run_prune()
        self.assertEqual(link.resolve(), binary)
        self.assertTrue(self.old.exists())

    def test_missing_markers_and_inventory_failure_abort_without_deleting(self):
        def fail():
            raise RuntimeError("ps failed")
        with self.assertRaises(RuntimeError):
            self.run_prune(get_references=fail)
        (self.root / "current/dev.app-path").unlink()
        with self.assertRaises(RuntimeError):
            self.run_prune()
        self.assertTrue(self.old.exists())

    def test_missing_or_empty_selected_archive_aborts_without_deleting(self):
        archive = self.active / "Aglit AI.app/Contents/Resources/app.asar"
        archive.unlink()
        with self.assertRaisesRegex(RuntimeError, "Selected deployment archive is missing or empty"):
            self.run_prune()
        self.assertTrue(self.old.exists())
        self.assertTrue(self.active.exists())
        archive.write_bytes(b"")
        with self.assertRaisesRegex(RuntimeError, "Selected deployment archive is missing or empty"):
            self.run_prune()
        self.assertTrue(self.old.exists())

    def test_current_marker_survives_process_exit_with_newer_unpromoted_bundle(self):
        newer = self.generation("20260910", 3)
        result = self.run_prune()
        reasons = {record["generation"]: record.get("reason") for record in result}
        self.assertFalse(self.old.exists())
        self.assertTrue(self.active.exists())
        self.assertTrue(newer.exists())
        self.assertEqual(reasons[self.active.name], "current-marker")
        self.assertEqual(reasons[newer.name], "newest-generation")

    def test_deploy_lock_blocks_collection(self):
        (self.root / ".guest-deploy-lock-dev").mkdir()
        with self.assertRaises(RuntimeError):
            self.run_prune()
        self.assertTrue(self.old.exists())

    def test_newest_count_and_young_generation_are_retained(self):
        self.run_prune(keep=2)
        self.assertTrue(self.old.exists())
        self.run_prune(now=100)
        self.assertTrue(self.old.exists())

    def test_both_deploy_branches_generate_valid_cleanup_shells(self):
        script = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        helper = Path(__file__).with_name('managed-macos-deploy-retention.py').read_bytes()
        checked = 0
        for block in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", script, re.S):
            tree = ast.parse(block)
            for function in tree.body:
                if not isinstance(function, ast.FunctionDef) or function.name != 'schedule_guest_deploy_cache_prune':
                    continue
                captured = []
                scope = dict(base64=base64, os=os, q=shlex.quote,
                             deploy_root=str(self.root),
                             managed_macos_retention_script_b64=base64.b64encode(helper).decode(),
                             tart_shell=lambda *a, **k: captured.append(a[1]))
                exec(compile(ast.Module(body=[function], type_ignores=[]), '<scheduler>', 'exec'), scope)
                scope[function.name]('unused-vm')
                outer = next(line for line in captured[0].splitlines() if line.startswith('nohup '))
                command = shlex.split(outer)[3]
                shell = base64.b64decode(shlex.split(command)[2]).decode()
                subprocess.run(['/bin/bash', '-n'], input=shell, text=True, check=True)
                invocation = next(line for line in shell.splitlines() if line.strip().startswith('python3 -c '))
                compile(shlex.split(invocation)[2], '<helper-wrapper>', 'exec')
                self.assertIn('--apply --keep', invocation)
                checked += 1
        self.assertEqual(checked, 2)


if __name__ == "__main__":
    unittest.main()
