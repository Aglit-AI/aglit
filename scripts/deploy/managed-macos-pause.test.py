import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path


class ManagedPauseTest(unittest.TestCase):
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
                mock.write_text("#!/bin/sh\nif [ \"$1\" = print-disabled ]; then printf '\"ai.aglit.desktop.managed\" => disabled\\n'; exit 0; fi\nprintf '%s\\n' \"$1\" >> \"$HOME/unexpected-launchctl\"\nexit 1\n")
                mock.chmod(0o755)
                result = subprocess.run(['/bin/sh'], input=watchdog.replace('{{', '{').replace('}}', '}'), text=True, capture_output=True, env={**os.environ, 'HOME': root, 'PATH': root + ':' + os.environ['PATH']})
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertFalse((home / 'unexpected-launchctl').exists(), 'Paused watchdog attempted recovery')
                self.assertIn('preserving pause', (home / 'Library/Logs/Aglit AI/managed-supervisor-watchdog.log').read_text())


if __name__ == "__main__":
    unittest.main()
