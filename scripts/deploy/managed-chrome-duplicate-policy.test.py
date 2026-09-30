import base64
import hashlib
import json
import plistlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


class ManagedChromePolicyTests(unittest.TestCase):
    def run_policy(self, *, disabled=False, valid=True):
        source = Path(__file__).with_name('bootstrap-remote-mac-vm.sh').read_text()
        code = source.split("<<'POLICY_PY'\n", 1)[1].split('\nPOLICY_PY', 1)[0]
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            bundle = root / 'chrome-extension-managed' / 'unpacked'
            bundle.mkdir(parents=True)
            key = b'fixture-public-key'
            alphabet = 'abcdefghijklmnop'
            extension_id = ''.join(alphabet[x >> 4] + alphabet[x & 15] for x in hashlib.sha256(key).digest()[:16])
            (bundle / 'manifest.json').write_text(json.dumps({'name': 'Aglit AI', 'key': base64.b64encode(key if valid else b'wrong').decode()}))
            chrome = root / 'Library/Application Support/Google/Chrome/Default'
            chrome.mkdir(parents=True)
            record = {'path': str(bundle), 'location': 4}
            if disabled:
                record['disable_reasons'] = [1]
            (chrome / 'Secure Preferences').write_text(json.dumps({'extensions': {'settings': {extension_id: record}}}))
            policy = root / 'policy.plist'
            output = root / 'output.plist'
            policy.write_bytes(plistlib.dumps({'ExtensionSettings': {'unrelated': {'installation_mode': 'allowed'}}}))
            code = code.replace('policy_path = "/Library/Preferences/com.google.Chrome.plist"', f'policy_path = {str(policy)!r}')
            code = code.replace('tmp_path = "/tmp/com.google.Chrome.aglit-file-url-policy.plist"', f'tmp_path = {str(output)!r}')
            with patch('os.path.expanduser', side_effect=lambda p: str(root / p.removeprefix('~/'))), patch('subprocess.run'), patch('builtins.print'):
                exec(compile(code, '<bootstrap-policy>', 'exec'), {})
            return plistlib.loads(output.read_bytes())['ExtensionSettings'], extension_id

    def test_verified_enabled_managed_copy_retires_only_known_legacy_copies(self):
        settings, managed = self.run_policy()
        self.assertEqual(settings['bbobmchijgohbkajmidhccpdgmdfinno']['installation_mode'], 'blocked')
        self.assertTrue(settings[managed]['file_url_navigation_allowed'])
        self.assertNotIn('installation_mode', settings[managed])
        self.assertEqual(settings['unrelated'], {'installation_mode': 'allowed'})

    def test_disabled_or_wrong_identity_never_disables_legacy_controller(self):
        for kwargs in ({'disabled': True}, {'valid': False}):
            with self.subTest(kwargs=kwargs):
                settings, _ = self.run_policy(**kwargs)
                self.assertNotIn('installation_mode', settings['bbobmchijgohbkajmidhccpdgmdfinno'])


if __name__ == '__main__':
    unittest.main()
