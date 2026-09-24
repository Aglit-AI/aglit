"""Stale capture readiness must be revalidated, never blindly bypassed."""
import io
import json
import pathlib
import re
import unittest
from unittest.mock import patch

SOURCE = pathlib.Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
SCRIPTS = re.findall(r"def preflight_managed_supervisor_handoff\(.*?script = r'''(.*?)'''\.encode", SOURCE, re.S)

class CapturePreflightTest(unittest.TestCase):
    def run_gate(self, script, probe, ready=False, port=49258):
        import urllib.request
        start = script.index("if actual_active_id and active.get('desktopCaptureReady')")
        gate = script[start:script.index('\nloaded = ', start)]
        response = io.BytesIO(json.dumps(probe).encode())
        with patch('urllib.request.urlopen', return_value=response) as request:
            exec(gate, {'actual_active_id':'active', 'active':{'desktopCaptureReady':ready,'remotePort':port}, 'skip_desktop_capture_ready_gate':False, 'urllib':__import__('urllib'), 'json':json, 'remote_port':49118, 'read_status':lambda *args: {'success':True}})
            return request.call_count

    def test_live_capture_recovers_stale_flag_in_both_adapters(self):
        self.assertEqual(len(SCRIPTS),2)
        for script in SCRIPTS:
            self.assertEqual(self.run_gate(script, {'success':True,'generationId':'active'}),1)

    def test_failed_or_wrong_generation_never_passes(self):
        for script in SCRIPTS:
            for probe in [{'success':False,'generationId':'active'}, {'success':True,'generationId':'other'}, {}]:
                with self.assertRaisesRegex(RuntimeError,'failed live desktop'):
                    self.run_gate(script,probe)

    def test_missing_port_fails(self):
        for script in SCRIPTS:
            with self.assertRaisesRegex(RuntimeError,'no capture probe port'):
                self.run_gate(script,{},port=0)

    def test_existing_readiness_does_not_restart_helper(self):
        for script in SCRIPTS:
            self.assertEqual(self.run_gate(script,{},ready=True),0)

if __name__ == '__main__':
    unittest.main()
