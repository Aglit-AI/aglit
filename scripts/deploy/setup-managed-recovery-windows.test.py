import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('windows_setup', Path(__file__).with_name('setup-managed-recovery-windows.py'))
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)


class WindowsProvisioningBoundaryTests(unittest.TestCase):
    def test_invalid_registered_scope_never_connects_or_mutates(self):
        root = Path(__file__).resolve().parents[2]
        base = dict(target_device_id='ecc0ab8810cb1ebf', manager_device_id='17c125cde5b5f413',
                    windows_target_host='allen@aglit.ai', windows_runtime_user='User', revoke=False)
        for change in [dict(target_device_id='17c125cde5b5f413'),
                       dict(manager_device_id='ecc0ab8810cb1ebf'),
                       dict(target_device_id='0000000000000000'),
                       dict(windows_target_host='shiki@unregistered.example'),
                       dict(windows_runtime_user='User;whoami'),
                       dict(windows_runtime_user='..\\User')]:
            with self.subTest(change=change), patch.object(adapter.subprocess, 'run') as run:
                with self.assertRaises(ValueError):
                    adapter.windows_setup(SimpleNamespace(**{**base, **change}), root)
                run.assert_not_called()


if __name__ == '__main__':
    unittest.main()
