import ast
import json
import pathlib
import re
import types
import unittest
from unittest.mock import patch


SOURCE = pathlib.Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()


def promotion_scripts():
    for block in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", SOURCE, re.S):
        if len(block) < 50_000:
            continue
        module = ast.parse(block)
        function = next(node for node in module.body
                        if isinstance(node, ast.FunctionDef) and node.name == 'promote_supervised_generation')
        for node in ast.walk(function):
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and 'def matching_active_generation()' in node.value:
                yield node.value


class CleanupRecoveryTests(unittest.TestCase):
    def test_both_clients_require_retirement_capability(self):
        functions = re.findall(r'^def supervisor_supports_safe_promotion\(.*?(?=^def )', SOURCE, re.M | re.S)
        self.assertEqual(len(functions), 2)
        capabilities = dict(preservesUnpromotedCandidates=True,
                            protectsInFlightPromotionFromReaping=True, durablePromotionState=True,
                            mcpCanaryVerifyTimeoutMs=120000, pinnedMcpSdkConfigVersion=1,
                            stableSdkHttpPublicationVersion=2, managedChromeExtensionReadinessVersion=2,
                            retiredGenerationProfileRetentionVersion=1, activeWorkCutoverContinuityVersion=2,
                            immutableBundleRecoveryVersion=2)
        for function in functions:
            scope = {}
            exec(function, scope)
            gate = scope['supervisor_supports_safe_promotion']
            for version in (None, 0, 1):
                current = dict(capabilities)
                if version is not None:
                    current['verifiedGenerationRetirementVersion'] = version
                self.assertEqual(gate('fixture', 49118, {'supervisor': {'capabilities': current}}), version == 1)

    def test_both_clients_require_complete_cleanup_for_timeout_recovery(self):
        scripts = list(promotion_scripts())
        self.assertEqual(len(scripts), 2)
        for script in scripts:
            module = ast.parse(script)
            recovery = next(node for node in ast.walk(module)
                            if isinstance(node, ast.Try) and node.handlers and
                            any(isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and
                                n.func.id == 'read_status_snapshot' for n in ast.walk(node)))
            # Exercise the actual embedded client recovery branch with an ambiguous transport.
            # No promotion request, credentials, guest or production runtime is accessed.
            body = ast.Module(body=[ast.For(target=ast.Name(id='attempt', ctx=ast.Store()),
                                           iter=ast.List(elts=[ast.Constant(1)], ctx=ast.Load()),
                                           body=[recovery], orelse=[])], type_ignores=[])
            # Replace only the transport try body; keep the production recovery/error handler.
            recovery.body = [ast.Raise(exc=ast.Call(func=ast.Name(id='TimeoutError', ctx=ast.Load()),
                                                   args=[ast.Constant('response lost')], keywords=[]), cause=None)]
            ast.fix_missing_locations(body)
            compiled = compile(body, '<real-promotion-recovery>', 'exec')
            for status in (None, 'pending', 'complete'):
                generation = {'status': 'ready'}
                if status:
                    generation['deployCleanup'] = {'status': status}
                scope = {'payload': {'generationId': 'next'}, 'success': False, 'json': json,
                         'read_status_snapshot': lambda: {'activeGenerationId': 'next', 'generations': {'next': generation}},
                         'classify_promotion_failure': lambda *_: 'cleanup_unverified',
                         'urllib': types.SimpleNamespace(error=types.SimpleNamespace(HTTPError=type('HTTPError', (Exception,), {})))}
                if status == 'complete':
                    exec(compiled, scope)
                    self.assertTrue(scope['success'])
                else:
                    with self.assertRaisesRegex(RuntimeError, 'cleanup_unverified'):
                        exec(compiled, scope)
                    self.assertFalse(scope['success'])


if __name__ == '__main__':
    unittest.main()