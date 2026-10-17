import contextlib
import importlib.util
import io
import json
import pathlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('pruner', pathlib.Path(__file__).with_name('prune-merged-worktrees.py'))
pruner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pruner)

class FairScanTests(unittest.TestCase):
    def test_removed_cursor_entry_does_not_restart_scan(self):
        entries = [{'worktree': p} for p in ['/d', '/a', '/c']]
        self.assertEqual([r['worktree'] for r in pruner.rotate_entries(entries, '/b')], ['/c', '/d', '/a'])

    def test_cursor_wraps(self):
        entries = [{'worktree': p} for p in ['/a', '/b']]
        self.assertEqual(pruner.rotate_entries(entries, '/z'), entries)

    def test_concurrent_cursor_custody_is_exclusive(self):
        with tempfile.TemporaryDirectory(dir=pathlib.Path(__file__).resolve().parent) as root:
            repo = pathlib.Path(root)
            path = repo / 'cursor.json'
            lock, after = pruner.acquire_state(path, repo)
            try:
                self.assertEqual(after, '')
                with self.assertRaisesRegex(RuntimeError, 'already running'):
                    pruner.acquire_state(path, repo)
                pruner.save_cursor(path, repo, '/b')
            finally:
                lock.close()
            lock, after = pruner.acquire_state(path, repo)
            lock.close()
            self.assertEqual(after, '/b')

    def test_symlink_cursor_rejected(self):
        with tempfile.TemporaryDirectory(dir=pathlib.Path(__file__).resolve().parent) as root:
            repo = pathlib.Path(root)
            (repo / 'target').write_text('{}')
            (repo / 'cursor').symlink_to(repo / 'target')
            with self.assertRaises(RuntimeError):
                pruner.acquire_state(repo / 'cursor', repo)

    def run_main(self, root, argv, inspect, *, references='complete', timing=None):
        repo = pathlib.Path(root)
        entries = [{'worktree': str(repo / name)} for name in ['a', 'b', 'c']]
        def git(path, *args, **kwargs):
            return subprocess.CompletedProcess([], 0, str(repo) if args == ('rev-parse', '--show-toplevel') else '', '')
        out = io.StringIO()
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch('sys.argv', ['pruner', '--repo', root, '--allowed-root', root, *argv]))
            stack.enter_context(patch.object(pruner, 'git', side_effect=git))
            stack.enter_context(patch.object(pruner, 'worktrees', return_value=iter(entries)))
            stack.enter_context(patch.object(pruner, 'inspect', side_effect=inspect))
            if isinstance(references, Exception):
                stack.enter_context(patch.object(pruner, 'runtime_references', side_effect=references))
            else:
                stack.enter_context(patch.object(pruner, 'runtime_references', return_value=references))
            if timing:
                stack.enter_context(patch.object(pruner.time, 'monotonic', side_effect=timing))
            stack.enter_context(contextlib.redirect_stdout(out))
            pruner.main()
        return [json.loads(line) for line in out.getvalue().splitlines()]

    def test_budget_resume_reaches_later_checkout_on_next_run(self):
        with tempfile.TemporaryDirectory(dir=pathlib.Path(__file__).resolve().parent) as root:
            cursor = pathlib.Path(root) / 'cursor.json'
            def keep(repo, path, entry, **kw):
                return {'path': str(path), 'action': 'keep', 'reason': 'unmerged-commit'}
            args = ['--apply', '--budget-seconds', '1', '--state-file', str(cursor)]
            first = self.run_main(root, args, keep, timing=[0, 0, 2, 2])
            self.assertEqual(first[-1]['inspectedCount'], 1)
            self.assertEqual(json.loads(cursor.read_text())['after'], root + '/a')
            second = self.run_main(root, args, keep, timing=[0, 0, 2, 2])
            self.assertEqual(second[0]['path'], root + '/b')
            self.assertEqual(json.loads(cursor.read_text())['after'], root + '/b')

    def test_reference_failure_preserves_every_row_and_cursor(self):
        with tempfile.TemporaryDirectory(dir=pathlib.Path(__file__).resolve().parent) as root:
            cursor = pathlib.Path(root) / 'cursor.json'
            pruner.save_cursor(cursor, pathlib.Path(root), root + '/b')
            before = cursor.read_bytes()
            rows = self.run_main(root, ['--apply', '--state-file', str(cursor)],
                                 lambda *a, **k: self.fail('must not inspect without references'),
                                 references=RuntimeError('inventory unavailable'))
            self.assertEqual(rows[-1]['inspectedCount'], 0)
            self.assertEqual(rows[-1]['summary']['removed'], 0)
            self.assertEqual(cursor.read_bytes(), before)
            self.assertEqual(rows[-1]['representedCount'], 3)

    def test_dirty_and_unmerged_outputs_are_never_disposable(self):
        self.assertFalse(pruner.disposable_ignored('.env'))
        self.assertFalse(pruner.disposable_ignored('packages/desktop-app/.cache/'))
        self.assertTrue(pruner.disposable_ignored('node_modules/'))

if __name__ == '__main__':
    unittest.main()
