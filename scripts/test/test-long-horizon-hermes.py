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
                                        'max_rounds': 4, 'roles': roles}))
            result = subprocess.run([sys.executable, '-c', BOOTSTRAP, str(spec)],
                                    capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads((root / 'logs' / 'role_orchestration' / 'report.json').read_text())
            return report, (root / 'handed-off').exists(), result.stdout

    def test_audited_completion_delivers_reply(self):
        report, handed_off, _ = self.run_mode('success')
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
