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
    def __init__(self, body=b'', status=200, headers=None):
        super().__init__(body)
        self.status = status
        self.headers = headers or {}


class GatewayPreflightTest(unittest.TestCase):
    def run_gate(self, script, gateway, preflight_status=204, preflight_header='ready'):
        responses = [Response(json.dumps({'ok': True, 'targetBaseUrl': gateway}).encode()),
                     Response(status=preflight_status,
                              headers={'x-aglit-model-gateway-preflight': preflight_header})]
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
                            'https://127.0.0.1', 'https://[::1]', 'https://console.aglit.app',
                            'https://temporary.trycloudflare.com', 'https://console.aglit.ai:55347', 'https://user:password@console.aglit.ai',
                            'https://console.aglit.ai/candidate', 'https://console.aglit.ai?upstream=local']:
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

    def test_requires_the_quota_free_post_preflight_after_durable_route_check(self):
        for script in scripts():
            request = self.run_gate(script, 'https://console.aglit.ai')
            self.assertEqual(request.call_count, 2)
            preflight = request.call_args.args[0]
            self.assertEqual(preflight.full_url,
                             'http://127.0.0.1:49281/backend-api/codex/preflight')
            self.assertEqual(preflight.data, b'{}')
            for status, header in [(200, 'ready'), (204, ''), (405, 'ready')]:
                with self.subTest(status=status, header=header), self.assertRaisesRegex(RuntimeError, 'refusing rollout'):
                    self.run_gate(script, 'https://console.aglit.ai', status, header)


if __name__ == '__main__':
    unittest.main()
