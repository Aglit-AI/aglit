"""Exercise the actual embedded rollout preflight against retained media owners."""
import contextlib
import io
import json
import pathlib
import re
import subprocess
import sys
import tempfile
import textwrap
import os
import unittest
from unittest.mock import patch, Mock

SOURCE = pathlib.Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
SCRIPTS = re.findall(r"def preflight_managed_supervisor_handoff\(.*?script = r'''(.*?)'''\.encode", SOURCE, re.S)

class PublisherPreservationTest(unittest.TestCase):
    def test_maintenance_keeps_normal_generation_promotion_contract(self):
        functions = re.findall(r"def generation_promotion_payload\(.*?(?=\ndef promote_supervised_generation)", SOURCE, re.S)
        self.assertEqual(len(functions), 2)
        for function in functions:
            for maintenance in [False, True]:
                namespace = dict(json=json, allow_active_webrtc_promotion=maintenance)
                exec(function, namespace)
                payload = json.loads(namespace['generation_promotion_payload']('candidate.app', 'candidate'))
                self.assertEqual(payload, {'appPath':'candidate.app', 'generationId':'candidate'})

    def test_controller_adoption_uses_local_sdk_credential(self):
        scripts = re.findall(r"def restart_supervisor\(.*?script = r'''(.*?)'''\.encode", SOURCE, re.S)
        self.assertEqual(len(scripts), 2)
        for script in scripts:
            with tempfile.TemporaryDirectory() as directory:
                config = pathlib.Path(directory) / 'sdk.json'
                config.write_text(json.dumps({'token':'fixture-only'}))
                response = io.BytesIO(b'{"success":true}')
                response.status = 200
                with patch.dict('os.environ', {'AGLIT_API_SDK_IPC_CONFIG_PATH':str(config)}), patch.object(sys,'argv',['adopt','49118']), patch('urllib.request.urlopen',return_value=response) as request, patch('time.sleep'), contextlib.redirect_stdout(io.StringIO()):
                    exec(compile(script,'actual-controller-adoption','exec'),{})
                sent = request.call_args.args[0]
                self.assertEqual(sent.get_header('X-aglit-sdk-authorization'),'fixture-only')
                self.assertEqual(sent.full_url,'http://127.0.0.1:49118/__aglit/deploy/restart-supervisor')

    def test_changed_publisher_adopts_matching_controller(self):
        blocks = re.findall(
            r"                publisher_fingerprint_changed = \(.*?                    supervisor_bootstrap_verified = True",
            SOURCE, re.S,
        )
        self.assertEqual(len(blocks), 2)
        for block in blocks:
            for publisher, maintenance, bootstrapped in [('old-publisher', False, False), ('new-publisher', False, False), ('new-publisher', True, False), ('new-publisher', True, True)]:
                with self.subTest(publisher=publisher):
                    install, restart, reload = Mock(), Mock(), Mock()
                    verify = Mock(return_value={'supervisor':{'activeGenerationId':'active'}})
                    namespace = dict(
                        os=os, sys=sys, supervisor_lacks_safe_promotion=False,
                        allow_active_webrtc_promotion=maintenance,
                        supervisor_bootstrap_verified=bootstrapped,
                        reload_managed_supervisor_launch_agent=reload,
                        supervisor_bundle_mismatch=False, supervisor_fingerprint_changed=True,
                        pre_promotion_handoff={
                            'currentAppPath':'canonical',
                            'currentBuild':{'publisherFingerprint':'old-publisher','supervisorFingerprint':'old-controller'},
                            'candidateBuild':{'publisherFingerprint':publisher,'supervisorFingerprint':'new-controller'},
                        },
                        candidate_app_path='stage',target_app='canonical',backup_app='backup',
                        vm_name='existing-vm',supervisor_port=49118,active_before_handoff='active',
                        supervisor_status=Mock(return_value={'supervisor':{'capabilities':{'controllerServiceAdoptionVersion':1}}}),
                        install_staged_app_for_supervised_promotion=install,
                        set_managed_supervisor_app_path=Mock(),restart_supervisor=restart,
                        verify_managed_supervisor_handoff=verify,
                        supervisor_supports_safe_promotion=Mock(return_value=True),
                    )
                    with contextlib.redirect_stdout(io.StringIO()):
                        exec(textwrap.dedent(block),namespace)
                    if publisher == 'new-publisher' and not bootstrapped:
                        if maintenance:
                            reload.assert_called_once_with('existing-vm')
                            restart.assert_not_called()
                        else:
                            restart.assert_called_once_with('existing-vm',49118)
                            reload.assert_not_called()
                        verify.assert_called_once_with('existing-vm',49118,'active','new-controller',allow_generation_recovery=maintenance)
                    else:
                        install.assert_not_called()
                        restart.assert_not_called()
                        reload.assert_not_called()

    def test_maintenance_recovery_still_requires_health_capture_and_identity(self):
        functions = re.findall(r"def verify_managed_supervisor_handoff\(.*?(?=\ndef supervisor_supports_safe_promotion)", SOURCE, re.S)
        self.assertEqual(len(functions), 2)
        for function in functions:
            for capture, identity, health in [(True, True, True), (False, True, True), (True, False, True), (True, True, False)]:
                clock = Mock()
                clock.time.side_effect = [0, 0, 181]
                status = {'supervisor':{'activeGenerationId':'recovered','process':{'buildInfo':{'supervisorFingerprint':'new' if identity else 'old'}},'generations':{'recovered':{'desktopCaptureReady':capture,'lastHealth':{'mainOk':health,'remoteOk':health}}}}}
                namespace = dict(time=clock,supervisor_status=Mock(return_value=status),skip_desktop_capture_ready_gate=False)
                exec(function,namespace)
                call = namespace['verify_managed_supervisor_handoff']
                if capture and identity and health:
                    self.assertEqual(call('vm',49118,'previous','new',allow_generation_recovery=True),status)
                else:
                    with self.assertRaisesRegex(RuntimeError,'verification failed'):
                        call('vm',49118,'previous','new',allow_generation_recovery=True)

    def test_runtime_recovery_accepts_the_preserved_controller_with_exact_healthy_generation(self):
        functions = re.findall(r"def verify_managed_supervisor_handoff\(.*?(?=\ndef supervisor_supports_safe_promotion)", SOURCE, re.S)
        self.assertEqual(len(functions), 2)
        for function in functions:
            status = {'supervisor': {'activeGenerationId': 'requested',
                'process': {'buildInfo': {'supervisorFingerprint': 'preserved'}},
                'generations': {'requested': {'desktopCaptureReady': True,
                    'lastHealth': {'mainOk': True, 'remoteOk': True}}}}}
            clock = Mock()
            clock.time.side_effect = [0, 0, 181]
            namespace = dict(time=clock, supervisor_status=Mock(return_value=status),
                skip_desktop_capture_ready_gate=False)
            exec(function, namespace)
            call = namespace['verify_managed_supervisor_handoff']
            self.assertEqual(call('vm', 49118, 'requested', ['candidate', 'preserved']), status)
            clock.time.side_effect = [0, 0, 181]
            with self.assertRaisesRegex(RuntimeError, 'verification failed'):
                call('vm', 49118, 'requested', ['candidate', 'unrelated'])

    def test_both_adapters_allow_publisher_changes_through_preflight(self):
        self.assertEqual(len(SCRIPTS), 2)
        for script in SCRIPTS:
            for fingerprint in ['same-publisher', 'new-publisher', None]:
                with self.subTest(fingerprint=fingerprint), tempfile.TemporaryDirectory() as directory:
                    root = pathlib.Path(directory)
                    owner = root / 'owner.app'
                    candidate = root / 'candidate.app'
                    for app in [owner, candidate]:
                        runtime = app / 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app'
                        runtime.mkdir(parents=True)
                        (runtime / 'build-info.json').write_text(json.dumps({'supervisorFingerprint':'same-controller','publisherFingerprint':fingerprint if app == candidate else 'same-publisher'}))
                    token = root / 'sdk.json'
                    token.write_text(json.dumps({'token':'fixture-only'}))
                    status = {'supervisor':{'activeGenerationId':'active','process':{'appPath':str(owner),'buildInfo':{'supervisorFingerprint':'same-controller'}},'generations':{'active':{'desktopCaptureReady':True}},'persistentPublisher':{'alive':True,'ready':True,'fingerprint':'same-publisher'}}}
                    request = io.BytesIO(json.dumps(status).encode())
                    launch = subprocess.CompletedProcess([], 0, stdout='program = '+str(owner)+'/Contents/MacOS/Aglit AI')
                    with patch.dict('os.environ', {'AGLIT_API_SDK_IPC_CONFIG_PATH':str(token)}), patch('urllib.request.urlopen',return_value=request), patch('subprocess.run',return_value=launch), patch.object(sys,'argv',['preflight',str(candidate),'49118','active','0']), contextlib.redirect_stdout(io.StringIO()):
                        with self.assertRaises(SystemExit) as exited:
                            exec(compile(script,'actual-managed-preflight','exec'),{})
                        self.assertEqual(exited.exception.code,0)

if __name__ == '__main__':
    unittest.main()
