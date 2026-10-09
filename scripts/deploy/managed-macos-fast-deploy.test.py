import ast
import contextlib
import io
import json
import os
from pathlib import Path
import re
import shlex
import tempfile
import types
import unittest
from unittest import mock
import urllib.error

SCRIPT = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
MODULES = [ast.parse(block) for block in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", SCRIPT, re.S)]

def functions(name):
    return [node for tree in MODULES for node in tree.body
            if isinstance(node, ast.FunctionDef) and node.name == name]

class FastDeployTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        assert len(functions('install_fast_deploy_policy')) == 2
        assert len(functions('promote_supervised_generation')) == 2

    def test_readiness_probes_do_not_execute_and_maintenance_errors_do_not_block(self):
        for function in functions('install_fast_deploy_policy'):
            probes = ('ensure_guest_display_capture_ready', 'verify_guest_model_gateway',
                      'verify_guest_managed_capture_identity', 'ensure_guest_managed_permissions',
                      'wait_for_public_alias_health', 'assert_no_aglit_tcc_policy_rows')
            scope = {name: mock.Mock(side_effect=RuntimeError('must not probe')) for name in probes}
            originals = dict(scope)
            for name in ('record_guest_current_generation', 'prune_guest_demo_source_bundles',
                         'schedule_guest_deploy_cache_prune'):
                scope[name] = mock.Mock(side_effect=RuntimeError('maintenance unavailable'))
                scope[name].__name__ = name
            scope.update(supervisor_status=mock.Mock(return_value={'success': True, 'supervisor': {'activeGenerationId': 'new'}}),
                         tart_shell=mock.Mock(return_value=types.SimpleNamespace(returncode=0)), q=shlex.quote)
            exec(compile(ast.Module(body=[function], type_ignores=[]), '<fast-policy>', 'exec'), scope)
            scope['install_fast_deploy_policy']()
            for name in probes:
                self.assertIsNone(scope[name]('fixture'))
                originals[name].assert_not_called()
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertIsNone(scope['record_guest_current_generation']('fixture'))
            self.assertTrue(scope['supervisor_available']('vm', 49118, wait_seconds=180))
            scope['supervisor_status'].assert_called_once()
            scope['tart_shell'].reset_mock()
            self.assertTrue(scope['guest_target_app_exists']('vm', '/Applications/Aglit AI.app'))
            scope['tart_shell'].assert_called_once()

    def test_pending_cleanup_after_routing_is_accepted_without_a_second_launch(self):
        for function in functions('promote_supervised_generation'):
            captured = []
            def transport(vm, argv, script, **kwargs):
                captured.append((argv, script))
                return types.SimpleNamespace(stdout=b'{"activeGenerationId":"new"}')
            scope = dict(json=json, PROMOTE_TIMEOUT_SECONDS=30,
                         generation_promotion_payload=lambda app, gid: json.dumps({'appPath': app, 'generationId': gid}),
                         promotion_failure_classifier_source=lambda: 'def classify_promotion_failure(*args): return "failed"\n',
                         supervisor_python=transport)
            exec(compile(ast.Module(body=[function], type_ignores=[]), '<promotion-client>', 'exec'), scope)
            scope['promote_supervised_generation']('vm', '/missing-staged-app', 49118, 'new')
            argv, source = captured[0]
            requests = []
            def urlopen(request, **kwargs):
                requests.append(request.full_url)
                if request.full_url.endswith('/promote'):
                    raise urllib.error.HTTPError(request.full_url, 409, 'cleanup pending', {}, io.BytesIO(b'{"success":false,"activeGenerationId":"new","error":"generation_cleanup_incomplete"}'))
                status = {'supervisor': {'activeGenerationId': 'new', 'generations': {'new': {'status': 'ready', 'appPath': '/immutable-new', 'deployCleanup': {'status': 'pending'}}}}}
                return io.BytesIO(json.dumps(status).encode())
            with tempfile.TemporaryDirectory() as directory:
                config = Path(directory) / 'sdk.json'; config.write_text('{"token":"test-only"}')
                with mock.patch.dict(os.environ, {'AGLIT_API_SDK_IPC_CONFIG_PATH': str(config)}), \
                     mock.patch('sys.argv', ['client', *argv]), \
                     mock.patch('urllib.request.urlopen', side_effect=urlopen), \
                     contextlib.redirect_stdout(io.StringIO()) as output:
                    exec(compile(source, '<actual-promotion-client>', 'exec'), {})
                result = json.loads(output.getvalue())
                self.assertTrue(result['success'])
                self.assertEqual(result['activeGenerationId'], 'new')
                self.assertEqual(sum(url.endswith('/promote') for url in requests), 1)

if __name__ == '__main__': unittest.main()
