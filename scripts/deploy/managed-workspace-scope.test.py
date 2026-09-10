"""Exercise the embedded managed Mac workspace handoff without restarting a VM."""
import ast
import json
from pathlib import Path
from types import SimpleNamespace
import unittest


class ManagedWorkspaceScopeTest(unittest.TestCase):
    def setUp(self):
        source = Path(__file__).with_name('deploy-remote-mac-app.sh').read_text()
        start = source.index('def ensure_managed_supervisor_workspace_scope(')
        end = source.index('\ndef ', start + 5)
        self.namespace = {'json': json}
        exec(source[start:end], self.namespace)
        self.restarts = []
        self.namespace['restart_supervisor'] = lambda *args: self.restarts.append(args)

    def run_check(self, allowed, results):
        responses = iter(results)

        def run_guest(vm, argv, script, **kwargs):
            self.assertIsInstance(script, bytes)
            ast.parse(script)
            self.assertEqual(json.loads(argv[1]), ['workspace-aglit'])
            return SimpleNamespace(stdout=json.dumps({'matches': next(responses)}).encode())

        self.namespace.update(
            supervisor_python=run_guest,
            allow_active_webrtc_promotion=allowed,
        )
        self.namespace['ensure_managed_supervisor_workspace_scope'](
            'managed-vm', 49118, ['workspace-aglit']
        )

    def test_matching_assignment_preserves_supervisor(self):
        self.run_check(False, [True])
        self.assertEqual(self.restarts, [])

    def test_stale_assignment_requires_maintenance(self):
        with self.assertRaisesRegex(RuntimeError, 'controlled supervisor handoff'):
            self.run_check(False, [False])
        self.assertEqual(self.restarts, [])

    def test_authorized_handoff_verifies_correction(self):
        self.run_check(True, [False, True])
        self.assertEqual(self.restarts, [('managed-vm', 49118)])

    def test_uncorrected_assignment_cannot_report_success(self):
        with self.assertRaisesRegex(RuntimeError, 'still stale'):
            self.run_check(True, [False, False])


if __name__ == '__main__':
    unittest.main()
