import os
import plistlib
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

SOURCE = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()


class SealedDeltaTests(unittest.TestCase):
    def test_incoming_vendor_bytes_win_and_only_sealed_baseline_helpers_are_merged(self):
        blocks = re.findall(r'  # Preserve native/runtime subtrees.*?(?=  # A deployer-sealed candidate)', SOURCE, re.S)
        self.assertEqual(len(blocks), 2)
        for block in blocks:
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                baseline = root / 'baseline'
                incoming = root / 'incoming'
                app = root / 'app'
                for parent, value in [(baseline, 'old'), (incoming / 'dist-electron', 'new')]:
                    vendor = parent / 'desktop-app/scripts/vendor'
                    vendor.mkdir(parents=True)
                    (vendor / 'metadata').write_text(value)
                binary = baseline / 'desktop-app/bin'
                binary.mkdir()
                (binary / 'obsolete').write_text('old helper')
                (binary / 'retained').write_text('attested helper')
                signature = app / 'Contents/_CodeSignature'
                signature.mkdir(parents=True)
                with (signature / 'CodeResources').open('wb') as output:
                    plistlib.dump({'files2': {'Resources/app.asar.unpacked/dist-electron/desktop-app/bin/retained': b'seal'}}, output)
                env = {**os.environ, 'target_unpacked_subtree': str(baseline),
                       'temp_unpack_root': str(incoming), 'target_app_path': str(app),
                       'fetched_signature': '1'}
                result = subprocess.run(['/bin/bash', '-c', 'set -euo pipefail\n' + block],
                                        env=env, capture_output=True, text=True, timeout=15)
                self.assertEqual(result.returncode, 0, result.stderr)
                staged = incoming / 'dist-electron/desktop-app'
                self.assertEqual((staged / 'scripts/vendor/metadata').read_text(), 'new')
                self.assertFalse((staged / 'bin/obsolete').exists())
                self.assertEqual((staged / 'bin/retained').read_text(), 'attested helper')
                self.assertEqual((binary / 'obsolete').read_text(), 'old helper')

    def test_guest_replaces_the_complete_signed_undici_package(self):
        blocks = re.findall(r'if \[ -d "\$temp_unpack_root/node_modules/undici" \]; then.*?\nfi', SOURCE, re.S)
        self.assertEqual(len(blocks), 2)
        for block in blocks:
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                incoming = root / 'incoming/node_modules/undici'
                baseline = root / 'target/node_modules/undici'
                incoming.mkdir(parents=True)
                baseline.mkdir(parents=True)
                (incoming / 'README.md').write_text('sealed metadata')
                (baseline / 'stale').write_text('old')
                result = subprocess.run(['/bin/bash', '-c', 'set -euo pipefail\n' + block],
                    env={**os.environ, 'temp_unpack_root': str(root / 'incoming'),
                         'target_unpacked_parent': str(root / 'target')},
                    capture_output=True, text=True, timeout=15)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual((baseline / 'README.md').read_text(), 'sealed metadata')
                self.assertFalse((baseline / 'stale').exists())


if __name__ == '__main__':
    unittest.main()
