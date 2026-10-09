"""Controller launch payloads must not pin disposable serving generations."""
import ast
import base64
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = Path(__file__).parent
spec = importlib.util.spec_from_file_location('retention', HERE / 'managed-macos-deploy-retention.py')
retention = importlib.util.module_from_spec(spec)
spec.loader.exec_module(retention)
OWNER_FILES = (
    'electron/runtime-supervisor.js', 'electron/runtime-generation-supervisor.js',
    'api/src/services/core/sqlite-storage-worker.cjs',
    'api/src/services/core/sqlite-task-list-index.cjs',
)


class ControllerPayloadTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve() / '.aglit-deploys'
        self.source = self.root / 'generations/deploy-20261007-031840-test/Aglit AI.app'
        self.artifacts = self.source / 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app'
        self.artifacts.mkdir(parents=True)
        (self.source / 'Contents/Resources/app.asar').write_bytes(b'fixture sealed archive')
        (self.source / 'Contents/MacOS').mkdir()
        (self.source / 'Contents/MacOS/Aglit AI').write_bytes(b'fixture owner')
        entries = []
        for name in OWNER_FILES:
            artifact = self.artifacts / name
            artifact.parent.mkdir(parents=True, exist_ok=True)
            artifact.write_text('exact ' + name)
            entries.append(dict(path=name, sha256=retention.file_digest(artifact)))
        self.manifest = self.artifacts / 'build-info.json'
        self.manifest.write_text(json.dumps(dict(
            buildId='verified-build', fingerprint='verified-fingerprint',
            gitCommit='a' * 40, dirty=False, files=entries)))
        # Fixtures emulate the native verifier. Native signing is a release acceptance gate.
        self.signing = mock.patch.object(retention, 'signed_bundle_identity', side_effect=lambda app: {
            'cdHash': 'fixture-signature', 'archiveSha256': retention.file_digest(
                Path(app) / 'Contents/Resources/app.asar')})
        self.signing.start()
        self.addCleanup(self.signing.stop)

    def prepare(self, **options):
        return Path(retention.prepare_controller_payload(
            self.root, self.source, copy=lambda a, b: shutil.copytree(a, b, symlinks=True), **options))

    def test_stable_payload_survives_normal_retirement_of_source_without_moving_history(self):
        current = self.root / 'current/test.app-path'
        current.parent.mkdir()
        current.write_text(str(self.source))
        history = self.root.parent / 'history.jsonl'
        history.write_text('existing native history')
        destination = self.prepare()
        self.assertTrue(destination.is_relative_to(self.root / 'controllers'))
        self.assertFalse(destination.is_relative_to(self.root / 'generations'))
        self.assertEqual(self.prepare(), destination)
        self.assertEqual(current.read_text(), str(self.source))
        shutil.rmtree(self.source.parent)  # Models retirement only after runtime handoff.
        self.assertEqual(retention.controller_bundle_identity(destination)['manifestSha256'],
                         destination.parent.name)
        self.assertEqual(history.read_text(), 'existing native history')

    def test_manifest_corruption_duplicate_and_dirty_source_fail_before_copy(self):
        original = self.manifest.read_bytes()
        for damage in ('hash', 'duplicate', 'dirty', 'missing'):
            with self.subTest(damage=damage):
                data = json.loads(original)
                if damage == 'hash': data['files'][0]['sha256'] = '0' * 64
                if damage == 'duplicate': data['files'].append(data['files'][0])
                if damage == 'dirty': data['dirty'] = True
                if damage == 'missing': data['files'].pop()
                self.manifest.write_text(json.dumps(data))
                with self.assertRaises(RuntimeError):
                    self.prepare()
                self.assertFalse((self.root / 'controllers').exists())
        self.manifest.write_bytes(original)

    def test_invalid_signature_does_not_publish_controller(self):
        with mock.patch.object(retention, 'signed_bundle_identity',
                               side_effect=RuntimeError('native signature rejected')):
            with self.assertRaisesRegex(RuntimeError, 'signature rejected'):
                self.prepare()
        self.assertTrue(self.source.exists())
        self.assertFalse((self.root / 'controllers').exists())

    def test_copy_failure_or_mutation_preserves_source_and_cleans_only_temporary_copy(self):
        def fail(a, b):
            b.mkdir()
            (b / 'partial').write_text('partial')
            raise OSError('clone failed')
        with self.assertRaisesRegex(OSError, 'clone failed'):
            retention.prepare_controller_payload(self.root, self.source, copy=fail)
        self.assertEqual(list((self.root / 'controllers').iterdir()), [])
        self.assertTrue(self.source.exists())

        def mutate(a, b):
            shutil.copytree(a, b)
            (b / 'Contents/Resources/app.asar').write_bytes(b'changed archive')
        with self.assertRaisesRegex(RuntimeError, 'changed during copy'):
            retention.prepare_controller_payload(self.root, self.source, copy=mutate)
        self.assertEqual(list((self.root / 'controllers').iterdir()), [])
        self.assertTrue(self.source.exists())

    def test_existing_corrupt_controller_is_not_overwritten(self):
        destination = self.prepare()
        archive = destination / 'Contents/Resources/app.asar'
        archive.write_bytes(b'damaged existing controller')
        with self.assertRaisesRegex(RuntimeError, 'differs'):
            self.prepare()
        self.assertEqual(archive.read_bytes(), b'damaged existing controller')
        self.assertTrue(self.source.exists())

    @unittest.skipUnless(sys.platform == 'darwin', 'APFS clone command is macOS-specific')
    def test_actual_native_clone_keeps_source_and_verified_copy(self):
        destination = Path(retention.prepare_controller_payload(self.root, self.source))
        self.assertEqual(retention.controller_bundle_identity(destination),
                         retention.controller_bundle_identity(self.source))
        self.assertTrue(self.source.exists())

    def test_cli_rejects_combined_promotion_and_prune_before_storage_changes(self):
        for flags in (['--apply'], ['--record-current-app', str(self.source)],
                      ['--repair-missing-rollback']):
            result = subprocess.run([sys.executable, '-B', str(HERE / 'managed-macos-deploy-retention.py'),
                '--deploy-root', str(self.root), '--prepare-controller-app', str(self.source), *flags],
                capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)
            self.assertIn('Controller preparation cannot', result.stderr)
            self.assertFalse((self.root / 'controllers').exists())
            self.assertFalse((self.root / '.generation-retention.lock').exists())

    def test_storage_symlink_and_embedded_sessions_fail_closed(self):
        (self.root / 'controllers').symlink_to(self.root / 'generations', target_is_directory=True)
        with self.assertRaisesRegex(RuntimeError, 'symlink'):
            self.prepare()
        (self.root / 'controllers').unlink()
        (self.source / '.codex-home').mkdir()
        with self.assertRaisesRegex(RuntimeError, 'session data'):
            self.prepare()
        self.assertTrue(self.source.exists())

    def fanouts(self):
        source = (HERE / 'deploy-remote-mac-app.sh').read_text()
        blocks = [block for block in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", source, re.S)
                  if 'def build_http_signature_payload()' in block]
        self.assertEqual(len(blocks), 2)
        for block in blocks:
            namespace = dict(base64=base64, os=os, re=re, json=json,
                             deploy_root=str(self.root), managed_macos_retention_script_b64=base64.b64encode(b'fixture').decode())
            for node in ast.parse(block).body:
                if isinstance(node, ast.FunctionDef) and node.name in (
                        'prepare_guest_controller_app', 'set_managed_supervisor_app_path',
                        'install_guest_managed_launch_agent'):
                    exec(compile(ast.Module(body=[node], type_ignores=[]), '<actual-fanout>', 'exec'), namespace)
            yield namespace

    def controller_retention_fixture(self):
        old = self.prepare()
        data = json.loads(self.manifest.read_bytes())
        data['buildId'] = 'next-verified-build'
        self.manifest.write_text(json.dumps(data))
        new = self.prepare()
        os.utime(old.parent, (1, 1))
        os.utime(new.parent, (2, 2))
        marker = self.root / 'current/test.app-path'
        marker.parent.mkdir()
        marker.write_text(str(self.source))
        return old, new

    def test_retired_controller_copy_collected_only_after_owner_and_launcher_release(self):
        import contextlib
        import io
        import plistlib
        old, new = self.controller_retention_fixture()
        home = self.root.parent / 'paused-home'
        plist = home / 'Library/LaunchAgents/ai.aglit.desktop.managed.plist'
        plist.parent.mkdir(parents=True)
        plist.write_bytes(plistlib.dumps(dict(ProgramArguments=[str(old / 'Contents/MacOS/Aglit AI')])))
        options = dict(apply=True, keep=1, min_age_seconds=60, homes=[], now=10000,
                       include_retired_artifacts=True)
        with mock.patch.object(Path, 'home', return_value=home), contextlib.redirect_stdout(io.StringIO()):
            retention.prune(self.root, get_references=lambda: '', **options)
            self.assertTrue(old.exists())  # Explicitly paused launcher still owns restart bytes.
            plist.write_bytes(plistlib.dumps(dict(ProgramArguments=[str(new / 'Contents/MacOS/Aglit AI')])))
            retention.prune(self.root, get_references=lambda: str(old / 'Contents/MacOS/Aglit AI'), **options)
            self.assertTrue(old.exists())  # Running/open-file inventory still protects the old owner.
            retention.prune(self.root, get_references=lambda: '', **options)
            self.assertFalse(old.parent.exists())
            self.assertTrue(new.exists())
            self.assertTrue(self.source.exists())

    def test_paused_legacy_launcher_preserves_selected_generation_and_backup_until_handoff(self):
        import contextlib
        import io
        import plistlib
        new = self.root / 'generations/deploy-20261007-082000-test/Aglit AI.app'
        shutil.copytree(self.source, new)
        marker = self.root / 'current/test.app-path'
        marker.parent.mkdir()
        marker.write_text(str(new))
        backup = self.root / 'backups/Aglit AI-deploy-20261007-031840-test.app'
        shutil.copytree(self.source, backup)
        os.utime(self.source.parent, (1, 1))
        os.utime(new.parent, (2, 2))
        os.utime(backup, (1, 1))
        home = self.root.parent / 'paused-home'
        plist = home / 'Library/LaunchAgents/ai.aglit.desktop.managed.plist'
        plist.parent.mkdir(parents=True)
        options = dict(apply=True, keep=1, min_age_seconds=60, homes=[], now=10000,
                       include_retired_artifacts=True, get_references=lambda: '')
        with mock.patch.object(Path, 'home', return_value=home), contextlib.redirect_stdout(io.StringIO()):
            for selected in (self.source, backup):
                plist.write_bytes(plistlib.dumps(dict(
                    ProgramArguments=[str(selected / 'Contents/MacOS/Aglit AI')],
                    EnvironmentVariables=dict(AGLIT_DISABLE_TASK_RESUMPTION='1'))))
                retention.prune(self.root, **options)
                self.assertTrue(selected.exists())
                self.assertTrue(retention.references_path(retention.current_references(self.root), selected))
                # Recreate the other old candidate if a prior pass collected it.
                other = backup if selected == self.source else self.source
                if not other.exists():
                    shutil.copytree(new, other)
                    os.utime(other if other == backup else other.parent, (1, 1))
            plist.write_bytes(plistlib.dumps(dict(ProgramArguments=[str(new / 'Contents/MacOS/Aglit AI')],
                EnvironmentVariables=dict(AGLIT_DISABLE_TASK_RESUMPTION='1'))))
            retention.prune(self.root, **options)
            self.assertFalse(self.source.parent.exists())
            self.assertFalse(backup.exists())
            self.assertTrue(new.exists())
            self.assertEqual(marker.read_text(), str(new))

    def test_malformed_or_symlink_selected_launcher_fails_before_any_pruning(self):
        import plistlib
        new = self.root / 'generations/deploy-20261007-082000-test/Aglit AI.app'
        shutil.copytree(self.source, new)
        marker = self.root / 'current/test.app-path'
        marker.parent.mkdir()
        marker.write_text(str(new))
        home = self.root.parent / 'paused-home'
        plist = home / 'Library/LaunchAgents/ai.aglit.desktop.managed.plist'
        plist.parent.mkdir(parents=True)
        selected = self.source / 'Contents/MacOS/Aglit AI'
        alias = self.root / 'generations/deploy-20261007-090000-alias'
        alias.symlink_to(self.source.parent, target_is_directory=True)
        unknown = self.root / 'unknown/Aglit AI.app'
        shutil.copytree(self.source, unknown)
        cases = ([], 'not-an-argument-array', [1], ['relative/Contents/MacOS/Aglit AI'],
                 [str(self.root)], [str(self.source / 'Contents/MacOS/missing')],
                 [str(alias / 'Aglit AI.app/Contents/MacOS/Aglit AI')],
                 [str(unknown / 'Contents/MacOS/Aglit AI')])
        with mock.patch.object(Path, 'home', return_value=home):
            for arguments in cases:
                with self.subTest(arguments=arguments):
                    plist.write_bytes(plistlib.dumps(dict(ProgramArguments=arguments)))
                    with self.assertRaises(RuntimeError):
                        retention.prune(self.root, apply=True, keep=1, homes=[], now=10000,
                                        include_retired_artifacts=True, get_references=lambda: '')
                    self.assertTrue(self.source.exists())
            plist.write_bytes(plistlib.dumps(dict(ProgramArguments=[str(selected)])))
            archive = self.source / 'Contents/Resources/app.asar'
            archive.write_bytes(b'')
            with self.assertRaises(RuntimeError):
                retention.current_references(self.root)
            archive.unlink()
            archive.symlink_to(new / 'Contents/Resources/app.asar')
            with self.assertRaises(RuntimeError):
                retention.current_references(self.root)
            archive.unlink()
            archive.write_bytes(b'restored fixture archive')
            selected.unlink()
            selected.symlink_to(new / 'Contents/MacOS/Aglit AI')
            with self.assertRaises(RuntimeError):
                retention.current_references(self.root)
            self.assertEqual(marker.read_text(), str(new))

    def test_both_actual_owner_writers_select_controller_copy_and_preserve_pause_environment(self):
        destination = self.prepare()
        home = self.root.parent / 'home'
        plist = home / 'Library/LaunchAgents/ai.aglit.desktop.managed.plist'
        plist.parent.mkdir(parents=True)
        import plistlib
        for namespace in self.fanouts():
            plist.write_bytes(plistlib.dumps(dict(ProgramArguments=[str(self.source / 'Contents/MacOS/Aglit AI'), '--runtime-supervisor'],
                EnvironmentVariables=dict(AGLIT_DISABLE_TASK_RESUMPTION='1', retained='value'))))
            calls = []
            def transport(vm, argv, script, **kw):
                calls.append(argv)
                if '--prepare-controller-app' in argv:
                    return subprocess.CompletedProcess([], 0, json.dumps(dict(controllerAppPath=str(destination))).encode())
                with mock.patch.dict(os.environ, HOME=str(home)), mock.patch.object(sys, 'argv', ['fixture', *argv]):
                    exec(compile(script, '<actual-plist-writer>', 'exec'), {})
                return subprocess.CompletedProcess([], 0, b'')
            namespace['supervisor_python'] = transport
            namespace['set_managed_supervisor_app_path']('owned-fixture', str(self.source))
            after = plistlib.loads(plist.read_bytes())
            self.assertEqual(after['ProgramArguments'][0], str(destination / 'Contents/MacOS/Aglit AI'))
            self.assertEqual(after['ProgramArguments'][1], '--runtime-supervisor')
            self.assertEqual(after['EnvironmentVariables']['AGLIT_DISABLE_TASK_RESUMPTION'], '1')
            self.assertEqual(after['EnvironmentVariables']['retained'], 'value')
            self.assertEqual(calls[0][-1], str(self.source))
            self.assertTrue(self.source.exists())

    def test_both_installers_stop_before_launcher_changes_when_preparation_fails(self):
        for namespace in self.fanouts():
            namespace['supervisor_python'] = mock.Mock(side_effect=RuntimeError('signature rejected'))
            namespace['tart_shell'] = mock.Mock()
            with self.assertRaisesRegex(RuntimeError, 'signature rejected'):
                namespace['install_guest_managed_launch_agent'](
                    'owned-fixture', str(self.source), 'device', 'name', False, False, [],
                    preserve_running_supervisor=True)
            namespace['tart_shell'].assert_not_called()


if __name__ == '__main__':
    unittest.main()
