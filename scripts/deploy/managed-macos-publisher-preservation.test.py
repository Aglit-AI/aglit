"""Exercise the actual embedded rollout preflight against retained media owners."""
import contextlib
import io
import json
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SOURCE = pathlib.Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
SCRIPTS = re.findall(r"def preflight_managed_supervisor_handoff\(.*?script = r'''(.*?)'''\.encode", SOURCE, re.S)

class PublisherPreservationTest(unittest.TestCase):
    def test_both_adapters_reject_changed_or_missing_publisher_before_handoff(self):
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
                        if fingerprint == 'same-publisher':
                            with self.assertRaises(SystemExit) as exited:
                                exec(compile(script,'actual-managed-preflight','exec'),{})
                            self.assertEqual(exited.exception.code,0)
                        else:
                            with self.assertRaisesRegex(RuntimeError,'preserving media handoff'):
                                exec(compile(script,'actual-managed-preflight','exec'),{})

if __name__ == '__main__':
    unittest.main()
