import ast
import io
import json
import re
import unittest
from pathlib import Path
from unittest.mock import patch


def functions():
    result = []
    source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
    for block in re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", source, re.S):
        nodes = [node for node in ast.parse(block).body if isinstance(node, ast.FunctionDef) and node.name in ('managed_controller_idle_probe_source', 'reload_managed_supervisor_launch_agent')]
        if nodes:
            scope = {'json': json}
            exec(compile(ast.Module(body=nodes, type_ignores=[]), '<maintenance>', 'exec'), scope)
            result.append(scope)
    return result


class Response(io.BytesIO):
    def __init__(self, data):
        super().__init__(json.dumps(data).encode())


class IdleControllerMaintenanceTest(unittest.TestCase):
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
