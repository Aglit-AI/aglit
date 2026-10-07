import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('ledger', Path(__file__).with_name('device-allocation-ledger.py'))
ledger = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ledger)


class AllocationLedgerTest(unittest.TestCase):
    def test_real_file_growth_compares_allocated_and_apparent_bytes(self):
        with tempfile.TemporaryDirectory(prefix='aglit-allocation-test-') as root:
            path = Path(root) / 'output'
            path.write_bytes(b'x' * 8192)
            saved = Path(root) / 'maintenance' / 'ledger.json'
            ledger.record(saved, [('owned-output', str(path))], root)
            path.write_bytes(b'y' * (1024 * 1024))
            result = ledger.record(saved, [('owned-output', str(path))], root)
            self.assertEqual(result['scopes'][0]['apparentBytes'], 1024 * 1024)
            self.assertGreater(result['comparison']['intervalSeconds'], 0)
            self.assertGreater(result['comparison']['scopeChanges'][0]['allocatedDeltaBytes'], 0)
            self.assertEqual(len(json.loads(saved.read_text())['samples']), 2)

    def test_unknown_scope_is_not_reported_as_reclaimed_or_growth(self):
        previous = {'observedAt': 100, 'freeBytes': 1000, 'volumeIdentity': {'host': 'test', 'stDev': 1}, 'scopes': [
            {'label': 'logs', 'path': '/known/logs', 'status': 'measured', 'allocatedBytes': 800}]}
        current = {'observedAt': 110, 'freeBytes': 500, 'volumeIdentity': {'host': 'test', 'stDev': 1}, 'scopes': [
            {'label': 'logs', 'path': '/known/logs', 'status': 'unknown', 'reason': 'measurement_timeout'}]}
        result = ledger.compare(previous, current)
        self.assertEqual(result['freeDeltaBytes'], -500)
        self.assertEqual(result['scopeChanges'], [])
        self.assertIn('partial_nonadditive', result['attribution'])

    def test_foreign_ledger_is_preserved(self):
        with tempfile.TemporaryDirectory() as root:
            saved = Path(root) / 'ledger.json'
            original = '{"user": "document"}'
            saved.write_text(original)
            with self.assertRaises(ValueError): ledger.record(saved, [], root)
            self.assertEqual(saved.read_text(), original)

    def test_mismatched_volume_or_device_never_reports_free_delta(self):
        previous = {'volumeIdentity': {'host': 'a', 'stDev': 1}, 'deviceScope': 'device-a'}
        for current in [
            {'volumeIdentity': {'host': 'a', 'stDev': 2}, 'deviceScope': 'device-a'},
            {'volumeIdentity': {'host': 'a', 'stDev': 1}, 'deviceScope': 'device-b'},
        ]:
            result = ledger.compare(previous, current)
            self.assertEqual(result['status'], 'unknown')
            self.assertNotIn('freeDeltaBytes', result)

    def test_resolved_root_alias_is_rejected_before_measurement(self):
        with tempfile.TemporaryDirectory() as root, patch.object(ledger.subprocess, 'run') as run:
            alias = Path(root) / 'alias'
            alias.symlink_to('/')
            with self.assertRaises(ValueError):
                ledger.record(Path(root) / 'ledger.json', [('bad', str(alias))], root)
            with self.assertRaises(ValueError):
                ledger.measure_scope('bad', '/private/tmp/../..')
            run.assert_not_called()

    def test_direct_call_scope_bound_is_enforced(self):
        with tempfile.TemporaryDirectory() as root:
            with self.assertRaises(ValueError):
                ledger.record(Path(root) / 'ledger.json', [('scope', root)] * 9, root)


if __name__ == '__main__': unittest.main()