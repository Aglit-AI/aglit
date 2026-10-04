import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('managed-host-disk-budget.sh')

class DiskBudgetTest(unittest.TestCase):
    def run_budget(self, free, guests=1, payload=1024, images=1, other_volume=False):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            for index in range(images):
                image = home / '.tart/vms' / str(index) / 'disk.img'
                image.parent.mkdir(parents=True)
                with image.open('wb') as output:
                    output.truncate(200_000_000_000)
            binaries = home / 'bin'
            binaries.mkdir()
            df = binaries / 'df'
            df.write_text('#!/bin/bash\n'
                          'device=/dev/test\n' +
                          ('[[ "$2" == */disk.img ]] && device=/dev/other\n' if other_volume else '') +
                          f'echo "Filesystem 1024-blocks Used Available Capacity Mounted"\necho "$device 999999999 1 {free} 1% /"\n')
            df.chmod(0o755)
            return subprocess.run(['bash', str(SCRIPT), str(home), str(guests), '0', str(payload)],
                                  env={**os.environ, 'HOME': str(home), 'PATH': str(binaries)+':'+os.environ['PATH']},
                                  capture_output=True, text=True)

    def test_sparse_vm_capacity_does_not_block_bounded_app_update(self):
        required = 25*1024*1024 + 1024*4 + 1024*1024
        result = self.run_budget(required)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f'{required} KiB required', result.stdout)

    def test_actual_staging_and_reserve_are_required(self):
        required = 25*1024*1024 + 1024*4 + 1024*1024
        self.assertNotEqual(self.run_budget(required-1).returncode, 0)
        self.assertNotEqual(self.run_budget(25*1024*1024).returncode, 0)

    def test_each_target_adds_guest_peak_writes(self):
        required = 25*1024*1024 + 1024*6 + 2*1024*1024
        self.assertEqual(self.run_budget(required, guests=2, images=2).returncode, 0)
        self.assertNotEqual(self.run_budget(required-1, guests=2, images=2).returncode, 0)

    def test_incomplete_or_different_volume_inventory_fails(self):
        self.assertNotEqual(self.run_budget(100*1024*1024, images=0).returncode, 0)
        self.assertNotEqual(self.run_budget(100*1024*1024, other_volume=True).returncode, 0)

    def test_invalid_payload_fails(self):
        for payload in (0, -1, 'unknown'):
            self.assertNotEqual(self.run_budget(100*1024*1024, payload=payload).returncode, 0)

if __name__ == '__main__':
    unittest.main()
