import re
import os
import io
import json
import tempfile
import textwrap
from contextlib import redirect_stdout
from unittest.mock import patch, Mock, mock_open
import unittest
from pathlib import Path


class SupervisorAdoptionTest(unittest.TestCase):
    def test_remote_maintenance_reload_replaces_controller_without_service_adoption(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        reloads = re.findall(
            r'^def reload_managed_supervisor_launch_agent\(.*?(?=^def )',
            source, re.MULTILINE | re.DOTALL,
        )
        self.assertEqual(len(reloads), 2)
        self.assertIn('restart_supervisor(vm_name, remote_port)', reloads[0])
        self.assertNotIn('restart_supervisor(vm_name, remote_port)', reloads[1])
        self.assertIn("['launchctl', 'bootout', f'{domain}/{label}']", reloads[1])
        self.assertIn("['launchctl', 'bootstrap', domain, plist]", reloads[1])
        self.assertIn('loaded_program() != expected_program', reloads[1])
        self.assertIn('reported_fingerprint == expected_fingerprint', reloads[1])
        self.assertIn('after_pid and after_pid != before_pid', reloads[1])
        activations = re.findall(
            r"if handoff\.get\('updateRequired'\):.*?"
            r"verify_managed_supervisor_handoff\(", source, re.DOTALL,
        )
        self.assertEqual(len(activations), 2)
        self.assertIn('if allow_active_webrtc_promotion:', activations[1])
        self.assertIn('reload_managed_supervisor_launch_agent(vm_name)', activations[1])

    def test_legacy_upgrade_requires_explicit_maintenance_without_new_drain_endpoint(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        blocks = re.findall(
            r'                if supervisor_lacks_safe_promotion or supervisor_bundle_mismatch:.*?'
            r'                    supervisor_bootstrap_verified = True', source, re.DOTALL,
        )
        self.assertEqual(len(blocks), 2)
        for block in blocks:
            for maintenance in (False, True):
                install, restart, verify = Mock(), Mock(), Mock(return_value={})
                namespace = dict(
                    os=os, supervisor_lacks_safe_promotion=True, supervisor_bundle_mismatch=False,
                    allow_active_webrtc_promotion=maintenance, supervisor_fingerprint_changed=True,
                    pre_promotion_handoff={'currentAppPath': 'canonical', 'currentBuild': {}, 'candidateBuild': {}},
                    candidate_app_path='stage', target_app='canonical', backup_app='backup',
                    vm_name='existing-vm', supervisor_port=49118, active_before_handoff='original',
                    install_staged_app_for_supervised_promotion=install,
                    set_managed_supervisor_app_path=Mock(), restart_supervisor=restart,
                    verify_managed_supervisor_handoff=verify,
                    supervisor_supports_safe_promotion=Mock(return_value=True),
                    supervisor_safe_for_managed_cutover=Mock(side_effect=AssertionError('legacy endpoint absent')),
                )
                with redirect_stdout(io.StringIO()):
                    if maintenance:
                        exec(textwrap.dedent(block), namespace)
                        restart.assert_called_once()
                        verify.assert_called_once_with('existing-vm', 49118, 'original', None)
                    else:
                        with self.assertRaisesRegex(RuntimeError, 'refusing to interrupt'):
                            exec(textwrap.dedent(block), namespace)
                        install.assert_not_called()
                        restart.assert_not_called()

    def test_reload_accepts_watchdog_bootstrap_race_but_rejects_missing_job(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        scripts = re.findall(
            r"def reload_managed_supervisor_launch_agent\(.*?script = r'''(.*?)'''\.encode",
            source, re.DOTALL,
        )
        self.assertEqual(len(scripts), 2)
        for script in scripts:
            for loaded in (True, False):
                calls = []
                def run(args, **kwargs):
                    calls.append(args[1])
                    failed = args[1] == 'bootstrap' or (args[1] == 'print' and not loaded)
                    return Mock(returncode=5 if failed else 0, stderr='bootstrap race')
                with patch('subprocess.run', side_effect=run):
                    if loaded:
                        exec(script, {})
                        self.assertEqual(calls[-1], 'kickstart')
                    else:
                        with self.assertRaisesRegex(RuntimeError, 'bootstrap failed'):
                            exec(script, {})
                        self.assertNotIn('kickstart', calls)

    def setUp(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        functions = re.findall(
            r'^def supervisor_supports_safe_promotion\(.*?(?=^def )',
            source, re.MULTILINE | re.DOTALL,
        )
        self.assertEqual(len(functions), 2, 'Both embedded rollout adapters require coverage')
        self.gates = []
        for function in functions:
            namespace = {}
            exec(function, namespace)
            self.gates.append(namespace['supervisor_supports_safe_promotion'])
        self.legacy = {
            'preservesUnpromotedCandidates': True,
            'protectsInFlightPromotionFromReaping': True,
            'durablePromotionState': True,
            'mcpCanaryVerifyTimeoutMs': 120000,
        }
        self.versions = {
            'pinnedMcpSdkConfigVersion': 1,
            'stableSdkHttpPublicationVersion': 2,
            'managedChromeExtensionReadinessVersion': 2,
            'retiredGenerationProfileRetentionVersion': 1,
            'activeWorkCutoverContinuityVersion': 1,
        }

    def accepted(self, gate, capabilities):
        return gate('existing-vm', 49118, {'supervisor': {'capabilities': capabilities}})

    def test_legacy_safe_promotion_alone_requires_supervisor_refresh(self):
        for gate in self.gates:
            self.assertFalse(self.accepted(gate, self.legacy))

    def test_each_required_fix_must_be_advertised_by_both_adapters(self):
        for gate in self.gates:
            for capability in self.versions:
                current = {**self.legacy, **self.versions}
                current.pop(capability)
                self.assertFalse(self.accepted(gate, current), capability)
                current[capability] = self.versions[capability] - 1
                self.assertFalse(self.accepted(gate, current), capability)
            self.assertTrue(self.accepted(gate, {**self.legacy, **self.versions}))

    def test_supervisor_advertises_the_versions_the_rollout_requires(self):
        source = (Path(__file__).parents[2] / 'packages/desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts').read_text()
        for capability, version in self.versions.items():
            self.assertRegex(source, rf'{capability}: {version},')
        self.assertIn('assertMcpCanarySdkSupport(nodePath, resourcesRoot)', source)


    def test_preflight_detects_files_replaced_under_a_live_supervisor(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        scripts = re.findall(
            r"def preflight_managed_supervisor_handoff\(.*?script = r'''(.*?)'''\.encode",
            source, re.DOTALL,
        )
        self.assertEqual(len(scripts), 2)
        for script in scripts:
            for installed in ('current', 'old'):
                with tempfile.TemporaryDirectory() as root:
                    app = Path(root) / 'canonical.app'
                    candidate = Path(root) / 'candidate.app'
                    for directory, fingerprint in ((app, installed), (candidate, 'current')):
                        target = directory / 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json'
                        target.parent.mkdir(parents=True)
                        target.write_text(json.dumps({'fingerprint': fingerprint, 'supervisorFingerprint': fingerprint}))
                    status = {'supervisor': {
                        'activeGenerationId': 'baseline',
                        'generations': {'baseline': {'desktopCaptureReady': True}},
                        'process': {'appPath': str(app), 'buildInfo': {'supervisorFingerprint': 'current'}},
                    }}
                    response = Mock()
                    response.__enter__ = Mock(return_value=response)
                    response.__exit__ = Mock(return_value=False)
                    response.read.return_value = json.dumps(status).encode()
                    output = io.StringIO()
                    with patch('sys.argv', ['preflight', str(candidate), '49118', 'baseline', '0']), \
                         patch('urllib.request.urlopen', return_value=response), \
                         patch('subprocess.run', return_value=Mock(stdout='')), redirect_stdout(output):
                        with self.assertRaises(SystemExit):
                            exec(script, {})
                    result = json.loads(output.getvalue())
                    self.assertFalse(result['updateRequired'])
                    self.assertEqual(result['installedBundleMatches'], installed == 'current')

    def test_candidate_failure_preserves_verified_supervisor_bundle(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        blocks = re.findall(
            r'                    # A canonical swap.*?(?=            try:\n                tart_shell)',
            source, re.DOTALL,
        )
        self.assertEqual(len(blocks), 2)
        for block in blocks:
            for verified in (False, True):
                restore = Mock()
                namespace = dict(
                    supervised_canonical_replaced=True, supervisor_bootstrap_verified=verified,
                    restore_supervised_canonical_app=restore,
                    supervisor_status=lambda *args: {'supervisor': {'activeGenerationId': 'baseline'}},
                    vm_name='existing-vm', target_app='canonical', backup_app='backup',
                    supervisor_port=49118, guest_lock_acquired=False,
                    device_name='Agle', device_id='existing-device', exc=RuntimeError('candidate failed'),
                )
                with self.assertRaises(SystemExit):
                    exec(textwrap.dedent(block), namespace)
                self.assertEqual(restore.call_count, 0 if verified else 1)

    def test_cutover_gate_blocks_every_active_continuity_surface(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        scripts = re.findall(
            r"def supervisor_safe_for_managed_cutover\(.*?script = r'''(.*?)'''\.encode",
            source,
            re.DOTALL,
        )
        self.assertEqual(len(scripts), 2)

        status = {
            'supervisor': {
                'activeGenerationId': 'baseline',
                'generations': {'baseline': {'mainPort': 49117}},
            }
        }

        def response(payload):
            value = Mock()
            value.__enter__ = Mock(return_value=value)
            value.__exit__ = Mock(return_value=False)
            value.read.return_value = json.dumps(payload).encode()
            return value

        cases = (
            {'success': True, 'activeProviderInvocations': 1,
             'activeProviderSessionIds': ['waiting-session']},
            {'success': True, 'activeWebRtcSessions': 1,
             'activeWebRtcSessionIds': ['desktop-session']},
            {'success': True, 'activeTaskRuns': [{'taskId': 'task', 'runId': 'run'}]},
            {'success': True, 'unknownProviderLinkages': 1,
             'providerTaskLinkages': [{'status': 'unknown'}]},
            {'success': False},
        )
        for script in scripts:
            for drain in cases:
                output = io.StringIO()
                with patch('sys.argv', ['cutover', '49118']), patch(
                    'urllib.request.urlopen',
                    side_effect=[response(status), response(drain)],
                ), patch('builtins.open', mock_open(read_data=json.dumps({
                    'token': 'private-fixture',
                }))), redirect_stdout(output):
                    exec(script, {})
                self.assertFalse(json.loads(output.getvalue())['safe'], drain)

    def test_cutover_gate_allows_only_a_fully_drained_runtime(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        scripts = re.findall(
            r"def supervisor_safe_for_managed_cutover\(.*?script = r'''(.*?)'''\.encode",
            source,
            re.DOTALL,
        )
        status = {
            'supervisor': {
                'activeGenerationId': 'baseline',
                'generations': {'baseline': {'mainPort': 49117}},
            }
        }
        drain = {
            'success': True,
            'activeProviderInvocations': 0,
            'activeWebRtcSessions': 0,
            'activeTaskRuns': [],
        }
        for script in scripts:
            responses = []
            for payload in (status, drain):
                value = Mock()
                value.__enter__ = Mock(return_value=value)
                value.__exit__ = Mock(return_value=False)
                value.read.return_value = json.dumps(payload).encode()
                responses.append(value)
            output = io.StringIO()
            urlopen = Mock(side_effect=responses)
            with patch('sys.argv', ['cutover', '49118']), patch(
                'urllib.request.urlopen', urlopen
            ), patch('builtins.open', mock_open(read_data=json.dumps({
                'token': 'private-fixture',
            }))), redirect_stdout(output):
                exec(script, {})
            self.assertTrue(json.loads(output.getvalue())['safe'])
            drain_request = urlopen.call_args_list[1].args[0]
            self.assertEqual(drain_request.full_url, 'http://127.0.0.1:49117/system/deploy/drain-status')
            self.assertEqual(drain_request.get_header('X-aglit-sdk-authorization'), 'private-fixture')


if __name__ == '__main__':
    unittest.main()
