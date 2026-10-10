import ast
from pathlib import Path
import re
import shlex
import subprocess
import tempfile
import unittest


class CandidateCodexGateTest(unittest.TestCase):
    def verifiers(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        starts = [m.start() for m in re.finditer(r'^def verify_staged_app_bundle\(', source, re.M)]
        self.assertEqual(len(starts), 2)
        for start in starts:
            end = source.index('\ndef ', start + 1)
            namespace = {'q': shlex.quote, 'tart_shell': self.shell,
                         'sign_staged_app': True, 'GUEST_SIGN_TIMEOUT_SECONDS': 30}
            exec(compile(ast.parse(source[start:end]), '<staged verifier>', 'exec'), namespace)
            yield namespace['verify_staged_app_bundle']

    @staticmethod
    def shell(vm_name, command, timeout):
        return subprocess.run(['/bin/bash', '-c', command], check=True,
                              capture_output=True, text=True, timeout=timeout)

    def fixture(self, root, code=0, include_probe=True):
        app = Path(root) / 'Candidate App.app'
        files = [
            'Contents/Resources/app.asar',
            'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper',
            'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper',
            'Contents/Frameworks/Electron Framework.framework/Electron Framework',
            'Contents/Frameworks/Aglit AI Helper.app/Contents/MacOS/Aglit AI Helper',
            'Contents/Frameworks/Aglit AI Helper (Renderer).app/Contents/MacOS/Aglit AI Helper (Renderer)',
        ]
        if include_probe:
            files.append('Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/codex-native-preflight.js')
        for name in files:
            file = app / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text('fixture')
            file.chmod(0o755)
        exe = app / 'Contents/MacOS/Aglit AI'
        exe.parent.mkdir(parents=True)
        exe.write_text('#!/bin/bash\n[ "$ELECTRON_RUN_AS_NODE" = 1 ] || exit 42\n'
                       '[ "$1" = "$2/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/codex-native-preflight.js" ] || exit 43\n'
                       f'exit {code}\n')
        exe.chmod(0o755)
        return str(app)

    def test_each_guest_transport_accepts_a_successful_packaged_launch(self):
        for verify in self.verifiers():
            with tempfile.TemporaryDirectory() as root:
                verify('owned-fixture', self.fixture(root))

    def test_each_guest_transport_blocks_a_native_launch_failure(self):
        for verify in self.verifiers():
            with tempfile.TemporaryDirectory() as root:
                with self.assertRaises(subprocess.CalledProcessError) as error:
                    verify('owned-fixture', self.fixture(root, code=9))
                self.assertEqual(error.exception.returncode, 9)

    def test_each_guest_transport_blocks_an_old_candidate_without_the_probe(self):
        for verify in self.verifiers():
            with tempfile.TemporaryDirectory() as root:
                with self.assertRaises(subprocess.CalledProcessError):
                    verify('owned-fixture', self.fixture(root, include_probe=False))


if __name__ == '__main__':
    unittest.main()
