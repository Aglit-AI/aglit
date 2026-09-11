import ast
import io
import json
import re
import unittest
from pathlib import Path
from unittest.mock import patch


def scripts():
    source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
    result = []
    for block in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", source, re.S):
        for function in ast.parse(block).body:
            if isinstance(function, ast.FunctionDef) and function.name == 'verify_guest_model_gateway':
                captured = []
                scope = {'tart_python': lambda vm, args, script, **kwargs: captured.append(script)}
                exec(compile(ast.Module(body=[function], type_ignores=[]), '<gate>', 'exec'), scope)
                scope[function.name]('guest')
                result.extend(captured)
    return result


class Response(io.BytesIO):
    status = 200


class GatewayPreflightTest(unittest.TestCase):
    def run_gate(self, script, gateway, events=None):
        events = events if events is not None else [{'type': 'response.completed', 'response': {'status': 'completed'}}]
        responses = [Response(json.dumps({'ok': True, 'targetBaseUrl': gateway}).encode()),
                     Response(b''.join(b'data: ' + json.dumps(e).encode() + b'\n\n' for e in events))]
        with patch('os.path.isfile', return_value=True), patch('urllib.request.urlopen', side_effect=responses) as request, patch('sys.stdout', new=io.StringIO()):
            exec(compile(script, '<guest-gate>', 'exec'), {})
        return request

    def test_both_rollout_paths_gate_before_runtime_mutations(self):
        self.assertEqual(len(scripts()), 2)
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        self.assertEqual(source.count('            verify_guest_model_gateway(vm_name)\n            seed_remote_access_device('), 2)

    def test_rejects_candidate_and_unsafe_routes_even_when_liveness_is_ok(self):
        for script in scripts():
            for gateway in ['http://127.0.0.1:55347', 'http://192.168.64.1:8787', 'https://localhost',
                            'https://127.0.0.1', 'https://[::1]', 'https://app.aglit.dev',
                            'https://temporary.trycloudflare.com', 'https://app.aglit.ai:55347', 'https://user:password@app.aglit.ai',
                            'https://app.aglit.ai/candidate', 'https://app.aglit.ai?upstream=local']:
                with self.subTest(gateway=gateway), self.assertRaisesRegex(RuntimeError, 'durable HTTPS'):
                    self.run_gate(script, gateway)

    def test_direct_runtime_provider_does_not_require_an_unused_standalone_signer(self):
        for script in scripts():
            output = io.StringIO()
            with patch('os.path.isfile', return_value=False), patch('urllib.request.urlopen') as request, patch('sys.stdout', new=output):
                with self.assertRaises(SystemExit) as stopped:
                    exec(compile(script, '<guest-gate>', 'exec'), {})
            self.assertEqual(stopped.exception.code, 0)
            self.assertEqual(json.loads(output.getvalue()), {'signerGateApplicable': False, 'reason': 'no_standalone_signer'})
            request.assert_not_called()

    def test_requires_a_completed_real_response_after_durable_route_check(self):
        for script in scripts():
            request = self.run_gate(script, 'https://app.aglit.ai')
            self.assertEqual(request.call_count, 2)
            body = json.loads(request.call_args.args[0].data)
            self.assertTrue(body['stream'])
            self.assertFalse(body['store'])
            for events in [[], [{'type': 'response.failed'}], [{'type': 'response.incomplete'}],
                           [{'type': 'response.completed', 'response': {'status': 'failed'}}]]:
                with self.subTest(events=events), self.assertRaisesRegex(RuntimeError, 'refusing rollout'):
                    self.run_gate(script, 'https://app.aglit.ai', events)


if __name__ == '__main__':
    unittest.main()
