"""Focused native cache regression checks; never builds or launches a device."""
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('native_inputs', Path(__file__).with_name('release-native-inputs.py'))
native = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)


class NativeCachePruneTests(unittest.TestCase):
    def setUp(self):
        output = Path.home() / '.aglit-ai/pipelines'
        output.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(prefix='native-prune-test-', dir=output)
        self.root = Path(self.temporary.name)
        self.cohorts = self.root / 'cohorts'
        self.cohorts.mkdir()

    def tearDown(self):
        self.temporary.cleanup()

    def cohort(self, letter, completed=False, stamp=100):
        path = self.cohorts / (letter * 64)
        path.mkdir()
        (path / 'owner.json').write_text(json.dumps({'owner': native.OWNER, 'fingerprint': path.name}))
        if completed:
            (path / 'manifest.json').write_text('{}')
            os.utime(path / 'manifest.json', (stamp, stamp))
        return path

    def test_readonly_go_cache_prunes_without_following_symlinks(self):
        old = self.cohort('a', completed=True)
        recent = self.cohort('b', completed=True, stamp=101)
        current = self.cohort('c')
        outside = self.root / 'outside'
        outside.mkdir()
        (outside / 'keep').write_text('keep')
        module = old / 'go-cache/mod/example@v1'
        module.mkdir(parents=True)
        (module / 'decode_test.go').write_text('package example\n')
        (module / 'link').symlink_to(outside, target_is_directory=True)
        module.chmod(0o555)
        try:
            native.prune(self.cohorts, current)
            self.assertFalse(old.exists())
            self.assertTrue((recent / 'manifest.json').exists())
            self.assertTrue((current / 'owner.json').exists())
            self.assertEqual((outside / 'keep').read_text(), 'keep')
        finally:
            if module.exists():
                module.chmod(0o755)

    @unittest.skipUnless(sys.platform == 'darwin', 'Native PID occurrence is macOS-specific')
    def test_live_consumer_preserves_its_completed_inputs(self):
        pinned = self.cohort('a', completed=True)
        disposable = self.cohort('b', completed=True, stamp=101)
        current = self.cohort('c')
        native.consumer_pin(pinned, native.occurrence(os.getpid()))
        native.prune(self.cohorts, current)
        self.assertTrue((pinned / 'manifest.json').exists())
        self.assertFalse(disposable.exists())
        self.assertTrue(current.exists())

    def test_missing_ownership_preserves_every_entry(self):
        old = self.cohort('a', completed=True)
        unknown = self.cohort('b', completed=True, stamp=101)
        (unknown / 'owner.json').unlink()
        current = self.cohort('c')
        with self.assertRaisesRegex(RuntimeError, 'Unknown native cache cohort preserved'):
            native.prune(self.cohorts, current)
        self.assertTrue(old.exists())
        self.assertTrue(unknown.exists())
        self.assertTrue(current.exists())


if __name__ == '__main__':
    unittest.main()
