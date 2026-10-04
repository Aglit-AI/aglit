"""Execute actual guest policy snippets against temporary files, never live policies."""
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
NOPECHA = 'dknlfmjaanfblgfdfebhijalfmhmjjjo'
STORE_ENTRY = NOPECHA + ';https://clients2.google.com/service/update2/crx'
AGLIT = 'bbobmchijgohbkajmidhccpdgmdfinno'
LINUX_DIRS = (
    '/etc/opt/chrome/policies/managed', '/etc/chromium/policies/managed',
    '/etc/chromium-browser/policies/managed',
    '/var/snap/chromium/common/chromium/policies/managed',
)


def snippets():
    for relative in (
        'scripts/deploy/bootstrap-remote-mac-vm.sh',
        'scripts/deploy/deploy-remote-mac-app.sh',
        'scripts/deploy/install-managed-chrome-file-url-policy.sh',
        'scripts/vm/linux/install-managed-app.sh',
    ):
        source = (ROOT / relative).read_text()
        tag = ('POLICY_PY' if 'bootstrap-remote-mac' in relative else
               'AGLIT_CHROME_FILE_POLICY_PY' if 'deploy-remote-mac' in relative else 'PY')
        for number, match in enumerate(re.finditer(
            rf"<<-?'({tag})'\n(.*?)\n[\t ]*\1\n", source, re.S,
        )):
            code = match[2]
            if 'ExtensionInstallForcelist' in code:
                yield relative + ':' + str(number), code, 'plistlib' in code


class DefaultStorePolicyTests(unittest.TestCase):
    def test_actual_mac_and_linux_provisioning_paths(self):
        paths = list(snippets())
        self.assertEqual(len(paths), 6)  # Mac bootstrap, two deploys, helper; two Linux paths.
        for name, original, mac in paths:
            for state in ('fresh', 'existing', 'occupied', 'malformed', 'managed_malformed'):
                if state == 'managed_malformed' and not mac:
                    continue
                with self.subTest(path=name, state=state), tempfile.TemporaryDirectory() as tmp:
                    root = Path(tmp)
                    policy = root / 'policy.plist'
                    output = root / 'output.plist'
                    managed_policy = root / 'managed-policy.plist'
                    managed_output = root / 'managed-output.plist'
                    code = original.replace(
                        'policy_path = "/Library/Preferences/com.google.Chrome.plist"',
                        f'policy_path = {str(policy)!r}',
                    ).replace(
                        'tmp_path = "/tmp/com.google.Chrome.aglit-file-url-policy.plist"',
                        f'tmp_path = {str(output)!r}',
                    )
                    code = code.replace(
                        'managed_policy_path = "/Library/Managed Preferences/com.google.Chrome.plist"',
                        f'managed_policy_path = {str(managed_policy)!r}',
                    ).replace(
                        'managed_tmp_path = "/tmp/com.google.Chrome.aglit-nopecha-policy.plist"',
                        f'managed_tmp_path = {str(managed_output)!r}',
                    )
                    for directory in LINUX_DIRS:
                        code = code.replace('"' + directory + '"', repr(str(root / directory[1:])))
                    files = [policy, managed_policy] if mac else [
                        root / directory[1:] / 'aglit-extension-file-url-policy.json'
                        for directory in LINUX_DIRS
                    ]
                    for index, file in enumerate(files):
                        file.parent.mkdir(parents=True, exist_ok=True)
                        if state != 'fresh':
                            fixture = {
                                'UnrelatedPolicy': index,
                                'ExtensionSettings': {
                                    'unrelated': {'installation_mode': 'blocked'},
                                    AGLIT: {'toolbar_pin': 'force_pinned'},
                                },
                                'ExtensionInstallForcelist': 'invalid' if (state == 'malformed' or (state == 'managed_malformed' and file == managed_policy)) else (
                                    ['unrelated;https://example.invalid/update', STORE_ENTRY]
                                    if state == 'existing' else ['unrelated;https://example.invalid/update']
                                ),
                            }
                            file.write_bytes(plistlib.dumps(fixture)) if mac else file.write_text(json.dumps(fixture))
                    before = {file: file.read_bytes() for file in files if file.exists()}

                    def run_command(args, **kwargs):
                        if args[:3] == ['sudo', '-n', 'cp']:
                            self.assertIn(args[3:], ([str(output), str(policy)], [str(managed_output), str(managed_policy)]))
                            shutil.copyfile(args[3], args[4])
                        else:
                            self.assertIn(args[2], ('mkdir', 'chmod', 'chown'))

                    with patch.dict(os.environ, {
                        'AGLIT_CHROME_EXTENSION_IDS': AGLIT, 'AGLIT_POLICY_USER_HOME': str(root),
                    }), patch('os.path.expanduser', side_effect=lambda value: str(root / value.removeprefix('~/'))), patch(
                        'subprocess.run', side_effect=run_command
                    ), patch('builtins.print'):
                        if state in ('malformed', 'managed_malformed'):
                            with self.assertRaises(ValueError):
                                exec(compile(code, name, 'exec'), {})
                            self.assertEqual(before, {file: file.read_bytes() for file in files})
                            continue
                        exec(compile(code, name, 'exec'), {})
                        first = {file: file.read_bytes() for file in files}
                        exec(compile(code, name, 'exec'), {})
                    self.assertEqual(first, {file: file.read_bytes() for file in files})
                    for index, file in enumerate(files):
                        result = plistlib.loads(file.read_bytes()) if mac else json.loads(file.read_text())
                        self.assertEqual(result['ExtensionInstallForcelist'].count(STORE_ENTRY), 1)
                        self.assertNotIn(NOPECHA, result.get('ExtensionSettings', {}))
                        if file != managed_policy:
                            self.assertTrue(result['ExtensionSettings'][AGLIT]['file_url_navigation_allowed'])
                        else:
                            self.assertNotIn('file_url_navigation_allowed', result.get('ExtensionSettings', {}).get(AGLIT, {}))
                        if state != 'fresh':
                            self.assertEqual(result['UnrelatedPolicy'], index)
                            self.assertEqual(result['ExtensionSettings']['unrelated'], {'installation_mode': 'blocked'})
                            self.assertEqual(result['ExtensionSettings'][AGLIT]['toolbar_pin'], 'force_pinned')
                            self.assertEqual(result['ExtensionInstallForcelist'][0], 'unrelated;https://example.invalid/update')


if __name__ == '__main__':
    unittest.main()
