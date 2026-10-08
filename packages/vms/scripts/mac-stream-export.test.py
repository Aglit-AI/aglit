import importlib.util
import json
from pathlib import Path
import tempfile
import subprocess
import unittest

spec = importlib.util.spec_from_file_location('stream_export', Path(__file__).with_name('mac-stream-export.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class StreamingArchive(unittest.TestCase):
    def run_capture(self, *, running=False, fail=False, corrupt=False):
        with tempfile.TemporaryDirectory() as directory:
            tart = Path(directory) / 'tart'
            tart.write_text('#!/usr/bin/env python3\nimport sys,json\n'
                            'if sys.argv[1]=="get": print(json.dumps({"Running":'+str(running)+',"State":"'+('running' if running else 'stopped')+'"}))\n'
                            'else:\n with open(sys.argv[3],"wb") as out: out.write(b"captured-state"*23)\n sys.exit('+('1' if fail else '0')+')\n')
            tart.chmod(0o700)
            objects = {}
            def request(method, key, body=None):
                if method == 'PUT':
                    objects[key] = body
                    return b''
                return b'corrupt' if corrupt else objects[key]
            config = dict(vmName='test-vm', objectKey='test/archive', sourceHost='test-host')
            if running or fail or corrupt:
                with self.assertRaises(RuntimeError):
                    module.transfer(config, request, tart=str(tart), chunk_size=64)
                self.assertFalse(any(key.endswith('.manifest.json') for key in objects))
            else:
                manifest = module.transfer(config, request, tart=str(tart), chunk_size=64)
                restored = b''.join(objects[manifest['partPrefix']+'/'+str(i).zfill(6)] for i in range(manifest['partCount']))
                self.assertEqual(restored, b'captured-state'*23)
                self.assertEqual(manifest['sha256'], module.hashlib.sha256(restored).hexdigest())
                self.assertEqual(json.loads(objects['test/archive.manifest.json']), manifest)

    def test_fifo_capture_preserves_bytes_and_checksums(self): self.run_capture()
    def test_running_vm_refused_before_capture(self): self.run_capture(running=True)
    def test_failed_export_never_publishes_manifest(self): self.run_capture(fail=True)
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
