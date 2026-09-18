import os
import plistlib
import re
import subprocess
import tempfile
import unittest
from pathlib import Path


class ManagedPauseTest(unittest.TestCase):
    def test_installers_preserve_scheduler_pause(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        blocks = re.findall(r'# Replacing the launch configuration must preserve an explicit scheduler pause.\n(.*?)with open\(plist_path, \'wb\'\)', source, re.DOTALL)
        self.assertEqual(len(blocks), 2)
        for block in blocks:
            with tempfile.TemporaryDirectory() as root:
                path = Path(root) / 'managed.plist'
                settings = {'AGLIT_DISABLE_TASK_SCHEDULER': '1', 'AGLIT_DISABLE_TASK_RESUMPTION': '1', 'AGLIT_DISABLE_EVALUATION_PUBLISHER': '1', 'AGLIT_DISABLE_WORKSPACE_START_STREAM_HEARTBEAT': '1'}
                path.write_bytes(plistlib.dumps({'EnvironmentVariables': settings}))
                payload = {'EnvironmentVariables': {'AGLIT_SDK_XPC_ONLY': '0'}}
                exec(block.replace('{{', '{').replace('}}', '}'), {'os': os, 'plistlib': plistlib, 'plist_path': str(path), 'payload': payload})
                for key, value in settings.items():
                    self.assertEqual(payload['EnvironmentVariables'][key], value)
                self.assertEqual(payload['EnvironmentVariables']['AGLIT_SDK_XPC_ONLY'], '0')

    def test_watchdogs_preserve_disabled_launch_agent(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        watchdogs = re.findall(r"cat > \"\$watchdog_script\" <<'WATCHDOG'\n(.*?)\nWATCHDOG", source, re.DOTALL)
        self.assertEqual(len(watchdogs), 2)
        for watchdog in watchdogs:
            with tempfile.TemporaryDirectory() as root:
                home = Path(root)
                plist = home / 'Library/LaunchAgents/ai.aglit.desktop.managed.plist'
                plist.parent.mkdir(parents=True)
                plist.touch()
                mock = home / 'launchctl'
                mock.write_text("#!/bin/sh\nif [ \"$1\" = print-disabled ]; then printf '\"ai.aglit.desktop.managed\" => true\\n'; exit 0; fi\nprintf '%s\\n' \"$1\" >> \"$HOME/unexpected-launchctl\"\nexit 1\n")
                mock.chmod(0o755)
                result = subprocess.run(['/bin/sh'], input=watchdog.replace('{{', '{').replace('}}', '}'), text=True, capture_output=True, env={**os.environ, 'HOME': root, 'PATH': root + ':' + os.environ['PATH']})
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertFalse((home / 'unexpected-launchctl').exists(), 'Paused watchdog attempted recovery')
                self.assertIn('preserving pause', (home / 'Library/Logs/Aglit AI/managed-supervisor-watchdog.log').read_text())


if __name__ == "__main__":
    unittest.main()
