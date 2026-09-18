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
        nodes = [node for node in ast.parse(block).body if isinstance(node, ast.FunctionDef) and node.name in ('managed_controller_idle_probe_source', 'reload_managed_supervisor_launch_agent', 'recover_unhealthy_supervisor_with_staged_app', 'generation_promotion_payload', 'promote_supervised_generation', 'supervisor_python', 'sanitized_deploy_failure', 'promotion_requires_recovery', 'promotion_failure_classifier_source')]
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

    def supervisor(self):
        return {'activeGenerationId': 'old', 'process': {'pid': 101},
                'persistentPublisher': {'ready': False},
                'generations': {'old': {'id': 'old', 'pid': 201, 'mainPort': 5001},
                                'retired': {'id': 'retired', 'pid': 202, 'mainPort': 5002}}}

    def drain(self):
        return {'success': True, 'activeProviderInvocations': 0, 'activeWebRtcSessions': 0,
                'unknownProviderLinkages': 0, 'activeTaskRuns': []}

    def execute(self, source, supervisor=None, drains=None, argv=None):
        supervisor = supervisor or self.supervisor()
        responses = [Response({'supervisor': supervisor})] + [Response(d) for d in (drains or [self.drain(), self.drain()])]
        scope = {}
        with patch('builtins.open', side_effect=lambda path, mode='r': io.BytesIO(b'plist') if mode == 'rb' else io.StringIO('{"token":"test"}')), patch('os.kill'), patch('urllib.request.urlopen', side_effect=responses), patch('sys.argv', argv or ['probe']), patch('subprocess.run') as launch:
            self.last_launch = launch
            exec(compile(source, '<guest>', 'exec'), scope)
            result = scope['idle_snapshot'](49118) if argv is None else None
        return result, launch

    def test_both_adapters_have_identical_probe_and_pre_promotion_gate(self):
        scopes = functions()
        self.assertEqual(len(scopes), 2)
        self.assertEqual(scopes[0]['managed_controller_idle_probe_source'](), scopes[1]['managed_controller_idle_probe_source']())
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        self.assertEqual(source.count('idle controller upgraded before promotion; preserved previous active generation and capture'), 2)
        self.assertEqual(source.count('candidate_fingerprint, allow_kickstart=False)'), 2)

    def test_every_live_owner_must_be_exactly_idle(self):
        for scope in functions():
            source = scope['managed_controller_idle_probe_source']()
            self.assertTrue(self.execute(source)[0]['safe'])
            for key, value in [('activeProviderInvocations', 1), ('activeWebRtcSessions', 1), ('unknownProviderLinkages', 1), ('activeTaskRuns', [{}])]:
                retired = self.drain(); retired[key] = value
                self.assertFalse(self.execute(source, drains=[self.drain(), retired])[0]['safe'])

    def test_missing_or_coerced_counts_fail_closed(self):
        for scope in functions():
            for key in ['activeProviderInvocations', 'activeWebRtcSessions', 'unknownProviderLinkages']:
                for value in [None, False, '0']:
                    d = self.drain();d[key] = value
                    self.assertFalse(self.execute(scope['managed_controller_idle_probe_source'](), drains=[d])[0]['safe'])
            d = self.drain();del d['activeTaskRuns']
            self.assertFalse(self.execute(scope['managed_controller_idle_probe_source'](), drains=[d])[0]['safe'])

    def test_ready_or_unknown_publisher_blocks_reload(self):
        for scope in functions():
            for publisher in [None, False, {}, {'ready': True}]:
                s = self.supervisor();s['persistentPublisher'] = publisher
                self.assertFalse(self.execute(scope['managed_controller_idle_probe_source'](), supervisor=s)[0]['safe'])

    def test_status_challenge_retries_with_existing_auth_only_on_401(self):
        for scope in functions():
            source = scope['managed_controller_idle_probe_source']()
            requests = []
            responses = iter([urllib.error.HTTPError('http://localhost', 401, 'challenge', {}, None), Response({'supervisor': self.supervisor()}), Response(self.drain()), Response(self.drain())])
            def get(request, **kwargs):
                requests.append(dict(request.header_items()))
                response = next(responses)
                if isinstance(response, Exception):
                    raise response
                return response
            namespace = {}
            with patch('builtins.open', side_effect=lambda path, mode='r': io.BytesIO(b'plist') if mode == 'rb' else io.StringIO('{"token":"test"}')), patch('os.kill'), patch('urllib.request.urlopen', side_effect=get):
                exec(source, namespace)
                self.assertTrue(namespace['idle_snapshot'](49118)['safe'])
            self.assertNotIn('X-aglit-sdk-authorization', requests[0])
            self.assertEqual(requests[1].get('X-aglit-sdk-authorization'), 'test')

    def test_reload_waits_for_old_removal_and_requires_a_different_configured_owner(self):
        for scope in functions():
            captured = []
            scope['supervisor_python'] = lambda vm, args, source, **kwargs: captured.append((args, source, kwargs))
            scope['reload_managed_supervisor_launch_agent']('guest', {'controllerPid': 101}, 49118)
            self.assertFalse(captured[0][2]['allow_tart_fallback'])
            # Execute the canonical launchctl tail; idle checks are separately tested.
            script = captured[0][1].decode().split("uid = str(os.getuid())", 1)[1]
            script = "uid = str(os.getuid())" + script
            calls = []
            printed = iter([subprocess.CompletedProcess([], 0, 'program = /Applications/Aglit AI.app/Contents/MacOS/Aglit AI\npid = 101'), subprocess.CompletedProcess([], 113, ''), subprocess.CompletedProcess([], 0, 'program = /Applications/Aglit AI.app/Contents/MacOS/Aglit AI\npid = 303')])
            def launch(argv, **kwargs):
                calls.append(argv[1])
                return next(printed) if argv[1] == 'print' else subprocess.CompletedProcess(argv, 0, '')
            namespace = {'os': __import__('os'), 'subprocess': subprocess, 'sys': type('Args', (), {'argv': ['guest', '49118']})(), 'expected': {'controllerPid': 101}, 'plistlib': __import__('plistlib')}
            with patch('builtins.open', return_value=io.BytesIO(b'plist')), patch('plistlib.load', return_value={'ProgramArguments': ['/Applications/Aglit AI.app/Contents/MacOS/Aglit AI']}), patch('subprocess.run', side_effect=launch), patch('os.kill'), patch('time.sleep'):
                exec(script, namespace)
            self.assertLess(calls.index('print'), calls.index('bootstrap'))
            self.assertEqual(calls[:5], ['bootout', 'print', 'print', 'enable', 'bootstrap'])
            self.assertEqual(calls[-1], 'kickstart')

    def test_reload_rejects_still_exiting_or_ambiguous_replacement_without_kickstart(self):
        for scope in functions():
            captured = []
            scope['supervisor_python'] = lambda vm, args, source, **kwargs: captured.append(source)
            scope['reload_managed_supervisor_launch_agent']('guest', {'controllerPid': 101}, 49118)
            script = 'uid = str(os.getuid())' + captured[0].decode().split('uid = str(os.getuid())', 1)[1]
            for still_exiting, program, pid in [(True, '/Applications/Aglit AI.app/Contents/MacOS/Aglit AI', 101), (False, '/wrong/app', 303), (False, '/Applications/Aglit AI.app/Contents/MacOS/Aglit AI', 101)]:
                calls = []
                responses = iter([subprocess.CompletedProcess([], 0 if still_exiting else 113, 'program = old\npid = 101'), subprocess.CompletedProcess([], 0, f'program = {program}\npid = {pid}')])
                def launch(argv, **kwargs):
                    calls.append(argv[1])
                    return next(responses) if argv[1] == 'print' else subprocess.CompletedProcess(argv, 0, '')
                namespace = {'os': __import__('os'), 'subprocess': subprocess, 'sys': type('Args', (), {'argv': ['guest', '49118']})(), 'expected': {'controllerPid': 101}, 'plistlib': __import__('plistlib')}
                with patch('builtins.open', return_value=io.BytesIO(b'plist')), patch('plistlib.load', return_value={'ProgramArguments': ['/Applications/Aglit AI.app/Contents/MacOS/Aglit AI']}), patch('subprocess.run', side_effect=launch), patch('os.kill'), patch('time.sleep'), patch('time.monotonic', side_effect=[0, 31] if still_exiting else [0, 0]):
                    with self.assertRaises(RuntimeError):
                        exec(script, namespace)
                self.assertNotIn('kickstart', calls)
                if still_exiting:
                    self.assertNotIn('bootstrap', calls)

    def test_mutating_transport_selects_tart_after_readonly_direct_failure_once(self):
        for scope in functions():
            calls = []
            def run(command, **kwargs):
                calls.append(command)
                if command[0] == 'ssh':
                    raise RuntimeError('direct transport unavailable')
                return subprocess.CompletedProcess(command, 0, b'aglit-readonly-transport-ready' if 'aglit-readonly-transport-ready' in command[-1] else b'complete')
            scope.update(run=run, prefer_direct_supervisor_ssh=True, guest_supervisor_ssh_targets={'guest': 'actual-guest'}, tart='/canonical/tart')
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
            scope.update(run=run, prefer_direct_supervisor_ssh=True, guest_supervisor_ssh_targets={'guest': 'actual-guest'}, tart='/canonical/tart')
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

    def test_unsupported_promotion_flags_fail_before_any_control_request(self):
        for scope in functions():
            for interrupt, skip in [(True, False), (False, True), (True, True)]:
                calls = []
                scope.update(allow_active_webrtc_promotion=interrupt, skip_desktop_capture_ready_gate=skip, PROMOTE_TIMEOUT_SECONDS=30)
                scope['supervisor_python'] = lambda *args, **kwargs: calls.append(args)
                with self.assertRaisesRegex(RuntimeError, 'does not support'):
                    scope['promote_supervised_generation']('guest', '/reviewed/signed.app', 49118, 'generation')
                self.assertEqual(calls, [])

    def test_unavailable_controller_recovery_never_mutates_or_signals_live_roots(self):
        for scope in functions():
            mutations = []
            for name in ['install_staged_app_for_supervised_promotion', 'set_managed_supervisor_app_path', 'preflight_managed_supervisor_handoff', 'reload_managed_supervisor_launch_agent']:
                scope[name] = lambda *args, **kwargs: mutations.append(args)
            for evidence in [{'safe': False, 'reason': 'idle-drain-unavailable'}, {'safe': False, 'reason': 'live-generation-work-or-unknown'}]:
                scope['managed_controller_idle_snapshot'] = lambda *args: evidence
                with self.assertRaisesRegex(RuntimeError, 'preserving live roots and providers'):
                    scope['recover_unhealthy_supervisor_with_staged_app']('guest', 'stage', 'target', 'backup', 49118)
                self.assertEqual(mutations, [])

    def test_recovery_requires_unchanged_fresh_idle_before_canonical_staging(self):
        for scope in functions():
            idle = {'safe': True, 'controllerPid': 101, 'activeGenerationId': 'old', 'owners': [['old', 201, 5001]], 'launchConfigSha256': 'same'}
            observations = iter([idle, {**idle, 'controllerPid': 303}])
            scope['managed_controller_idle_snapshot'] = lambda *args: next(observations)
            scope['preflight_managed_supervisor_handoff'] = lambda *args: {'candidateBuild': {'supervisorFingerprint': 'new'}}
            staged = []
            scope['install_staged_app_for_supervised_promotion'] = lambda *args: staged.append(args)
            with self.assertRaisesRegex(RuntimeError, 'changed before signed recovery staging'):
                scope['recover_unhealthy_supervisor_with_staged_app']('guest', 'stage', 'target', 'backup', 49118)
            self.assertEqual(staged, [])

    def test_reload_rechecks_owner_active_and_config_before_launchctl(self):
        for scope in functions():
            evidence = self.execute(scope['managed_controller_idle_probe_source']())[0]
            captured = []
            scope['supervisor_python'] = lambda vm, args, source, **kwargs: captured.append((args, source))
            scope['reload_managed_supervisor_launch_agent']('guest', evidence, 49118)
            argv, script = captured[0]
            for key, value in [('controllerPid', 999), ('activeGenerationId', 'new'), ('launchConfigSha256', 'changed')]:
                expected = {**evidence, key: value}
                with self.assertRaisesRegex(RuntimeError, 'changed before idle reload'):
                    self.execute(script.decode(), argv=['guest', '49118', json.dumps(expected)])
                self.last_launch.assert_not_called()


if __name__ == '__main__':
    unittest.main()
