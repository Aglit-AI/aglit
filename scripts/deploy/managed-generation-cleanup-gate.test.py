import ast
import copy
import json
import os
import pathlib
import re
import types
import unittest
from unittest.mock import patch


SOURCE = pathlib.Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()


def rollout_modules():
    for block in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", SOURCE, re.S):
        if len(block) >= 50_000:
            yield ast.parse(block)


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
    def test_outer_exact_recovery_cannot_finalize_pending_cleanup(self):
        modules = list(rollout_modules())
        self.assertEqual(len(modules), 2)
        for module in modules:
            recovery = next(node for node in ast.walk(module)
                            if isinstance(node, ast.Try) and any(
                                isinstance(n, ast.Constant) and isinstance(n.value, str) and
                                'supervised promotion transport failed after commit' in n.value
                                for statement in node.body for n in ast.walk(statement)) and any(
                                isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and
                                n.func.id == 'verify_managed_supervisor_handoff'
                                for statement in node.body if isinstance(statement, ast.Assign)
                                for n in ast.walk(statement)))
            body = ast.Module(body=[ast.For(target=ast.Name(id='fixture', ctx=ast.Store()),
                                           iter=ast.List(elts=[ast.Constant(1)], ctx=ast.Load()),
                                           body=[copy.deepcopy(recovery)], orelse=[])], type_ignores=[])
            ast.fix_missing_locations(body)
            compiled = compile(body, '<real-outer-recovery>', 'exec')
            for cleanup in (None, 'pending', 'complete'):
                active = {'appPath': '/fixture/next.app'}
                if cleanup:
                    active['deployCleanup'] = {'status': cleanup}
                receipt = {'supervisor': {'activeGenerationId': 'next',
                           'generations': {'next': active, 'old': {'status': 'draining'}}}}
                calls = []
                scope = dict(vm_name='fixture', supervisor_port=49118,
                             requested_generation_id='next', expected_promoted_supervisor_fingerprint='build',
                             pre_promotion_handoff={}, canonical_preserved=True, device_id='fixture',
                             device_name='fixture', slug='fixture', guest={}, backup_app=None,
                             supervised_canonical_replaced=False, started_at=0, recovery_started_at=0,
                             guest_lock_acquired=False, results=[],
                             time=types.SimpleNamespace(time=lambda: 1),
                             sys=types.SimpleNamespace(stderr=None),
                             verify_managed_supervisor_handoff=lambda *_: receipt,
                             supervisor_supports_safe_promotion=lambda *a, **k: True,
                             print=lambda *a, **k: None)
                for name in ('wait_for_public_alias_health', 'record_guest_current_generation',
                             'complete_guest_demo_replacement', 'prune_guest_demo_source_bundles',
                             'schedule_guest_deploy_cache_prune', 'release_guest_deploy_lock'):
                    scope[name] = lambda *a, _name=name, **k: calls.append(_name)
                exec(compiled, scope)
                self.assertEqual(len(scope['results']), int(cleanup == 'complete'))
                self.assertEqual(bool(calls), cleanup == 'complete')
                self.assertEqual(receipt['supervisor']['generations']['old']['status'], 'draining')

    def test_canonical_recovery_requires_exact_active_complete_receipt(self):
        modules = list(rollout_modules())
        self.assertEqual(len(modules), 2)
        for module in modules:
            function = next(node for node in module.body if isinstance(node, ast.FunctionDef)
                            and node.name == 'recovered_canonical_generation_is_ready')
            compiled = compile(ast.Module(body=[function], type_ignores=[]),
                               '<real-canonical-recovery>', 'exec')
            for cleanup, active_id in ((None, 'next'), ('pending', 'next'),
                                       ('complete', 'other'), ('complete', 'next'),
                                       ('transition', 'next')):
                clock = [0]
                active = dict(appPath='/fixture/next.app', mainPort=49117, remotePort=49119,
                              lastHealth=dict(ok=True, mainOk=True, remoteOk=True))
                if cleanup:
                    active['deployCleanup'] = {'status': 'pending' if cleanup == 'transition' else cleanup}
                receipt = {'supervisor': {'activeGenerationId': active_id,
                           'generations': {active_id: active, 'old': {'status': 'draining'}}}}
                calls = []
                def sleep(_seconds):
                    clock[0] += 1
                    if cleanup == 'transition':
                        active['deployCleanup']['status'] = 'complete'
                build = dict(target={'fingerprint': 'build'}, staged={'fingerprint': 'build'},
                             live={'fingerprint': 'build'})
                def remote(*args, **kwargs):
                    calls.append(args)
                    return types.SimpleNamespace(stdout=json.dumps(build).encode())
                scope = dict(time=types.SimpleNamespace(time=lambda: clock[0], sleep=sleep),
                             os=os, json=json, supervisor_status=lambda *_: receipt,
                             supervisor_python=remote, print=lambda *a, **k: None)
                exec(compiled, scope)
                result = scope[function.name]('fixture', 49118, '/fixture/next.app',
                                              '/fixture/staged.app', 'next', wait_seconds=3)
                self.assertEqual(result, cleanup in ('complete', 'transition') and active_id == 'next')
                self.assertEqual(bool(calls), result)
                self.assertEqual(receipt['supervisor']['generations']['old']['status'], 'draining')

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