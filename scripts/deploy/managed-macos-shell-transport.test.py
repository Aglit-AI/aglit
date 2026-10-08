import re
import shlex
import subprocess
import sys
import unittest
from pathlib import Path


SOURCE = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()


class ShellTransportTests(unittest.TestCase):
    def implementations(self):
        functions = re.findall(r'def tart_shell\(.*?(?=\ndef guest_path_exists)', SOURCE, re.S)
        self.assertEqual(len(functions), 2)
        for function in functions:
            calls = []

            def run(argv, *, input_bytes, timeout, check):
                self.assertEqual(argv[0], 'ssh')
                self.assertLess(len(argv[-1]), 2048)
                calls.append((argv, input_bytes))
                remote = shlex.split(argv[-1])
                return subprocess.run([sys.executable, *remote[1:]], input=input_bytes,
                                      capture_output=True, check=check, timeout=timeout)

            scope = {'guest_supervisor_ssh_targets': {'guest': 'admin@127.0.0.1'},
                     'guest_shell_ssh_unavailable': set(), 'shlex': shlex, 'run': run}
            exec(function, scope)
            yield scope['tart_shell'], calls

    def test_large_script_and_binary_stdin_are_preserved(self):
        script = '# ' + ('retention Unicode é ' * 22000) + '\n'
        script += "python3 -c 'import sys;sys.stdout.buffer.write(sys.stdin.buffer.read())'"
        payload = b'\x00\xffsecret input\n$()`quoted`\n'
        for shell, calls in self.implementations():
            result = shell('guest', script, input_bytes=payload, timeout=15)
            self.assertEqual(result.stdout, payload)
            self.assertEqual(result.returncode, 0)
            self.assertEqual(len(calls), 1)
            self.assertNotIn('secret input', calls[0][0][-1])

    def test_exit_status_and_empty_stdin(self):
        for shell, calls in self.implementations():
            result = shell('guest', "printf 'ok'", timeout=15)
            self.assertEqual(result.stdout, b'ok')
            result = shell('guest', 'exit 7', check=False, timeout=15)
            self.assertEqual(result.returncode, 7)
            with self.assertRaises(RuntimeError):
                shell('guest', 'exit 7', timeout=15)

    def test_invalid_frames_do_not_execute_shell(self):
        for shell, calls in self.implementations():
            shell('guest', 'true', timeout=15)
            remote = shlex.split(calls[0][0][-1])
            for frame in [b'', (99).to_bytes(8, 'big') + b'exit 0',
                          (64 * 1024 * 1024 + 1).to_bytes(8, 'big')]:
                result = subprocess.run([sys.executable, *remote[1:]], input=frame,
                                        capture_output=True, timeout=15)
                self.assertEqual(result.returncode, 125)

    def test_post_promotion_recovery_failure_is_reported_without_failing_release(self):
        block = SOURCE[SOURCE.rindex('if [[ "$GUEST_TARGET_COUNT" != "0" ]]; then'):]
        block = block.split('\ntrap - ERR', 1)[0]
        prelude = '''set -euo pipefail
trap 'echo unexpected-error >&2; exit 88' ERR
GUEST_TARGET_COUNT=1
GUEST_TARGETS_B64=e30=
ROOT_DIR="$1"
node() { cat >/dev/null; printf '{}'; }
shell_quote() { printf '%s' "$1"; }
run_host_shell() { cat >/dev/null; return 9; }
'''
        result = subprocess.run(['/bin/bash', '-c', prelude + block + '\necho completed',
                                 'test', str(Path(__file__).resolve().parents[2])],
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('provisioning deferred', result.stderr)
        self.assertIn('completed', result.stdout)
        self.assertNotIn('unexpected-error', result.stderr)


if __name__ == '__main__':
    unittest.main()
