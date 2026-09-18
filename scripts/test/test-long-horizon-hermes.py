"""Behavioral integration checks. Run with a Python env containing lh-harness==0.1.7."""
import json
import os
import signal
import time
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'packages/desktop-app/api/src/services/harness/long-horizon-hermes/loop-bootstrap.ts'
BOOTSTRAP = SOURCE.read_text().split('String.raw`', 1)[1].rsplit('`;', 1)[0]
FAKE = '''
import json, sys
from pathlib import Path
role, root, mode = sys.argv[1:4]
codex = mode.startswith('codex:')
mode = mode.removeprefix('codex:')
root = Path(root)
countfile = root / (role + '-count')
count = int(countfile.read_text()) + 1 if countfile.exists() else 1
countfile.write_text(str(count))
if mode == 'crash' and role == 'manager' and count == 1:
    print('native process crashed', file=sys.stderr)
    sys.exit(17)
if role == 'manager':
    text = 'Next: done' if mode == 'premature' or (root / 'executed').exists() else 'Next: cli\\n\\nCurrent Task State:\\nWork pending'
elif role == 'executor':
    if mode == 'cancel':
        import os, time
        (root / 'child-pid').write_text(str(os.getpid()))
        time.sleep(60)
    (root / 'executed').write_text('actual work evidence')
    text = 'Work complete; inspect executed file for proof.'
elif role == 'auditor':
    text = 'Status: complete\\nIntegrity: clean\\nContract audit: aligned\\nAudit facts: executed file verified' if mode != 'reject' else 'Status: incomplete\\nIntegrity: suspect\\nContract audit: unknown\\nGap: missing proof'
elif role == 'handoff':
    (root / 'handed-off').write_text('audited reply delivered')
    text = 'Delivered'
else:
    text = 'The verified task is complete.'
if codex:
    if mode == 'reconnect':
        print(json.dumps({'type':'error','message':'Reconnecting... 1/5'}))
    print(json.dumps({'type':'thread.started','thread_id':'private-role-thread'}))
    print(json.dumps({'type':'item.completed','item':{'type':'agent_message','text':'Internal progress'}}))
    print(json.dumps({'type':'item.started','item':{'id':'tool-1','type':'mcp_tool_call','tool':'verify','arguments':{}}}))
    print(json.dumps({'type':'item.completed','item':{'id':'tool-1','type':'mcp_tool_call','status':'completed'}}))
    print(json.dumps({'type':'item.completed','item':{'type':'agent_message','text':text}}))
    print(json.dumps({'type':'turn.completed','usage':{}}))
    if mode == 'turnfail':
        print(json.dumps({'type':'turn.failed','error':{'message':'Native turn failed despite zero process exit'}}))
else:
    print(json.dumps({'type':'result','text':text,'exit_code':0}))
'''

class LongHorizonIntegration(unittest.TestCase):
    def run_mode(self, mode):
        with tempfile.TemporaryDirectory(prefix='aglit-lh-test-') as temp:
            root = Path(temp)
            fake = root / 'fake-hermes.py'
            fake.write_text(FAKE)
            roles = {role: {'command': sys.executable, 'args': [str(fake), role, temp, mode],
                            'cwd': temp, 'env': {}} for role in
                     ['manager', 'executor', 'auditor', 'final_response', 'handoff']}
            spec = root / 'invocation.json'
            spec.write_text(json.dumps({'root': temp, 'workspace': temp, 'task': 'Produce a verified result',
                                        'max_rounds': 4, 'roles': roles,
                                        'native_format': 'codex' if mode.startswith('codex:') else 'hermes'}))
            result = subprocess.run([sys.executable, '-c', BOOTSTRAP, str(spec)],
                                    capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads((root / 'logs' / 'role_orchestration' / 'report.json').read_text())
            if mode.startswith('codex:'):
                native_files = list((root / 'logs').rglob('*.native.jsonl'))
                self.assertTrue(native_files)
                native_events = [json.loads(line) for file in native_files for line in file.read_text().splitlines()]
                self.assertTrue(any(event['type'] == 'thread.started' for event in native_events))
            return report, (root / 'handed-off').exists(), result.stdout

    def test_audited_completion_delivers_reply(self):
        report, handed_off, _ = self.run_mode('success')
        self.assertTrue(report['completion_satisfied'])
        self.assertTrue(handed_off)

    def test_codex_json_completion_delivers_only_after_audit(self):
        report, handed_off, output = self.run_mode('codex:success')
        self.assertTrue(report['completion_satisfied'])
        self.assertTrue(handed_off)
        self.assertIn('"type": "tool_result"', output)
        self.assertNotIn('Internal progress', output)
        self.assertNotIn('private-role-thread', output)

    def test_codex_native_crash_recovers_from_ledger(self):
        report, handed_off, _ = self.run_mode('codex:crash')
        self.assertTrue(report['completion_satisfied'])
        self.assertTrue(handed_off)
        self.assertEqual(report['rounds'][0]['manager_status']['status'], 'error')

    def test_codex_premature_done_and_rejected_proof_cannot_handoff(self):
        for mode in ['codex:premature', 'codex:reject']:
            with self.subTest(mode=mode):
                report, handed_off, _ = self.run_mode(mode)
                self.assertFalse(report['completion_satisfied'])
                self.assertFalse(handed_off)

    def test_codex_failed_turn_is_not_success_with_zero_process_exit(self):
        report, handed_off, _ = self.run_mode('codex:turnfail')
        self.assertFalse(report['completion_satisfied'])
        self.assertFalse(handed_off)

    def test_codex_reconnecting_notice_does_not_discard_successful_turn(self):
        report, handed_off, _ = self.run_mode('codex:reconnect')
        self.assertTrue(report['completion_satisfied'])
        self.assertTrue(handed_off)

    def test_native_crash_recovers_from_same_ledger(self):
        report, handed_off, _ = self.run_mode('crash')
        self.assertTrue(report['completion_satisfied'])
        self.assertTrue(handed_off)
        self.assertGreaterEqual(len(report['rounds']), 3)
        self.assertEqual(report['rounds'][0]['manager_status']['status'], 'error')

    def test_premature_manager_done_cannot_deliver_reply(self):
        report, handed_off, output = self.run_mode('premature')
        self.assertFalse(report['completion_satisfied'])
        self.assertFalse(handed_off)
        self.assertIn('LongHorizon task remains', output)

    @unittest.skipIf(os.name == 'nt', 'POSIX process-group cleanup contract')
    def test_user_stop_cleans_up_episode_and_does_not_reply(self):
        with tempfile.TemporaryDirectory(prefix='aglit-lh-stop-') as temp:
            root = Path(temp)
            fake = root / 'fake-hermes.py'
            fake.write_text(FAKE)
            roles = {role: {'command': sys.executable, 'args': [str(fake), role, temp, 'cancel'],
                            'cwd': temp, 'env': {}} for role in
                     ['manager', 'executor', 'auditor', 'final_response', 'handoff']}
            spec = root / 'invocation.json'
            spec.write_text(json.dumps({'root': temp, 'workspace': temp, 'task': 'Do work',
                                        'max_rounds': 4, 'roles': roles}))
            proc = subprocess.Popen([sys.executable, '-c', BOOTSTRAP, str(spec)],
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                deadline = time.monotonic() + 15
                while not (root / 'child-pid').exists() and time.monotonic() < deadline:
                    time.sleep(0.05)
                self.assertTrue((root / 'child-pid').exists())
                child_pid = int((root / 'child-pid').read_text())
                proc.send_signal(signal.SIGTERM)
                proc.communicate(timeout=15)
                self.assertFalse((root / 'handed-off').exists())
                with self.assertRaises(ProcessLookupError):
                    os.kill(child_pid, 0)
                report = json.loads((root / 'logs/role_orchestration/report.json').read_text())
                self.assertEqual(report['status'], 'cancelled')
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.communicate()

    def test_rejected_proof_cannot_deliver_reply(self):
        report, handed_off, _ = self.run_mode('reject')
        self.assertFalse(report['completion_satisfied'])
        self.assertFalse(handed_off)

if __name__ == '__main__':
    unittest.main()
