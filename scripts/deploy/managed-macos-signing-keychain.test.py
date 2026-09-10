import base64
import importlib.util
import os
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import Mock, patch

SPEC = importlib.util.spec_from_file_location('managed_signing', Path(__file__).with_name('managed-macos-signing-keychain.py'))
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)
IDENTITY = 'Developer ID Application: Example (TEAM)'


class ManagedSigningTest(unittest.TestCase):
    def test_verified_keychain_is_private_and_does_not_change_user_defaults(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(Path, 'home', return_value=Path(directory)), \
                patch.dict(os.environ, {'AGLIT_MANAGED_SIGNING_KEYCHAIN_B64': base64.b64encode(b'test-keychain').decode()}), \
                patch.object(MODULE.subprocess, 'run', side_effect=[Mock(returncode=0), Mock(returncode=0, stdout=f'1) "{IDENTITY}"')]) as run:
            self.assertTrue(MODULE.seed_signing_keychain(IDENTITY)['identityVerified'])
            target = Path(directory) / 'Library/Keychains/aglit-signing.keychain-db'
            self.assertEqual(target.read_bytes(), b'test-keychain')
            self.assertEqual(target.stat().st_mode & 0o777, 0o600)
            self.assertEqual([call.args[0][1] for call in run.call_args_list], ['unlock-keychain', 'find-identity'])
            self.assertEqual(list(target.parent.glob('.aglit-signing-import-*')), [])

    def test_existing_keychain_is_never_replaced(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(Path, 'home', return_value=Path(directory)), patch.object(MODULE.subprocess, 'run') as run:
            target = Path(directory) / 'Library/Keychains/aglit-signing.keychain-db'
            target.parent.mkdir(parents=True)
            target.write_bytes(b'existing')
            self.assertTrue(MODULE.seed_signing_keychain(IDENTITY)['preservedExisting'])
            self.assertEqual(target.read_bytes(), b'existing')
            run.assert_not_called()

    def test_unusable_identity_does_not_leave_credentials_on_disk(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(Path, 'home', return_value=Path(directory)), \
                patch.dict(os.environ, {'AGLIT_MANAGED_SIGNING_KEYCHAIN_B64': base64.b64encode(b'test-keychain').decode()}), \
                patch.object(MODULE.subprocess, 'run', side_effect=[Mock(returncode=0), Mock(returncode=0, stdout='0 valid identities found')]):
            with self.assertRaisesRegex(RuntimeError, 'lacks the requested'):
                MODULE.seed_signing_keychain(IDENTITY)
            self.assertEqual(list((Path(directory) / 'Library/Keychains').iterdir()), [])

    def test_both_adapters_keep_credentials_out_of_remote_arguments(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        functions = re.findall(r'^def seed_guest_signing_keychain\(.*?(?=^def )', source, re.MULTILINE | re.DOTALL)
        self.assertEqual(len(functions), 2)
        for function in functions:
            call = Mock()
            namespace = {'tart_python': call, 'base64': base64, 'sign_identity': IDENTITY}
            exec(function, namespace)
            namespace['seed_guest_signing_keychain']('vm', {
                'signingKeychainBase64': 'private-marker', 'signingKeychainPassword': 'password-marker',
                'signingKeychainSeedScriptBase64': base64.b64encode(b'print("receipt")').decode(),
            })
            self.assertNotIn('private-marker', repr(call.call_args.args))
            self.assertNotIn('password-marker', repr(call.call_args.args))
            self.assertEqual(call.call_args.kwargs['secret_env']['AGLIT_MANAGED_SIGNING_KEYCHAIN_B64'], 'private-marker')


if __name__ == '__main__':
    unittest.main()
