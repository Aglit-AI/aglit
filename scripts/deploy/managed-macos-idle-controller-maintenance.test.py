import ast
import base64
import shlex
import sys
import io
import json
import re
import unittest
import subprocess
import urllib.error
from pathlib import Path
from unittest.mock import patch


def functions():
    result = []
    source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
    for block in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", source, re.S):
        nodes = [node for node in ast.parse(block).body if isinstance(node, ast.FunctionDef) and node.name in ('reload_managed_supervisor_launch_agent', 'recover_unhealthy_supervisor_with_staged_app', 'generation_promotion_payload', 'promote_supervised_generation', 'supervisor_python', 'sanitized_deploy_failure', 'promotion_requires_recovery', 'promotion_failure_classifier_source')]
        if nodes:
            scope = {'json': json, 'base64': base64, 'shlex': shlex}
            exec(compile(ast.Module(body=nodes, type_ignores=[]), '<maintenance>', 'exec'), scope)
            result.append(scope)
    return result


class Response(io.BytesIO):
    def __init__(self, data):
        super().__init__(json.dumps(data).encode())


class IdleControllerMaintenanceTest(unittest.TestCase):
    def test_submission_requires_requested_record_or_exact_active_pointer(self):
        for scope in functions():
            for status, expected in [
                ({'supervisor': {'generations': {}, 'activeGenerationId': 'old'}}, False),
                ({'supervisor': {'generations': {'requested': {'status': 'failed'}}}}, True),
                ({'supervisor': {'activeGenerationId': 'requested'}}, True),
                ({'supervisor': {'generations': {'requested': None}}}, False),
                (None, False),
            ]:
                scope['supervisor_status'] = lambda *args: status
                self.assertEqual(scope['promotion_requires_recovery']('guest', 49118, 'requested'), expected)
            def unavailable(*args):
                raise RuntimeError('unavailable')
            scope['supervisor_status'] = unavailable
            self.assertFalse(scope['promotion_requires_recovery']('guest', 49118, 'requested'))

    def test_terminal_rejection_skips_recovery_only_with_healthy_different_active(self):
        for scope in functions():
            for terminal in ['failed', 'stopped']:
                for active_id, main_ok, remote_ok, expected in [
                    ('old', True, True, False),
                    ('requested', True, True, True),
                    ('old', False, True, True),
                    ('old', True, False, True),
                    ('old', 1, True, True),
                    ('old', True, None, True),
                ]:
                    status = {'supervisor': {'activeGenerationId': active_id, 'generations': {
                        'requested': {'status': terminal},
                        'old': {'lastHealth': {'mainOk': main_ok, 'remoteOk': remote_ok}},
                    }}}
                    scope['supervisor_status'] = lambda *args: status
                    self.assertEqual(scope['promotion_requires_recovery']('guest', 49118, 'requested'), expected)
            for phase in ['starting', 'trial', 'active', 'draining']:
                status = {'supervisor': {'activeGenerationId': 'old', 'generations': {
                    'requested': {'status': phase},
                    'old': {'lastHealth': {'mainOk': True, 'remoteOk': True}},
                }}}
                scope['supervisor_status'] = lambda *args: status
                self.assertTrue(scope['promotion_requires_recovery']('guest', 49118, 'requested'))

    def test_unrecorded_submission_exits_before_rollback_or_recovery(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        prefixes = re.findall(r"        except Exception as exc:\n(            failure_summary = sanitized_deploy_failure\(exc\).*?)            if asar_backup:", source, re.S)
        self.assertEqual(len(prefixes), 2)
        for scope, prefix in zip(functions(), prefixes):
            for recorded in [False, True]:
                calls = []
                scope.update(sys=sys, vm_name='guest', supervisor_port=49118, requested_generation_id='requested',
                             supervised_promote_attempted=True, guest_lock_acquired=True, slug='guest',
                             promotion_requires_recovery=lambda *args: recorded,
                             release_guest_deploy_lock=lambda *args: calls.append('release'),
                             recovery=lambda: calls.append('recovery'))
                # Execute the actual outer failure gate, substituting a recovery sentinel
                # immediately after it. Absent/unknown submission must never reach it.
                body = '\n'.join(line[12:] for line in prefix.splitlines())
                program = 'try:\n    raise RuntimeError("secret")\nexcept Exception as exc:\n' + '\n'.join('    ' + line for line in body.splitlines()) + '\n    recovery()\n'
                with patch('sys.stderr', io.StringIO()):
                    if recorded:
                        exec(program, scope)
                        self.assertEqual(calls, ['recovery'])
                    else:
                        with self.assertRaises(SystemExit):
                            exec(program, scope)
                        self.assertEqual(calls, ['release'])
                        self.assertFalse(scope['guest_lock_acquired'])

    def test_original_failure_summary_never_echoes_command_or_secret(self):
        for scope in functions():
            error = RuntimeError('command base64-secret sdk-token-secret status=500 Candidate packaged SDK could not load Cannot find module @aglit-ai/sdk')
            summary = scope['sanitized_deploy_failure'](error)
            self.assertIn('HTTP 500', summary)
            self.assertIn('packaged SDK module resolution failed', summary)
            self.assertNotIn('secret', summary)
            source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
            self.assertEqual(source.count("failure_summary}', file=sys.stderr, flush=True)"), 2)
            self.assertEqual(source.count("raise SystemExit(f'guest deploy failed without recoverable promotion: {failure_summary}') from None"), 2)

    def test_tart_only_mutation_also_has_independent_readonly_preflight(self):
        for scope in functions():
            calls = []
            scope.update(prefer_direct_supervisor_ssh=False, guest_supervisor_ssh_targets={}, tart='tart')
            def run(command, **kwargs):
                calls.append(command)
                return subprocess.CompletedProcess(command, 0, b'aglit-readonly-transport-ready\n' if len(calls) == 1 else b'{}', b'')
            scope['run'] = run
            scope['supervisor_python']('guest', [], b'MUTATION', allow_tart_fallback=False, preflight_transport=True)
            self.assertEqual(len(calls), 2)
            self.assertIn('print("aglit-readonly-transport-ready")', calls[0])
            self.assertNotIn('print("aglit-readonly-transport-ready")', calls[1])

    def test_http_error_classifier_outputs_only_fixed_gate_phase_and_status(self):
        cases = [
            ({'message': 'MCP verification failed SECRET (post-promotion, agent=SECRET)'}, 500, 'mcp', 'post-promotion'),
            ({'generation': {'lastError': 'MCP verification failed (candidate, agent=SECRET)'}}, 500, 'mcp', 'candidate'),
            ({'message': 'desktop capture failed SECRET'}, 500, 'capture', 'unknown'),
            ({'message': 'Candidate extension status endpoint failed SECRET'}, 500, 'extension', 'unknown'),
            ({'message': 'did not pass stable routed verification: SECRET'}, 500, 'routing', 'unknown'),
            ('SECRET malformed body', None, 'unknown', 'unknown'),
            ({'message': {'token': 'SECRET'}, 'generation': 'SECRET'}, 'SECRET', 'unknown', 'unknown'),
        ]
        for scope in functions():
            guest = {}
            exec(scope['promotion_failure_classifier_source'](), guest)
            for body, status, gate, phase in cases:
                classified = guest['classify_promotion_failure'](body, status)
                code = status if type(status) is int else 'unknown'
                self.assertEqual(classified, f'promotion_gate={gate} promotion_phase={phase} status={code}')
                summary = scope['sanitized_deploy_failure'](RuntimeError(classified))
                self.assertIn(f'gate={gate}', summary)
                self.assertIn(f'phase={phase}', summary)
                self.assertNotIn('SECRET', summary)

    def test_staging_and_lifecycle_failures_survive_the_transport_without_secrets(self):
        cases = [
            ({'message': 'Refusing to replace existing immutable generation path: /SECRET'}, 'staging', 'immutable-generation-exists'),
            ({'message': 'Generation executable does not exist: /SECRET'}, 'staging', 'generation-executable-missing'),
            ({'message': "Cannot find module './sqlite-task-discovery-index.cjs' SECRET"}, 'mcp', 'packaged-module-missing'),
            ({'error': 'generation_not_prepared', 'token': 'SECRET'}, 'lifecycle', 'generation-not-prepared'),
            ({'error': 'native_artifact_provenance_invalid', 'message': 'SECRET'}, 'signature', 'native-provenance-invalid'),
            ({'message': 'ENOENT: no such file or directory, lstat SECRET'}, 'staging', 'filesystem-path-missing'),
            ({'message': 'code object is not signed at all SECRET'}, 'signature', 'signature-missing'),
        ]
        for scope in functions():
            guest = {}
            exec(scope['promotion_failure_classifier_source'](), guest)
            for body, gate, reason in cases:
                with self.subTest(body=body):
                    classified = guest['classify_promotion_failure'](body, 500)
                    self.assertIn(f'promotion_gate={gate}', classified)
                    self.assertIn(f'reason={reason}', classified)
                    summary = scope['sanitized_deploy_failure'](RuntimeError(classified))
                    self.assertIn(f'gate={gate}', summary)
                    self.assertIn(f'reason={reason}', summary)
                    self.assertNotIn('SECRET', summary)

    def test_extension_version_failure_is_actionable_without_leaking_details(self):
        for scope in functions():
            guest = {}
            exec(scope['promotion_failure_classifier_source'](), guest)
            classified = guest['classify_promotion_failure']({'message': 'Managed Chrome extension content changed without a version bump (still SECRET)'}, 500)
            summary = scope['sanitized_deploy_failure'](RuntimeError(classified))
            self.assertIn('reason=extension-version-reused', summary)
            self.assertNotIn('SECRET', summary)

    def test_controller_reload_uses_the_verified_restart_without_idle_gate(self):
        scopes = functions()
        self.assertEqual(len(scopes), 2)
        for scope in scopes:
            calls = []
            scope['restart_supervisor'] = lambda vm, port: calls.append((vm, port))
            scope['reload_managed_supervisor_launch_agent']('guest')
            self.assertEqual(calls, [('guest', 49118)])

    def test_mutating_transport_selects_tart_after_readonly_direct_failure_once(self):
        for scope in functions():
            calls = []
            def run(command, **kwargs):
                calls.append(command)
                if command[0] == 'ssh':
                    raise RuntimeError('direct transport unavailable')
                return subprocess.CompletedProcess(command, 0, b'aglit-readonly-transport-ready' if 'aglit-readonly-transport-ready' in command[-1] else b'complete')
            scope.update(run=run, prefer_direct_supervisor_ssh=True, direct_supervisor_ssh_unavailable=set(), guest_supervisor_ssh_targets={'guest': 'actual-guest'}, tart='/canonical/tart')
            scope['supervisor_python']('guest', [], b'MUTATION', timeout=120, allow_tart_fallback=False, preflight_transport=True)
            self.assertEqual([command[0] for command in calls], ['ssh', '/canonical/tart', '/canonical/tart'])
            self.assertIn('aglit-readonly-transport-ready', calls[0][-1])
            self.assertEqual(base64.b64decode(calls[2][-1]), b'MUTATION')

    def test_direct_mutation_failure_is_never_replayed_after_successful_preflight(self):
        for scope in functions():
            calls = []
            def run(command, **kwargs):
                calls.append(command)
                if len(calls) == 1:
                    return subprocess.CompletedProcess(command, 0, b'aglit-readonly-transport-ready\n')
                raise RuntimeError('mutation outcome unknown')
            scope.update(run=run, prefer_direct_supervisor_ssh=True, direct_supervisor_ssh_unavailable=set(), guest_supervisor_ssh_targets={'guest': 'actual-guest'}, tart='/canonical/tart')
            with self.assertRaisesRegex(RuntimeError, 'outcome unknown'):
                scope['supervisor_python']('guest', [], b'MUTATION', timeout=120, allow_tart_fallback=False, preflight_transport=True)
            self.assertEqual([command[0] for command in calls], ['ssh', 'ssh'])

    def test_standard_promotion_serializes_only_approved_lifecycle_fields(self):
        for scope in functions():
            calls = []
            scope.update(allow_active_webrtc_promotion=False, skip_desktop_capture_ready_gate=False, PROMOTE_TIMEOUT_SECONDS=30)
            scope['supervisor_python'] = lambda vm, args, script, **kwargs: calls.append((args, kwargs)) or subprocess.CompletedProcess([], 0, b'{"success":true}')
            self.assertTrue(scope['promote_supervised_generation']('guest', '/reviewed/signed.app', 49118, 'generation')['success'])
            payload = json.loads(calls[0][0][1])
            self.assertEqual(payload, {'appPath': '/reviewed/signed.app', 'generationId': 'generation'})
            self.assertFalse(calls[0][1]['allow_tart_fallback'])
            self.assertTrue(calls[0][1]['preflight_transport'])

    def test_unavailable_controller_recovery_promotes_signed_stage_without_idle_gating(self):
        for scope in functions():
            calls = []
            scope['install_staged_app_for_supervised_promotion'] = lambda *args: calls.append(('install', args))
            scope['set_managed_supervisor_app_path'] = lambda *args: calls.append(('configure', args))
            scope['reload_managed_supervisor_launch_agent'] = lambda *args: calls.append(('reload', args))
            scope['recover_unhealthy_supervisor_with_staged_app']('guest', 'stage', 'target', 'backup', 49118)
            self.assertEqual([name for name, _ in calls], ['install', 'configure', 'reload'])



if __name__ == '__main__':
    unittest.main()
