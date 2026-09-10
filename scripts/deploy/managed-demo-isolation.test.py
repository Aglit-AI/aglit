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
