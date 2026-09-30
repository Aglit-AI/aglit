import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('login_keychain', Path(__file__).with_name('managed-macos-login-keychain.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class LoginKeychainTests(unittest.TestCase):
    def test_decodes_existing_credential_without_modifying_it(self):
        value = b'fixture-password\0'
        value += b'\0' * (-len(value) % 12)
        mask = bytes.fromhex('7d895223d2bcddeaa3b91f')
        encoded = bytes(x ^ mask[i % len(mask)] for i, x in enumerate(value))
        self.assertEqual(module.decode_autologin_credential(encoded), b'fixture-password')
        self.assertEqual(len(encoded) % 12, 0)

    def test_invalid_credential_files_fail_without_guessing(self):
        for encoded in (b'', b'bad', b'a' * 4104, bytes.fromhex('7d895223d2bcddeaa3b91f7d')):
            with self.subTest(size=len(encoded)), self.assertRaises(ValueError):
                module.decode_autologin_credential(encoded)

    def test_nonprivileged_call_fails_before_reading_credentials(self):
        with patch.object(module.os, 'geteuid', return_value=501), patch.object(module.Path, 'read_bytes') as read:
            with self.assertRaisesRegex(RuntimeError, 'sudo'):
                module.unlock_existing_login_keychain()
            read.assert_not_called()

    def test_bootstrap_uses_gui_audit_session(self):
        source = Path(__file__).with_name('bootstrap-remote-mac-vm.sh').read_text()
        self.assertIn('sudo -n launchctl asuser "$(/usr/bin/stat -f %u /dev/console)"', source)
        self.assertIn('    unlock_guest_login_keychain(vm_name)', source)

if __name__ == '__main__':
    unittest.main()
