import ast
import base64
import hashlib
import os
from pathlib import Path
import re
import shlex
import stat
import subprocess
import tempfile
import unittest

SOURCE = Path(__file__).with_name('bootstrap-remote-mac-vm.sh').read_text()
# Exercise the actual embedded Python function without running host bootstrap.
START = SOURCE.index('def seed_guest_identity(target):')
END = SOURCE.index('\ndef verify_guest_identity(target):', START)
FUNCTION = compile(ast.parse(SOURCE[START:END]), str(Path(__file__)), 'exec')

class FreshIdentityTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)
        self.calls = 0
        self.key = subprocess.check_output(['openssl', 'genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048'], stderr=subprocess.DEVNULL)
        public = subprocess.check_output(['openssl', 'pkey', '-pubout', '-outform', 'DER'], input=self.key, stderr=subprocess.DEVNULL)
        self.fingerprint = hashlib.sha256(public).hexdigest()
        namespace = {'base64': base64, 're': re, 'shlex': shlex, 'tart_shell_input': self.run_guest}
        exec(FUNCTION, namespace)
        self.seed = namespace['seed_guest_identity']
        self.target = {'vmName': 'fresh-test', 'deviceId': 'fresh-device', 'deviceIdentity': {'privateKeyBase64': base64.b64encode(self.key).decode(), 'publicKeyFingerprint': self.fingerprint}}
        self.path = self.home / 'Library/Application Support/Aglit AI/app-rsa-key.pem'

    def run_guest(self, vm_name, script, *, input_bytes, timeout):
        self.calls += 1
        result = subprocess.run(['/bin/sh', '-c', script], input=input_bytes, env={**os.environ, 'HOME': str(self.home)}, capture_output=True, timeout=timeout)
        if result.returncode:
            raise RuntimeError(result.stderr.decode())
        return result

    def test_fresh_identity_and_idempotent_rerun(self):
        self.seed(self.target)
        self.assertEqual(self.path.read_bytes(), self.key)
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)
        modified = self.path.stat().st_mtime_ns
        self.seed(self.target)
        self.assertEqual(self.path.stat().st_mtime_ns, modified)
        self.assertEqual(list(self.path.parent.glob('.identity.*')), [])

    def test_different_existing_key_is_preserved(self):
        self.path.parent.mkdir(parents=True)
        original = subprocess.check_output(['openssl', 'genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048'], stderr=subprocess.DEVNULL)
        self.path.write_bytes(original)
        with self.assertRaisesRegex(RuntimeError, 'Existing runtime identity differs'):
            self.seed(self.target)
        self.assertEqual(self.path.read_bytes(), original)
        self.assertEqual(list(self.path.parent.glob('.identity.*')), [])

    def test_wrong_fingerprint_never_installs(self):
        self.target['deviceIdentity']['publicKeyFingerprint'] = '0' * 64
        with self.assertRaisesRegex(RuntimeError, 'fingerprint mismatch'):
            self.seed(self.target)
        self.assertFalse(self.path.exists())

    def test_pre_registry_target_has_no_identity_side_effect(self):
        self.seed({'vmName': 'fresh-test'})
        self.assertEqual(self.calls, 0)
        self.assertFalse(self.path.exists())

    def test_missing_registry_identity_fails_before_remote_execution(self):
        with self.assertRaises(RuntimeError):
            self.seed({'vmName': 'fresh-test', 'deviceId': 'fresh-device'})
        self.assertEqual(self.calls, 0)

if __name__ == '__main__':
    unittest.main()
