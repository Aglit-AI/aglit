import contextlib
import ast
import base64
import importlib.util
import io
import json
import os
import plistlib
import re
import shlex
import shutil
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest import mock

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

    def legacy_fixture(self):
        (self.root / 'rollback').mkdir()
        current = self.root / 'current/dev.app-path'
        rollback = self.root / 'rollback/dev.app-path'
        missing = self.root / 'generations/deploy-20260801-120000-dev-base/Aglit AI.app'
        current.write_text(str(missing))
        rollback.write_text(str(missing))
        gid = self.active.name
        status = {'supervisor': {'activeGenerationId': gid, 'generations': {
            gid: {'status': 'ready', 'appPath': str(self.active / 'Aglit AI.app'),
                  'lastHealth': {'ok': True, 'mainOk': True, 'remoteOk': True},
                  'deployCleanup': {'status': 'complete', 'generationIds': [],
                                    'verifiedGenerationIds': []}}}}}
        return current, rollback, gid, status

    def test_legacy_missing_markers_preserve_signed_restart_copy_without_old_receipts(self):
        current, rollback, gid, status = self.legacy_fixture()
        before = json.dumps(status)
        identity = {'cdHash': 'signed', 'archiveSha256': 'archive'}
        retention.reconcile_missing_legacy_markers(self.root, 'dev', status, gid,
            get_status=lambda: status, verify=lambda _: identity)
        self.assertEqual(current.read_text().strip(), str(self.active / 'Aglit AI.app'))
        self.assertEqual((Path(rollback.read_text().strip()) / 'Contents/Resources/app.asar').read_bytes(), b'archive')
        self.assertEqual(json.dumps(status), before)
        self.assertTrue(self.old.exists())
        self.assertEqual(self.history.read_text(), 'preserve native resume history\n')
        with mock.patch.object(retention, 'signed_bundle_identity', return_value=identity):
            retention.validate_rollback_payload(self.root, rollback, self.active / 'Aglit AI.app', set())

    def test_legacy_reconciliation_rejects_pending_unhealthy_or_changed_active(self):
        current, rollback, gid, status = self.legacy_fixture()
        originals = current.read_bytes(), rollback.read_bytes()
        for mutate in [
            lambda s: s['supervisor']['generations'][gid]['deployCleanup'].update(status='pending'),
            lambda s: s['supervisor']['generations'][gid]['lastHealth'].update(ok=False),
            lambda s: s['supervisor'].update(activeGenerationId='other')]:
            changed = json.loads(json.dumps(status)); mutate(changed)
            with self.assertRaises(RuntimeError):
                retention.reconcile_missing_legacy_markers(self.root, 'dev', status, gid,
                    get_status=lambda: changed, verify=lambda _: {'cdHash': 'signed'})
            self.assertEqual((current.read_bytes(), rollback.read_bytes()), originals)

    def test_legacy_reconciliation_rejects_partial_or_unmanaged_missing_bundle(self):
        current, rollback, gid, status = self.legacy_fixture()
        for value in [str(self.root / 'generations/deploy-20260801-120000-dev-base/Aglit AI.app'),
                      str(self.root / 'unknown/Aglit AI.app')]:
            current.write_text(value)
            if 'generations' in value: Path(value).parent.mkdir()
            with self.assertRaises(RuntimeError):
                retention.reconcile_missing_legacy_markers(self.root, 'dev', status, gid,
                    get_status=lambda: status, verify=lambda _: {'cdHash': 'signed'})

    def test_legacy_reconciliation_rejects_changed_signed_copy(self):
        current, rollback, gid, status = self.legacy_fixture()
        originals = current.read_bytes(), rollback.read_bytes()
        with self.assertRaises(RuntimeError):
            retention.reconcile_missing_legacy_markers(self.root, 'dev', status, gid,
                get_status=lambda: status,
                verify=lambda path: {'cdHash': 'active' if path == self.active / 'Aglit AI.app' else 'changed'})
        self.assertEqual((current.read_bytes(), rollback.read_bytes()), originals)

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

    def install_fixture_schedule(self, run=None):
        source = Path(__file__).with_name("managed-macos-deploy-retention.py").read_bytes()
        run = run or mock.Mock(return_value=subprocess.CompletedProcess([], 0, "", ""))
        installed = retention.install_schedule(
            self.root, source, launch_agents=self.root.parent / "LaunchAgents", run=run)
        return installed, run

    def test_recurring_job_runs_guarded_collector_outside_generations(self):
        installed, run = self.install_fixture_schedule()
        document = plistlib.loads(Path(installed["plist"]).read_bytes())
        self.assertEqual(document["StartInterval"], 900)
        self.assertTrue(document["RunAtLoad"])
        self.assertEqual(Path(installed["collector"]).read_bytes(),
                         Path(__file__).with_name("managed-macos-deploy-retention.py").read_bytes())
        self.assertFalse(Path(installed["collector"]).is_relative_to(self.root / "generations"))
        argv = document["ProgramArguments"]
        with mock.patch("sys.argv", argv[1:]), mock.patch.object(
                retention.subprocess, "run",
                return_value=subprocess.CompletedProcess([], 0, "", "")), mock.patch.object(
                retention, "session_homes", return_value=[self.history.parents[1]]):
            retention.main()
        self.assertFalse(self.old.exists())
        self.assertTrue(self.active.exists())
        self.assertEqual(self.history.read_text(), "preserve native resume history\n")
        journal = json.loads((self.root / "retention/last-run.json").read_text())
        self.assertEqual(journal["status"], "succeeded")
        self.assertEqual(run.call_args_list[-1].args[0][1], "bootstrap")

    def test_later_tick_collects_previously_recent_and_live_generation(self):
        self.install_fixture_schedule()
        os.utime(self.old, (9500, 9500))
        os.utime(self.active, (9600, 9600))
        # This is the former one-shot cleanup outcome.
        retention.scheduled_collection(self.root, lambda: self.run_prune(
            now=10000, get_references=lambda: str(self.old) + "/provider"))
        self.assertTrue(self.old.exists())
        # No deployment happens between ticks; time and the live reference change.
        retention.scheduled_collection(self.root, lambda: self.run_prune(now=20000))
        self.assertFalse(self.old.exists())
        self.assertTrue(self.active.exists())
        self.assertEqual(self.history.read_text(), "preserve native resume history\n")

    def test_failed_tick_preserves_bundles_and_next_tick_recovers(self):
        self.install_fixture_schedule()
        def unavailable():
            raise RuntimeError("Incomplete inventory")
        with self.assertRaisesRegex(RuntimeError, "Incomplete inventory"):
            retention.scheduled_collection(self.root, lambda: self.run_prune(
                get_references=unavailable))
        journal = json.loads((self.root / "retention/last-run.json").read_text())
        self.assertEqual(journal["status"], "failed")
        self.assertTrue(self.old.exists())
        retention.scheduled_collection(self.root, lambda: self.run_prune())
        self.assertFalse(self.old.exists())
        self.assertEqual(json.loads((self.root / "retention/last-run.json").read_text())["status"],
                         "succeeded")

    def test_schedule_rejects_symlink_storage_and_invalid_source(self):
        outside = Path(self.temp.name) / "outside"
        outside.mkdir()
        (self.root / "retention").symlink_to(outside, target_is_directory=True)
        with self.assertRaisesRegex(RuntimeError, "symlink"):
            self.install_fixture_schedule()
        self.assertEqual(list(outside.iterdir()), [])
        (self.root / "retention").unlink()
        with self.assertRaises(SyntaxError):
            retention.install_schedule(self.root, b"invalid python !",
                                       launch_agents=Path(self.temp.name) / "LaunchAgents")
        self.assertFalse((self.root / "retention").exists())

    def test_schedule_permission_failure_does_not_bootstrap_a_replacement(self):
        run = mock.Mock(return_value=subprocess.CompletedProcess([], 1, "", "Permission denied"))
        with self.assertRaisesRegex(RuntimeError, "Permission denied"):
            self.install_fixture_schedule(run=run)
        self.assertEqual(run.call_count, 1)
        self.assertFalse((self.root / "retention/collector.py").exists())

    def test_schedule_installs_when_launchd_service_is_absent(self):
        run = mock.Mock(side_effect=[
            subprocess.CompletedProcess([], 3, "", "Boot-out failed: 3: No such process"),
            subprocess.CompletedProcess([], 0, "", "")])
        installed, _ = self.install_fixture_schedule(run=run)
        self.assertTrue(Path(installed["plist"]).exists())
        self.assertEqual(run.call_count, 2)

    def test_embedded_source_install_cli_is_supported_without_file_global(self):
        with mock.patch("sys.argv", ["collector", "--deploy-root", str(self.root),
                                    "--install-schedule-source-base64",
                                    base64.b64encode(b"print('collector')").decode()]), mock.patch.object(
                retention, "install_schedule", return_value={"installed": True}) as install:
            with contextlib.redirect_stdout(io.StringIO()):
                retention.main()
        install.assert_called_once_with(self.root, b"print('collector')", keep=1)

    def test_failed_schedule_update_restores_previous_collector_and_job(self):
        installed, _ = self.install_fixture_schedule()
        collector, plist = Path(installed["collector"]), Path(installed["plist"])
        previous = (collector.read_bytes(), plist.read_bytes())
        run = mock.Mock(side_effect=[
            subprocess.CompletedProcess([], 0, "", ""),
            subprocess.CalledProcessError(5, "bootstrap"),
            subprocess.CompletedProcess([], 0, "", "")])
        with self.assertRaises(subprocess.CalledProcessError):
            retention.install_schedule(self.root, b"print('replacement')", keep=2,
                                       launch_agents=plist.parent, run=run)
        self.assertEqual((collector.read_bytes(), plist.read_bytes()), previous)
        self.assertEqual(run.call_count, 3)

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

    def test_consecutive_verified_promotions_keep_current_and_exact_prior_rollback(self):
        retention.record_current(self.root, 'dev', str(self.active / 'Aglit AI.app'))
        next_generation = self.generation('20260910', 3)
        retention.record_current(self.root, 'dev', str(next_generation / 'Aglit AI.app'))
        self.assertEqual([p.name for p in (self.root / 'current').iterdir()], ['dev.app-path'])
        self.run_prune()
        self.assertTrue(self.active.exists())
        self.assertTrue(next_generation.exists())
        self.assertFalse(self.old.exists())
        third = self.generation('20260912', 4)
        retention.record_current(self.root, 'dev', str(third / 'Aglit AI.app'))
        self.run_prune()
        self.assertFalse(self.active.exists())
        self.assertTrue(next_generation.exists())
        self.assertTrue(third.exists())
        self.assertEqual((self.root / 'rollback/dev.app-path').read_text().strip(),
                         str(next_generation / 'Aglit AI.app'))
        self.assertEqual(self.history.read_text(), 'preserve native resume history\n')

    def retired_current_fixture(self):
        rollback = self.root / 'rollback/dev.app-path'
        (self.root / 'current/dev.app-path').write_text(str(self.old / 'Aglit AI.app'))
        retention.record_current(self.root, 'dev', str(self.active / 'Aglit AI.app'))
        next_generation = self.generation('20260910', 3)
        shutil.rmtree(self.active)
        active_id = next_generation.name
        status = {'supervisor': {'activeGenerationId': active_id, 'generations': {
            active_id: {'status': 'ready', 'appPath': str(next_generation / 'Aglit AI.app'),
                        'deployCleanup': {'status': 'complete',
                            'generationIds': [self.active.name],
                            'verifiedGenerationIds': [self.active.name]}}}}}
        return next_generation, rollback, status

    def reconcile(self, next_generation, status):
        retention.record_current(self.root, 'dev', str(next_generation / 'Aglit AI.app'),
                                 promotion_status=status, expected_active_id=next_generation.name)

    def rollback_repair_fixture(self):
        rollback = self.root / 'rollback/dev.app-path'
        rollback.parent.mkdir()
        rollback.write_text(str(self.old / 'Aglit AI.app'))
        shutil.rmtree(self.old)
        logical_id = 'gen-recovery-test'
        status = {'supervisor': {'activeGenerationId': logical_id, 'generations': {
            logical_id: {'status': 'ready', 'appPath': str(self.active / 'Aglit AI.app'),
                'lastHealth': {'ok': True, 'mainOk': True, 'remoteOk': True},
                'deployCleanup': {'status': 'pending', 'generationIds': ['still-live'],
                                  'verifiedGenerationIds': []}},
            'historical': {'deployCleanup': {'status': 'pending',
                'generationIds': [self.old.name, 'still-live'],
                'verifiedGenerationIds': [self.old.name]}}}}}
        return rollback, logical_id, status

    def test_rollback_only_repair_preserves_current_and_pending_cleanup(self):
        rollback, logical_id, status = self.rollback_repair_fixture()
        current = self.root / 'current/dev.app-path'
        before = current.read_bytes(), json.dumps(status)
        identity = {'cdHash': 'signed', 'archiveSha256': 'archive'}
        snapshot = retention.repair_missing_rollback(self.root, 'dev', status, logical_id,
            get_status=lambda: status, verify=lambda _: identity)
        self.assertEqual(rollback.read_text().strip(), snapshot)
        self.assertTrue(Path(snapshot).is_dir())
        self.assertEqual((current.read_bytes(), json.dumps(status)), before)
        with self.assertRaisesRegex(RuntimeError, 'incomplete or mismatched'):
            retention.record_current(self.root, 'dev', str(self.active / 'Aglit AI.app'),
                promotion_status=status, expected_active_id=logical_id)
        self.assertTrue(self.active.exists())
        self.assertEqual(self.history.read_text(), 'preserve native resume history\n')

    def test_rollback_only_repair_fails_closed_on_unproved_or_changed_source(self):
        rollback, logical_id, status = self.rollback_repair_fixture()
        before = rollback.read_bytes()
        for mutate in (
            lambda s: s['supervisor']['generations']['historical']['deployCleanup'].update(verifiedGenerationIds=[]),
            lambda s: s['supervisor'].update(activeGenerationId='other'),
            lambda s: s['supervisor']['generations'][logical_id]['lastHealth'].update(remoteOk=False)):
            changed = json.loads(json.dumps(status))
            mutate(changed)
            with self.assertRaises(RuntimeError):
                retention.repair_missing_rollback(self.root, 'dev', status, logical_id,
                    get_status=lambda: changed, verify=lambda _: {'cdHash': 'signed'})
            self.assertEqual(rollback.read_bytes(), before)
        self.old.mkdir()
        with self.assertRaisesRegex(RuntimeError, 'entirely disappeared'):
            retention.repair_missing_rollback(self.root, 'dev', status, logical_id,
                get_status=lambda: status)
        self.assertEqual(rollback.read_bytes(), before)

    def test_status_transport_uses_configured_authenticated_loopback_route(self):
        config = {'token': 'test-only', 'httpBaseUrl': 'http://127.0.0.1:43210/'}
        response = mock.MagicMock()
        response.__enter__.return_value = io.StringIO('{"supervisor": {}}')
        with mock.patch.object(Path, 'read_text', return_value=json.dumps(config)), \
                mock.patch.object(retention.urllib.request, 'urlopen', return_value=response) as send:
            self.assertEqual(retention.read_supervisor_status(49118), {'supervisor': {}})
            request = send.call_args.args[0]
            self.assertEqual(request.full_url, 'http://127.0.0.1:43210/__aglit/deploy/status')
            self.assertEqual(request.get_header('X-aglit-sdk-authorization'), 'test-only')
        config['httpBaseUrl'] = 'http://example.com/'
        with mock.patch.object(Path, 'read_text', return_value=json.dumps(config)), \
                mock.patch.object(retention.urllib.request, 'urlopen') as send:
            with self.assertRaisesRegex(RuntimeError, 'transport is unavailable'):
                retention.read_supervisor_status(49118)
            send.assert_not_called()

    def test_complete_retirement_reconciles_deleted_current_preserving_independent_rollback(self):
        next_generation, rollback, status = self.retired_current_fixture()
        prior_rollback = rollback.read_bytes()
        self.reconcile(next_generation, status)
        self.reconcile(next_generation, status)
        self.assertEqual((self.root / 'current/dev.app-path').read_text().strip(),
                         str(next_generation / 'Aglit AI.app'))
        self.assertEqual(rollback.read_bytes(), prior_rollback)
        self.run_prune()
        self.assertTrue(self.old.exists())
        self.assertFalse(self.active.exists())
        self.assertEqual(self.history.read_text(), 'preserve native resume history\n')

    def test_deleted_current_still_fails_without_receipt(self):
        next_generation, rollback, _ = self.retired_current_fixture()
        marker = self.root / 'current/dev.app-path'
        before = marker.read_bytes(), rollback.read_bytes()
        with self.assertRaisesRegex(RuntimeError, 'Prior verified rollback'):
            retention.record_current(self.root, 'dev', str(next_generation / 'Aglit AI.app'))
        self.assertEqual((marker.read_bytes(), rollback.read_bytes()), before)

    def test_reconciliation_rejects_pending_mismatched_and_incomplete_receipts(self):
        next_generation, rollback, status = self.retired_current_fixture()
        marker = self.root / 'current/dev.app-path'
        before = marker.read_bytes(), rollback.read_bytes()
        variants = []
        for mutate in (
                lambda s: s['supervisor'].update(activeGenerationId='other'),
                lambda s: s['supervisor']['generations'][next_generation.name].update(status='draining'),
                lambda s: s['supervisor']['generations'][next_generation.name].update(appPath=str(self.old)),
                lambda s: s['supervisor']['generations'][next_generation.name]['deployCleanup'].update(status='pending'),
                lambda s: s['supervisor']['generations'][next_generation.name]['deployCleanup'].update(verifiedGenerationIds=[]),
                lambda s: s['supervisor']['generations'][next_generation.name]['deployCleanup'].update(generationIds=[], verifiedGenerationIds=[])):
            value = json.loads(json.dumps(status))
            mutate(value)
            variants.append(value)
        for value in variants:
            with self.subTest(receipt=value), self.assertRaises(RuntimeError):
                self.reconcile(next_generation, value)
            self.assertEqual((marker.read_bytes(), rollback.read_bytes()), before)

    def test_reconciliation_requires_existing_nonempty_independent_rollback(self):
        next_generation, rollback, status = self.retired_current_fixture()
        marker = self.root / 'current/dev.app-path'
        before = marker.read_bytes()
        archive = self.old / 'Aglit AI.app/Contents/Resources/app.asar'
        for damage in ('empty', 'missing', 'retired', 'active', 'symlink', 'marker-missing'):
            with self.subTest(damage=damage):
                archive.write_bytes(b'archive')
                if rollback.is_symlink():
                    rollback.unlink()
                rollback.write_text(str(self.old / 'Aglit AI.app'))
                if damage == 'empty':
                    archive.write_bytes(b'')
                elif damage == 'missing':
                    archive.unlink()
                elif damage == 'retired':
                    rollback.write_text(str(self.active / 'Aglit AI.app'))
                elif damage == 'active':
                    rollback.write_text(str(next_generation / 'Aglit AI.app'))
                elif damage == 'symlink':
                    rollback.unlink()
                    rollback.symlink_to(marker)
                else:
                    rollback.unlink()
                with self.assertRaises(RuntimeError):
                    self.reconcile(next_generation, status)
                self.assertEqual(marker.read_bytes(), before)

    def test_partial_bundle_deletion_does_not_authorize_marker_reconciliation(self):
        next_generation, rollback, status = self.retired_current_fixture()
        self.active.mkdir()
        with self.assertRaises(RuntimeError):
            self.reconcile(next_generation, status)
        self.assertTrue(self.active.exists())

    def test_current_atomic_replace_failure_preserves_markers_and_retry_recovers(self):
        next_generation, rollback, status = self.retired_current_fixture()
        marker = self.root / 'current/dev.app-path'
        before = marker.read_bytes(), rollback.read_bytes()
        with mock.patch.object(retention.os, 'replace', side_effect=OSError('interrupted')):
            with self.assertRaisesRegex(OSError, 'interrupted'):
                self.reconcile(next_generation, status)
        self.assertEqual((marker.read_bytes(), rollback.read_bytes()), before)
        self.reconcile(next_generation, status)
        self.assertEqual(rollback.read_bytes(), before[1])
        rollback.unlink()
        with self.assertRaises(RuntimeError):
            self.reconcile(next_generation, status)

    def test_lost_result_after_atomic_current_replacement_is_idempotent(self):
        next_generation, rollback, status = self.retired_current_fixture()
        before = rollback.read_bytes()
        replace = retention.os.replace
        def commit_then_lose_result(source, target):
            replace(source, target)
            raise OSError('result lost after commit')
        with mock.patch.object(retention.os, 'replace', side_effect=commit_then_lose_result):
            with self.assertRaisesRegex(OSError, 'result lost'):
                self.reconcile(next_generation, status)
        self.reconcile(next_generation, status)
        self.assertEqual(rollback.read_bytes(), before)
        self.assertEqual((self.root / 'current/dev.app-path').read_text().strip(),
                         str(next_generation / 'Aglit AI.app'))

    def test_both_embedded_callers_reconcile_deleted_current_through_real_helper_cli(self):
        next_generation, rollback, status = self.retired_current_fixture()
        before = rollback.read_bytes()
        script = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        helper = Path(__file__).with_name('managed-macos-deploy-retention.py').read_text()
        checked = 0
        for block in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", script, re.S):
            tree = ast.parse(block)
            function = next((node for node in tree.body if isinstance(node, ast.FunctionDef)
                             and node.name == 'record_guest_current_generation'), None)
            if function is None:
                continue
            captured = []
            receipt = json.loads(json.dumps(status))
            scope = dict(base64=base64, json=json, q=shlex.quote, deploy_root=str(self.root),
                         managed_macos_retention_script_b64=base64.b64encode(helper.encode()).decode(),
                         supervisor_status=lambda *args: receipt,
                         tart_shell=lambda *args, **kwargs: captured.append(args[1]))
            exec(compile(ast.Module(body=[function], type_ignores=[]), '<real-marker-caller>', 'exec'), scope)
            record = scope['record_guest_current_generation']
            app = str(next_generation / 'Aglit AI.app')
            for cleanup, active_id in (('pending', next_generation.name), ('complete', 'other')):
                receipt['supervisor']['activeGenerationId'] = active_id
                receipt['supervisor']['generations'][next_generation.name]['deployCleanup']['status'] = cleanup
                with self.assertRaises(RuntimeError):
                    record('fixture', 'dev', app, 49118, next_generation.name)
                self.assertEqual(captured, [])
            receipt['supervisor'] = status['supervisor']
            record('fixture', 'dev', app, 49118, next_generation.name)
            subprocess.run(shlex.split(captured.pop()), check=True, capture_output=True)
            self.assertEqual(rollback.read_bytes(), before)
            self.assertEqual((self.root / 'current/dev.app-path').read_text().strip(), app)
            checked += 1
        self.assertEqual(checked, 2)

    def test_canonical_fallback_never_reports_success_after_marker_failure(self):
        script = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        checked = 0
        for block in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", script, re.S):
            tree = ast.parse(block)
            for node in ast.walk(tree):
                if not (isinstance(node, ast.If) and isinstance(node.test, ast.Call)
                        and isinstance(node.test.func, ast.Name)
                        and node.test.func.id == 'recovered_canonical_generation_is_ready'):
                    continue
                body = ast.Module(body=[ast.For(target=ast.Name(id='fixture', ctx=ast.Store()),
                    iter=ast.List(elts=[ast.Constant(1)], ctx=ast.Load()),
                    body=[node], orelse=[])], type_ignores=[])
                ast.fix_missing_locations(body)
                compiled = compile(body, '<real-canonical-finalization>', 'exec')
                for failure in (False, True):
                    calls = []
                    marker = mock.Mock(side_effect=RuntimeError('marker failed') if failure else None)
                    scope = dict(vm_name='fixture', supervisor_port=49118, target_app='/fixture/app',
                        stage_app='/fixture/stage', requested_generation_id='next', slug='dev',
                        guest={}, backup_app=None, guest_lock_acquired=False, started_at=0,
                        device_id='fixture', device_name='fixture', results=[],
                        time=mock.Mock(time=lambda: 1), print=lambda *a, **k: None,
                        recovered_canonical_generation_is_ready=lambda *a: True,
                        record_guest_current_generation=marker)
                    for name in ('complete_guest_demo_replacement', 'release_guest_deploy_lock',
                                 'prune_guest_demo_source_bundles', 'schedule_guest_deploy_cache_prune'):
                        scope[name] = lambda *a, _name=name, **k: calls.append(_name)
                    if failure:
                        with self.assertRaisesRegex(RuntimeError, 'marker failed'):
                            exec(compiled, scope)
                        self.assertEqual(calls, [])
                        self.assertEqual(scope['results'], [])
                    else:
                        exec(compiled, scope)
                        self.assertEqual(len(scope['results']), 1)
                    marker.assert_called_once_with('fixture', 'dev', '/fixture/app', 49118, 'next')
                checked += 1
        self.assertEqual(checked, 2)

    def test_failed_candidate_never_displaces_known_good_rollback_even_when_newest(self):
        next_generation = self.generation('20260910', 3)
        retention.record_current(self.root, 'dev', str(next_generation / 'Aglit AI.app'))
        failed = self.generation('20260912', 4)
        (failed / 'Aglit AI.app/Contents/Resources/app.asar').unlink()
        with self.assertRaisesRegex(RuntimeError, 'missing or empty'):
            retention.record_current(self.root, 'dev', str(failed / 'Aglit AI.app'))
        self.run_prune()
        self.assertTrue(self.active.exists(), 'exact known-good rollback is not the newest bundle')
        self.assertTrue(next_generation.exists())
        self.assertEqual((self.root / 'current/dev.app-path').read_text().strip(),
                         str(next_generation / 'Aglit AI.app'))

    def test_live_lease_and_session_runtime_survive_repeated_pruning(self):
        runtime = self.root / 'session-runtime/codex/hash/codex'
        runtime.parent.mkdir(parents=True)
        runtime.write_bytes(b'pinned provider')
        retention.record_current(self.root, 'dev', str(self.active / 'Aglit AI.app'))
        next_generation = self.generation('20260910', 3)
        retention.record_current(self.root, 'dev', str(next_generation / 'Aglit AI.app'))
        for _ in range(2):
            self.run_prune(get_references=lambda: str(self.old) + '/live-provider')
        self.assertTrue(self.old.exists())
        self.assertTrue(self.active.exists())
        self.assertTrue(next_generation.exists())
        self.assertEqual(runtime.read_bytes(), b'pinned provider')
        self.run_prune()
        self.assertFalse(self.old.exists())
        self.assertEqual(runtime.read_bytes(), b'pinned provider')

    def test_signed_partial_and_reserved_recovery_artifacts_protect_retired_bundle(self):
        for name in ['release.ipa', 'release.xcarchive', '.aglit-release-output.json']:
            artifact = self.old / 'Aglit AI.app' / name
            artifact.write_bytes(b'recovery')
            records = self.run_prune()
            self.assertTrue(self.old.exists())
            self.assertEqual(records[-1]['reason'], 'release-artifacts-need-preservation')
            artifact.unlink()
        self.assertTrue(retention.contains_release_artifacts(self.old, max_entries=1))
        self.run_prune()
        self.assertFalse(self.old.exists())

    def test_marker_recording_rejects_slug_escape_and_symlink_markers(self):
        with self.assertRaises(ValueError):
            retention.record_current(self.root, '../escape', str(self.active / 'Aglit AI.app'))
        marker = self.root / 'rollback/dev.app-path'
        marker.parent.mkdir()
        marker.symlink_to(self.history)
        with self.assertRaisesRegex(RuntimeError, 'symlinks'):
            retention.record_current(self.root, 'dev', str(self.active / 'Aglit AI.app'))
        self.assertEqual(self.history.read_text(), 'preserve native resume history\n')

    def test_both_deploy_paths_record_verified_markers_and_invoke_fixture_cleanup(self):
        script = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        helper = Path(__file__).with_name('managed-macos-deploy-retention.py').read_text()
        # Override only process/session inventory in the subprocess fixture. Every
        # prune candidate and marker points inside this test's TemporaryDirectory.
        helper = helper.replace('if __name__ == "__main__":',
            'prune.__kwdefaults__["get_references"] = lambda: ""\n'
            'session_homes = lambda home: []\nif __name__ == "__main__":')
        checked = 0
        for block in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", script, re.S):
            tree = ast.parse(block)
            functions = {item.name: item for item in tree.body if isinstance(item, ast.FunctionDef)}
            if 'record_guest_current_generation' not in functions:
                continue
            captured = []
            receipt = {'supervisor': {}}
            scope = dict(base64=base64, json=json, os=os, q=shlex.quote, deploy_root=str(self.root),
                         managed_macos_retention_script_b64=base64.b64encode(helper.encode()).decode(),
                         supervisor_status=lambda *args: receipt,
                         tart_shell=lambda *args, **kwargs: captured.append(args[1]))
            selected = [functions[name] for name in ['record_guest_current_generation',
                        'schedule_guest_deploy_cache_prune', 'reclaim_guest_generations_for_space']]
            exec(compile(ast.Module(body=selected, type_ignores=[]), '<deploy-functions>', 'exec'), scope)
            # Exercise both verified-promotion marker invocations against fixtures.
            current_generation = self.active if checked == 0 else prior
            def record(generation):
                app = str(generation / 'Aglit AI.app')
                receipt['supervisor'] = {'activeGenerationId': generation.name, 'generations': {
                    generation.name: {'status': 'ready', 'appPath': app,
                        'deployCleanup': {'status': 'complete', 'generationIds': [], 'verifiedGenerationIds': []}}}}
                scope['record_guest_current_generation']('fixture', 'dev', app, 49118, generation.name)
            record(current_generation)
            subprocess.run(shlex.split(captured.pop()), check=True, capture_output=True)
            next_generation = self.generation('20260910' if checked == 0 else '20260911', 3 + checked)
            record(next_generation)
            subprocess.run(shlex.split(captured.pop()), check=True, capture_output=True)
            scope['schedule_guest_deploy_cache_prune']('fixture')
            outer = next(line for line in captured.pop().splitlines() if line.startswith('nohup '))
            decoded = base64.b64decode(shlex.split(shlex.split(outer)[3])[2]).decode()
            invocation = next(line for line in decoded.splitlines() if line.strip().startswith('python3 -c '))
            subprocess.run(shlex.split(invocation.split(' || ', 1)[0]), check=True, capture_output=True)
            self.assertTrue(self.active.exists() if checked == 0 else prior.exists())
            self.assertTrue(next_generation.exists())
            scope['reclaim_guest_generations_for_space']('fixture')
            invocation = next(line for line in captured.pop().splitlines() if line.startswith('python3 -c '))
            subprocess.run(shlex.split(invocation.split(' || ', 1)[0]), check=True, capture_output=True)
            self.assertTrue(next_generation.exists())
            prior = next_generation
            checked += 1
        self.assertEqual(checked, 2)

    def test_success_schedules_cleanup_and_unverified_failure_preserves_bundles_in_both_paths(self):
        script = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        checked = 0
        for block in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", script, re.S):
            tree = ast.parse(block)
            for node in ast.walk(tree):
                if not isinstance(node, ast.Try) or not node.handlers:
                    continue
                handler = node.handlers[0]
                if not any(isinstance(item, ast.Assign) and any(
                        isinstance(target, ast.Name) and target.id == 'failure_summary'
                        for target in item.targets) for item in handler.body):
                    continue
                success_index = next((index for index, item in enumerate(node.body)
                    if isinstance(item, ast.Expr) and isinstance(item.value, ast.Call)
                    and item.value.args and isinstance(item.value.args[0], ast.JoinedStr)
                    and any(isinstance(value, ast.Constant) and 'guest deploy succeeded in' in str(value.value)
                            for value in item.value.args[0].values)), None)
                if success_index is None:
                    continue
                calls = []
                scope = dict(elapsed_ms=1, guest_lock_acquired=True, vm_name='fixture', slug='dev',
                    guest={}, device_id='fixture-device', device_name='fixture-name', results=[],
                    release_guest_deploy_lock=lambda *args: calls.append('release'),
                    prune_guest_demo_source_bundles=lambda *args: calls.append('source-audit'),
                    schedule_guest_deploy_cache_prune=lambda *args: calls.append('schedule'),
                    print=lambda *args, **kwargs: None)
                exec(compile(ast.Module(body=node.body[success_index:], type_ignores=[]),
                             '<successful-deploy-tail>', 'exec'), scope)
                self.assertEqual(calls, ['release', 'source-audit', 'schedule'])
                self.assertFalse(scope['guest_lock_acquired'])
                calls.clear()
                scope.update(supervised_promote_attempted=True, guest_lock_acquired=True,
                    supervisor_port=1, requested_generation_id='unverified', failure_summary='failure',
                    promotion_requires_recovery=lambda *args: False,
                    sys=type('FixtureSys', (), {'stderr': io.StringIO()})())
                guard = next(item for item in handler.body if isinstance(item, ast.If)
                             and 'promotion_requires_recovery' in ast.unparse(item.test))
                with self.assertRaises(SystemExit):
                    exec(compile(ast.Module(body=[guard], type_ignores=[]),
                                 '<unverified-failure>', 'exec'), scope)
                self.assertEqual(calls, ['release'])
                self.assertTrue(self.active.exists())
                self.assertTrue(self.old.exists())
                checked += 1
        self.assertEqual(checked, 2)

    def test_retired_backup_uses_live_session_and_recheck_guards(self):
        backup = self.root / 'backups' / 'Aglit AI-deploy-20260901-120000-dev-base.app'
        (backup / 'Contents/Resources').mkdir(parents=True)
        (backup / 'Contents/Resources/app.asar').write_bytes(b'archive')
        os.utime(backup, (1, 1))
        for refs in ('n' + str(backup) + '/mapped-binary', str(backup) + '/cwd'):
            self.run_prune(include_retired_artifacts=True, get_references=lambda: refs)
            self.assertTrue(backup.exists())
        refs = iter(['', str(backup) + '/new-bridge'])
        self.run_prune(include_retired_artifacts=True, get_references=lambda: next(refs))
        self.assertTrue(backup.exists())
        link = self.history.parents[1] / 'native-runtime'
        link.symlink_to(backup / 'Contents/Resources/app.asar')
        self.run_prune(include_retired_artifacts=True)
        self.assertTrue(backup.exists())
        link.unlink()
        self.run_prune(include_retired_artifacts=True)
        self.assertFalse(backup.exists())
        self.assertTrue(self.active.exists())

    def test_retired_artifacts_preserve_deploy_locks_and_embedded_history(self):
        stage = self.root / 'deploy-20260901-120000-dev-base.stage'
        (stage / 'Aglit AI.app/Contents/MacOS/.codex-home').mkdir(parents=True)
        (stage / 'Aglit AI.app/Contents/MacOS/.codex-home/history.jsonl').write_text('keep')
        os.utime(stage, (1, 1))
        self.run_prune(include_retired_artifacts=True)
        self.assertTrue(stage.exists())
        (self.root / '.guest-deploy-lock-fixture').mkdir()
        with self.assertRaisesRegex(RuntimeError, 'deployment in progress'):
            self.run_prune(include_retired_artifacts=True)
        self.assertTrue(stage.exists())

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
                subprocess.run(['/bin/bash', '-n'], input=captured[0], text=True, check=True)
                installer = next(line for line in captured[0].splitlines()
                                 if line.startswith('python3 -c '))
                arguments = shlex.split(installer)
                compile(arguments[2], '<installer-wrapper>', 'exec')
                with mock.patch('sys.argv', ['collector'] + arguments[3:]), mock.patch.object(
                        retention, 'install_schedule', return_value={'installed': True}) as install:
                    with contextlib.redirect_stdout(io.StringIO()):
                        retention.main()
                install.assert_called_once_with(self.root, helper, keep=max(
                    1, int(os.environ.get('AGLIT_MANAGED_GENERATIONS_KEEP', '1'))))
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
