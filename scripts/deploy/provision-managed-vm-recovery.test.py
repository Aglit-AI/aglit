import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('provision', Path(__file__).with_name('provision-managed-vm-recovery.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class ProvisionTests(unittest.TestCase):
    def test_host_without_node_keeps_a_stable_bundled_runtime(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            source = home / 'mutable-payload-node'
            source.write_bytes(b'sealed node executable')
            source.chmod(0o700)
            payload = dict(pollerSource='poller', installerSource='installer', apiOrigin='https://console.aglit.ai/', guestTargets=[{'deviceId': 'existing'}])
            with patch.object(module.Path, 'home', return_value=home), patch.object(module.shutil, 'which', side_effect=lambda name: '/usr/local/bin/tart' if name == 'tart' else None), patch.object(module.subprocess, 'run') as run:
                module.provision(payload, source)
                module.provision(payload, source)
            executable = Path(run.call_args.args[0][0])
            self.assertNotEqual(executable, source)
            source.unlink()
            self.assertEqual(executable.read_bytes(), b'sealed node executable')
            self.assertTrue(executable.stat().st_mode & 0o100)
            self.assertEqual(json.loads(run.call_args.kwargs['input'])['guestTargets'], payload['guestTargets'])
            self.assertEqual(len(list((home / '.aglit-vm-recovery-provisioning/runtimes').iterdir())), 1)

    def test_missing_node_fails_before_installer(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(module.Path, 'home', return_value=Path(directory)), patch.object(module.shutil, 'which', side_effect=lambda name: '/usr/local/bin/tart' if name == 'tart' else None), patch.object(module.subprocess, 'run') as run:
            with self.assertRaisesRegex(RuntimeError, 'sealed bundled Node'):
                module.provision({})
            run.assert_not_called()

    def test_failed_bundled_node_probe_never_runs_installer(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / 'node'
            source.write_bytes(b'bad executable')
            source.chmod(0o700)
            with patch.object(module.Path, 'home', return_value=Path(directory)), patch.object(module.shutil, 'which', side_effect=lambda name: '/usr/local/bin/tart' if name == 'tart' else None), patch.object(module.subprocess, 'run', side_effect=module.subprocess.CalledProcessError(1, 'node')) as run:
                with self.assertRaises(module.subprocess.CalledProcessError):
                    module.provision({}, source)
                self.assertEqual(run.call_count, 1)
                self.assertEqual(run.call_args.args[0][-1], '--version')

if __name__ == '__main__':
    unittest.main()
