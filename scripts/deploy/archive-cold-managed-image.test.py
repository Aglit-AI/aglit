import gzip
import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('cold_archive', Path(__file__).with_name('archive-cold-managed-image.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.source = Path(self.tmp.name).resolve() / 'old.qcow2'
        self.archive = Path(self.tmp.name).resolve() / 'old.qcow2.gz'
        self.content = b'QFI\xfb' + b'preserved VM contents\x00' * 500
        self.source.write_bytes(self.content)
        self.expected = module.fingerprint(self.source)

    def tearDown(self):
        self.tmp.cleanup()

    def test_verified_archive_preserves_every_byte_before_reclaim(self):
        seen = []
        result = module.archive_image(self.source, self.archive, self.expected,
                                      apply=True, unused=lambda p: seen.append(p.exists()))
        self.assertEqual(seen, [True, True])
        self.assertFalse(self.source.exists())
        self.assertTrue(result['verified'])
        self.assertEqual(gzip.decompress(self.archive.read_bytes()), self.content)

    def test_changed_source_before_reclaim_is_preserved(self):
        calls = []
        def unused(path):
            calls.append(True)
            if len(calls) == 2:
                path.write_bytes(self.content + b'new data')
        with self.assertRaisesRegex(RuntimeError, 'Source changed before reclaim'):
            module.archive_image(self.source, self.archive, self.expected, apply=True, unused=unused)
        self.assertEqual(self.source.read_bytes(), self.content + b'new data')
        self.assertEqual(gzip.decompress(self.archive.read_bytes()), self.content)

    def test_failed_ownership_inventory_preserves_original(self):
        def denied(path):
            raise RuntimeError('inventory failed')
        with self.assertRaisesRegex(RuntimeError, 'inventory failed'):
            module.archive_image(self.source, self.archive, self.expected, apply=True, unused=denied)
        self.assertEqual(self.source.read_bytes(), self.content)
        self.assertFalse(self.archive.exists())

    def test_default_archives_without_removing_original(self):
        result = module.archive_image(self.source, self.archive, self.expected, unused=lambda p: None)
        self.assertFalse(result['originalRemoved'])
        self.assertEqual(self.source.read_bytes(), self.content)


if __name__ == '__main__':
    unittest.main()
