import importlib.util
import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

spec = importlib.util.spec_from_file_location('retention', Path(__file__).with_name('managed-macos-deploy-retention.py'))
retention = importlib.util.module_from_spec(spec)
spec.loader.exec_module(retention)


class MarkerRecoveryTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve() / 'deploy'
        self.id = 'deploy-20261006-104527-milly-recovery'
        self.app = self.root / 'generations' / self.id / 'Aglit AI.app'
        archive = self.app / 'Contents/Resources/app.asar'
        archive.parent.mkdir(parents=True)
        archive.write_bytes(b'actual recovery archive')
        self.markers = [self.root / group / 'milly.app-path' for group in ('current', 'rollback')]
        for marker in self.markers:
            marker.parent.mkdir()
            marker.write_text(str(self.root / 'generations/deploy-20261005-214614-milly-recovery/Aglit AI.app'))
        self.before = [marker.read_bytes() for marker in self.markers]
        self.status = {'supervisor': {'activeGenerationId': self.id, 'generations': {
            self.id: {'status': 'ready', 'appPath': str(self.app), 'lastHealth': {
                'ok': True, 'mainOk': True, 'remoteOk': True}, 'deployCleanup': {
                    'status': 'complete', 'generationIds': ['old'], 'verifiedGenerationIds': ['old']}}}}}

    def verify(self, app):
        return {'cdHash': 'fixture-signature', 'archiveSha256': retention.file_digest(app / 'Contents/Resources/app.asar')}

    def recover(self, **kwargs):
        return retention.recover_stale_markers(self.root, 'milly', self.app, self.status,
            self.id, verify=self.verify, get_status=kwargs.get('get_status', lambda: self.status))

    def test_deleted_markers_recover_with_independent_payload_and_idempotent_retry(self):
        snapshot = Path(self.recover())
        self.assertEqual(self.verify(snapshot), self.verify(self.app))
        self.assertFalse(snapshot.is_relative_to(self.root / 'generations'))
        self.assertEqual(self.markers[0].read_text().strip(), str(self.app))
        self.assertEqual(self.markers[1].read_text().strip(), str(snapshot))
        with mock.patch.object(retention, 'signed_bundle_identity', side_effect=self.verify):
            retention.record_current(self.root, 'milly', self.app,
                promotion_status=self.status, expected_active_id=self.id)
        self.assertIsNone(self.recover())
        self.assertTrue(self.app.exists())

    def test_incomplete_cleanup_and_unhealthy_source_preserve_markers(self):
        active = self.status['supervisor']['generations'][self.id]
        active['deployCleanup']['status'] = 'pending'
        with self.assertRaisesRegex(RuntimeError, 'incomplete'):
            self.recover()
        active['deployCleanup']['status'] = 'complete'
        active['lastHealth']['remoteOk'] = False
        with self.assertRaisesRegex(RuntimeError, 'healthy'):
            self.recover()
        self.assertEqual([m.read_bytes() for m in self.markers], self.before)
        self.assertFalse((self.root / 'recovery').exists())

    def test_changed_active_owner_during_copy_preserves_markers(self):
        changed = json.loads(json.dumps(self.status))
        changed['supervisor']['activeGenerationId'] = 'successor'
        states = iter([self.status, changed])
        with self.assertRaisesRegex(RuntimeError, 'incomplete'):
            self.recover(get_status=lambda: next(states))
        self.assertEqual([m.read_bytes() for m in self.markers], self.before)

    def test_copy_corruption_preserves_markers_and_removes_partial_copy(self):
        copy = shutil.copytree
        def corrupt(source, destination, **kwargs):
            with mock.patch.object(retention.shutil, 'copytree', copy):
                copy(source, destination, **kwargs)
            (destination / 'Contents/Resources/app.asar').write_bytes(b'corrupt')
        with mock.patch.object(retention.shutil, 'copytree', side_effect=corrupt):
            with self.assertRaisesRegex(RuntimeError, 'changed while copying'):
                self.recover()
        self.assertEqual([m.read_bytes() for m in self.markers], self.before)
        self.assertEqual(list((self.root / 'recovery' / self.id).iterdir()), [])

    def test_symlinked_marker_and_storage_fail_before_copy(self):
        self.markers[1].unlink()
        self.markers[1].symlink_to(self.markers[0])
        with self.assertRaisesRegex(RuntimeError, 'symlink'):
            self.recover()
        self.assertFalse((self.root / 'recovery').exists())

    def test_recovery_snapshot_tampering_is_rejected(self):
        snapshot = Path(self.recover())
        (snapshot / 'Contents/Resources/app.asar').write_bytes(b'tampered')
        with mock.patch.object(retention, 'signed_bundle_identity', side_effect=self.verify):
            with self.assertRaisesRegex(RuntimeError, 'failed verification'):
                retention.validate_rollback_payload(self.root, self.markers[1], self.app, {'old'})

    def test_fresh_status_uses_configured_local_authenticated_transport(self):
        import io
        home = self.root / 'fixture-home'
        config = home / 'Library/Application Support/Aglit AI/ipc/sdk-token.json'
        config.parent.mkdir(parents=True)
        config.write_text(json.dumps({'sdkToken': 'fixture-only'}))
        response = io.BytesIO(json.dumps(self.status).encode())
        with mock.patch.object(retention.Path, 'home', return_value=home), mock.patch.object(
                retention.urllib.request, 'urlopen', return_value=response) as open_request:
            self.assertEqual(retention.read_supervisor_status(49118), self.status)
        request = open_request.call_args.args[0]
        self.assertEqual(request.full_url, 'http://127.0.0.1' + chr(58) + '49118/__aglit/deploy/status')
        self.assertEqual(request.get_header('X-aglit-sdk-authorization'), 'fixture-only')


if __name__ == '__main__':
    unittest.main()