import importlib.util
import json
from pathlib import Path
import struct
import re
import tempfile
import unittest
from unittest.mock import Mock

SPEC = importlib.util.spec_from_file_location('demo_isolation', Path(__file__).with_name('managed-demo-isolation.py'))
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class DemoIsolationTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.home = Path(self.temporary.name)
        self.app = self.home / 'Aglit AI.app'
        self.resources = self.app / 'Contents/Resources'
        self.resources.mkdir(parents=True)
        self.run = Mock(return_value=Mock(returncode=0, stdout='0 valid identities found'))

    def audit(self):
        return MODULE.audit_demo_guest(self.home, self.app, self.run)

    def test_preserves_demo_artifacts_in_historically_named_empty_repo(self):
        root = self.home / 'Projects/aglit-ai'
        (root / '.git').mkdir(parents=True)
        (root / '.git/config').write_text('[core]\nrepositoryformatversion=0\n')
        (root / 'demo.html').write_text('demo')
        self.assertTrue(self.audit()['demoIsolationVerified'])
        self.assertTrue((root / 'demo.html').exists())

    def test_source_checkout_and_remote_are_denied_without_returning_content(self):
        root = self.home / 'Projects/renamed-repo'
        (root / 'packages/desktop-app/api/src').mkdir(parents=True)
        (root / '.git').mkdir()
        (root / '.git/config').write_text('url=https://secret-marker@github.com/aglit-ai/aglit-ai.git')
        result = self.audit()
        self.assertIn('proprietary_source_checkout', result['findings'])
        self.assertIn('proprietary_repository_remote', result['findings'])
        self.assertNotIn('secret-marker', json.dumps(result))

    def test_production_identity_denied_personal_development_permitted(self):
        self.run.return_value.stdout = 'Developer ID Application: Aglit AI, Inc.'
        self.assertIn('production_signing_identity', self.audit()['findings'])
        self.run.return_value.stdout = 'Apple Development: Allen Wang'
        self.assertTrue(self.audit()['demoIsolationVerified'])

    def test_first_party_maps_blocked_third_party_maps_permitted(self):
        dependency = self.resources / 'node_modules/node-pty'
        dependency.mkdir(parents=True)
        (dependency / 'third-party.js.map').write_text('{}')
        self.assertTrue(self.audit()['demoIsolationVerified'])
        (self.resources / 'api.js.map').write_text('{}')
        self.assertIn('first_party_source_map', self.audit()['findings'])

    def test_asar_source_maps_blocked_and_unreadable_archive_fails_closed(self):
        header = json.dumps({'files': {'api.js.map': {'size': 1}}}).encode()
        archive = self.resources / 'app.asar'
        archive.write_bytes(struct.pack('<IIII', 4, len(header) + 8, len(header) + 4, len(header)) + header)
        self.assertIn('first_party_source_map', self.audit()['findings'])
        archive.write_bytes(b'bad-header')
        self.assertIn('runtime_archive_inventory_unavailable', self.audit()['findings'])

    def test_replacement_preflight_retains_pending_source_but_never_allows_keys_or_checkouts(self):
        (self.resources / 'api.ts').write_text('old source')
        result = MODULE.audit_demo_guest(self.home, self.app, self.run, clean_replacement_preflight=True)
        self.assertFalse(result['demoIsolationVerified'])
        self.assertTrue(result['cleanReplacementRequired'])
        self.run.return_value.stdout = 'Developer ID Application: Aglit AI, Inc.'
        denied = MODULE.audit_demo_guest(self.home, self.app, self.run, clean_replacement_preflight=True)
        self.assertFalse(denied['demoIsolationVerified'])
        self.assertNotIn('cleanReplacementRequired', denied)
        self.run.return_value.stdout = ''
        (self.home / 'Projects/repo/packages/desktop-app/api/src').mkdir(parents=True)
        denied = MODULE.audit_demo_guest(self.home, self.app, self.run, clean_replacement_preflight=True)
        self.assertNotIn('cleanReplacementRequired', denied)

    def test_plain_workspace_package_source_is_removed_before_bundle_verifies(self):
        package = self.resources / 'app/node_modules/@aglit-ai/shared-ui'
        (package / 'src').mkdir(parents=True)
        (package / 'dist').mkdir()
        (package / 'src/Login.tsx').write_text('private source marker')
        (package / 'dist/index.js.map').write_text('{}')
        (package / 'dist/index.js').write_text('module.exports = {}')
        (package / 'dist/index.d.ts').write_text('export {}')
        dependency = package / 'node_modules/third-party'
        dependency.mkdir(parents=True)
        (dependency / 'index.ts').write_text('third party')
        before = MODULE.audit_bundle(self.app)
        self.assertFalse(before['bundleIsolationVerified'])
        self.assertIn('first_party_typescript_source', before['findings'])
        self.assertIn('first_party_source_map', before['findings'])
        result = MODULE.strip_bundle_source(self.app)
        self.assertTrue(result['bundleIsolationVerified'])
        self.assertEqual(result['removedFiles'], 2)
        self.assertEqual((package / 'dist/index.js').read_text(), 'module.exports = {}')
        self.assertTrue((package / 'dist/index.d.ts').exists())
        self.assertTrue((dependency / 'index.ts').exists())
        self.run.assert_not_called()  # Local bundle gate never inventories deployer secrets/home.

    def test_asar_first_party_dependency_source_cannot_hide_under_node_modules(self):
        header = json.dumps({'files': {'node_modules': {'files': {'@aglit-ai': {'files': {
            'sdk': {'files': {'src': {'files': {'client.ts': {'size': 1}}}}}
        }}}}}}).encode()
        (self.resources / 'app.asar').write_bytes(
            struct.pack('<IIII', 4, len(header) + 8, len(header) + 4, len(header)) + header)
        self.assertIn('first_party_typescript_source', MODULE.audit_bundle(self.app)['findings'])
        self.assertFalse(MODULE.strip_bundle_source(self.app)['bundleIsolationVerified'])

    def test_first_party_symlink_cannot_hide_source_in_third_party_location(self):
        hidden = self.resources / 'app/node_modules/vendor-package'
        hidden.mkdir(parents=True)
        (hidden / 'client.ts').write_text('private source')
        scope = self.resources / 'app/node_modules/@aglit-ai'
        scope.mkdir()
        (scope / 'sdk').symlink_to(hidden, target_is_directory=True)
        result = MODULE.strip_bundle_source(self.app)
        self.assertFalse(result['bundleIsolationVerified'])
        self.assertIn('runtime_first_party_directory_symlink', result['findings'])
        self.assertEqual((hidden / 'client.ts').read_text(), 'private source')

    def test_installed_generation_cannot_be_stripped(self):
        with self.assertRaises(ValueError):
            MODULE.strip_bundle_source('/Applications/.aglit-deploys/generations/current/Aglit AI.app')

    def test_external_symlink_is_rejected_before_stripping(self):
        private_source = self.home / 'private.ts'
        private_source.write_text('do not modify')
        (self.resources / 'private.ts').symlink_to(private_source)
        result = MODULE.strip_bundle_source(self.app)
        self.assertFalse(result['bundleIsolationVerified'])
        self.assertIn('runtime_external_or_broken_symlink', result['findings'])
        self.assertEqual(private_source.read_text(), 'do not modify')

    def test_bundle_gate_cli_fails_closed_and_strip_requires_explicit_path(self):
        import subprocess
        source = self.resources / 'app/node_modules/@aglit-ai/sdk/src/client.ts'
        source.parent.mkdir(parents=True)
        source.write_text('source')
        script = str(Path(__file__).with_name('managed-demo-isolation.py'))
        denied = subprocess.run(['python3', script, '--bundle-only', str(self.app)], capture_output=True, text=True)
        self.assertEqual(denied.returncode, 1)
        self.assertFalse(json.loads(denied.stdout)['bundleIsolationVerified'])
        self.assertTrue(source.exists())
        stripped = subprocess.run(['python3', script, '--strip-source', str(self.app)], capture_output=True, text=True)
        self.assertEqual(stripped.returncode, 0)
        self.assertEqual(json.loads(stripped.stdout)['removedFiles'], 1)
        self.assertFalse(source.exists())

    def test_replacement_mode_requires_local_signed_proof_and_stage_checks_stay_strict(self):
        import base64
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        functions = re.findall(r'^def verify_guest_demo_isolation\(.*?(?=^def )', source, re.MULTILINE | re.DOTALL)
        for function in functions:
            call = Mock(return_value=Mock(stdout=b'{"demoIsolationVerified":false,"cleanReplacementRequired":true}'))
            namespace = {'tart_python': call, 'base64': base64, 'json': json}
            exec(function, namespace)
            guest = {'sourceAccess': 'demo-only', 'demoIsolationScriptBase64': base64.b64encode(b'audit').decode()}
            with self.assertRaisesRegex(RuntimeError, 'locally audited'):
                namespace['verify_guest_demo_isolation']('vm', guest, replacement_preflight=True)
            call.assert_not_called()
            guest['demoCleanReplacementVerified'] = True
            namespace['verify_guest_demo_isolation']('vm', guest, replacement_preflight=True)
            self.assertTrue(guest['demoSourceRemediationRequired'])
            self.assertEqual(call.call_args.args[1], ['--clean-replacement-preflight'])
            namespace['verify_guest_demo_isolation']('vm', guest, '/staged/Aglit AI.app')
            self.assertEqual(call.call_args.args[1], ['/staged/Aglit AI.app'])

    def test_canonical_repair_uses_verified_handoff_after_strict_generation_audit(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        functions = re.findall(r'^def complete_guest_demo_replacement\(.*?(?=^def )', source, re.MULTILINE | re.DOTALL)
        for function in functions:
            events = []
            namespace = {'allow_active_webrtc_promotion': True, 'target_app': '/canonical/Aglit AI.app'}
            for name in ['verify_guest_demo_isolation', 'set_managed_supervisor_app_path',
                         'restart_supervisor', 'verify_managed_supervisor_handoff',
                         'refresh_guest_canonical_app_from_generation_if_supervisor_not_canonical']:
                namespace[name] = lambda *args, name=name: events.append((name, args))
            namespace['preflight_managed_supervisor_handoff'] = lambda *args: {'candidateBuild': {'supervisorFingerprint': 'verified'}}
            exec(function, namespace)
            guest = {'sourceAccess': 'demo-only', 'demoSourceRemediationRequired': True}
            namespace['complete_guest_demo_replacement']('vm', guest, '/generation/Aglit AI.app', 'generation', '/backup.app')
            self.assertEqual(events[0][0], 'verify_guest_demo_isolation')
            self.assertEqual(events[0][1][2], '/generation/Aglit AI.app')
            names = [name for name, args in events]
            self.assertLess(names.index('verify_managed_supervisor_handoff'), names.index('refresh_guest_canonical_app_from_generation_if_supervisor_not_canonical'))
            self.assertEqual(events[-1][0], 'verify_guest_demo_isolation')
            self.assertEqual(events[-1][1][2], '/canonical/Aglit AI.app')
            self.assertEqual(names.count('restart_supervisor'), 2)

    def test_both_deploy_adapters_require_audit_for_demo_classification(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        functions = re.findall(r'^def verify_guest_demo_isolation\(.*?(?=^def )', source, re.MULTILINE | re.DOTALL)
        self.assertEqual(len(functions), 2)
        for function in functions:
            call = Mock()
            namespace = {'tart_python': call}
            exec(function, namespace)
            namespace['verify_guest_demo_isolation']('vm', {'sourceAccess': 'engineering'})
            call.assert_not_called()
            with self.assertRaisesRegex(RuntimeError, 'audit is missing'):
                namespace['verify_guest_demo_isolation']('vm', {'sourceAccess': 'demo-only'})
        self.assertEqual(source.count('verify_guest_demo_isolation(vm_name, guest, stage_app)'), 2)


if __name__ == '__main__':
    unittest.main()
