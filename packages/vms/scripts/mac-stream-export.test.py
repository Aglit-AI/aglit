import importlib.util
import json
from pathlib import Path
import tempfile
import subprocess
import unittest
from unittest import mock
import threading
import time

spec = importlib.util.spec_from_file_location('stream_export', Path(__file__).with_name('mac-stream-export.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class StreamingArchive(unittest.TestCase):
    def run_capture(self, *, running=False, fail=False, corrupt=False, resume=False, mismatch=False, concurrent=False, config_change=False):
        with tempfile.TemporaryDirectory() as directory:
            tart = Path(directory) / 'tart'
            config_path = Path(directory) / 'vms/test-vm/config.json'
            config_path.parent.mkdir(parents=True)
            config_path.write_bytes(b'original-hardware')
            tart.write_text('#!/usr/bin/env python3\nimport sys,json\n'
                            'if sys.argv[1]=="get": print(json.dumps({"Disk":1,"CPU":6,"Memory":12288,"Running":'+str(running)+',"State":"'+('running' if running else 'stopped')+'"}))\n'
                            'else:\n with open(sys.argv[3],"wb") as out: out.write(b"captured-state"*23)\n sys.exit('+('1' if fail else '0')+')\n')
            if config_change:
                tart.write_text(tart.read_text().replace(' sys.exit(', ' from pathlib import Path\n Path('+repr(str(config_path))+').write_bytes(b"changed-hardware")\n sys.exit('))
            tart.chmod(0o700)
            objects = {}
            prefix = 'test/archive.parts/12345678-1234-1234-1234-123456789abc'
            source = b'captured-state'*23
            if resume:
                objects[prefix+'/000000'] = b'x'*64 if mismatch else source[:64]
                objects[prefix+'/000001'] = source[64:128]
                objects[prefix+'/000002'] = source[128:137]
            writes = []
            active = 0
            maximum = 0
            lock = threading.Lock()
            def request(method, key, body=None):
                nonlocal active, maximum
                if method == 'PUT':
                    with lock:
                        active += 1
                        maximum = max(maximum, active)
                    if concurrent:
                        time.sleep(.02 if key.endswith('000000') else .01)
                    objects[key] = body
                    writes.append(key)
                    with lock: active -= 1
                    return b''
                if key not in objects:
                    raise module.R2RequestError(method, 404)
                return b'corrupt' if corrupt else objects[key]
            config = dict(vmName='test-vm', objectKey='test/archive', sourceHost='test-host')
            if resume: config['resumePartPrefix'] = prefix
            if running or fail or corrupt or mismatch or config_change:
                with self.assertRaises(RuntimeError):
                    with mock.patch.dict(module.os.environ, {'TART_HOME':directory}):
                        module.transfer(config, request, tart=str(tart), chunk_size=64)
                self.assertFalse(any(key.endswith('.manifest.json') for key in objects))
            else:
                with mock.patch.dict(module.os.environ, {'TART_HOME':directory}):
                    manifest = module.transfer(config, request, tart=str(tart), chunk_size=64)
                restored = b''.join(objects[manifest['partPrefix']+'/'+str(i).zfill(6)] for i in range(manifest['partCount']))
                self.assertEqual(restored, b'captured-state'*23)
                self.assertEqual(manifest['sha256'], module.hashlib.sha256(restored).hexdigest())
                self.assertEqual(json.loads(objects['test/archive.manifest.json']), manifest)
                self.assertEqual(manifest['sourceConfigSha256'], module.hashlib.sha256(b'original-hardware').hexdigest())
                self.assertEqual(manifest['sourceDiskBytes'], 1000000000)
                if resume:
                    self.assertNotIn(prefix+'/000000', writes)
                    self.assertNotIn(prefix+'/000001', writes)
                    self.assertIn(prefix+'/000002', writes)
                if concurrent: self.assertTrue(2 <= maximum <= 4, maximum)

    def test_fifo_capture_preserves_bytes_and_checksums(self): self.run_capture()
    def test_running_vm_refused_before_capture(self): self.run_capture(running=True)
    def test_resume_compares_full_chunks_and_extends_matching_partial(self): self.run_capture(resume=True)
    def test_resume_mismatch_never_publishes_manifest(self): self.run_capture(resume=True, mismatch=True)
    def test_bounded_concurrent_transfer_keeps_archive_order(self): self.run_capture(concurrent=True)
    def test_published_capture_cannot_be_resumed(self):
        prefix = 'test/archive.parts/12345678-1234-1234-1234-123456789abc'
        with mock.patch.object(module.subprocess, 'check_output', return_value=b'{"State":"stopped"}'):
            with self.assertRaisesRegex(module.ResumeMismatch, 'immutable'):
                module.transfer(dict(vmName='test-vm', objectKey='test/archive', resumePartPrefix=prefix),
                                lambda *args: json.dumps({'partPrefix':prefix}).encode(), tart=__file__)
    def test_failed_export_never_publishes_manifest(self): self.run_capture(fail=True)
    def test_changed_hardware_config_never_publishes_manifest(self): self.run_capture(config_change=True)
    def test_failed_readback_never_publishes_manifest(self):
        original = module.time.sleep
        module.time.sleep = lambda value: original(min(value, .01))
        try: self.run_capture(corrupt=True)
        finally: module.time.sleep = original

    def test_stream_mode_refuses_implicit_target_restore(self):
        result = subprocess.run(['node', str(Path(__file__).with_name('vm-images.mjs')),
                                 'restore', '--device', 'mac', '--via-r2', '--stream-export'],
                                capture_output=True, text=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('requires --source-only or --upload-only', result.stderr)

    def test_incident_archives_excluded_from_platform_defaults(self):
        cli = str(Path(__file__).with_name('vm-images.mjs'))
        for args in [['--device', 'mac'], ['--device-id', '6ff440cb793a8849'], []]:
            result = subprocess.run(['node', cli, 'list', *args], capture_output=True,
                                    text=True, check=True, timeout=10)
            self.assertNotIn('milly-pre-repair-archive', result.stdout)
            self.assertNotIn('milly-retired-archive', result.stdout)
            self.assertNotIn('milly-current-recovery', result.stdout)
        explicit = subprocess.run(['node', cli, 'list', '--device', 'milly-pre-repair-archive'],
                                  capture_output=True, text=True, check=True, timeout=10)
        self.assertIn('milly-pre-repair-archive', explicit.stdout)


if __name__ == '__main__': unittest.main()
