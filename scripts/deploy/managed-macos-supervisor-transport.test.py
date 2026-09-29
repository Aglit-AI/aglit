import ast
import base64
import pathlib
import re
import shlex
import unittest


SOURCE = pathlib.Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()


def supervisor_functions():
    blocks = re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", SOURCE, re.S)
    for block in blocks:
        if len(block) < 50_000:
            continue
        module = ast.parse(block)
        function = next(
            node for node in module.body
            if isinstance(node, ast.FunctionDef) and node.name == 'supervisor_python'
        )
        yield compile(ast.Module(body=[function], type_ignores=[]), '<supervisor-python>', 'exec')


class SupervisorTransportTests(unittest.TestCase):
    def test_guest_script_runs_once_over_ssh_and_propagates_its_error(self):
        functions = list(supervisor_functions())
        self.assertEqual(len(functions), 2)
        for compiled in functions:
            commands = []

            def guest_shell(vm_name, command, **kwargs):
                commands.append((vm_name, command, kwargs))
                raise RuntimeError('guest application refused connection')

            scope = {'base64': base64, 'shlex': shlex, 'tart_shell': guest_shell}
            exec(compiled, scope)
            with self.assertRaisesRegex(RuntimeError, 'guest application refused connection'):
                scope['supervisor_python']('guest', [], b'raise RuntimeError("test")', timeout=5)
            self.assertEqual(len(commands), 1)
            self.assertEqual(commands[0][0], 'guest')


if __name__ == '__main__':
    unittest.main()
