import importlib.util
import io
import pathlib
import unittest


SPEC = importlib.util.spec_from_file_location(
    'release_scanner', pathlib.Path(__file__).with_name('scan-github-release.py')
)
scanner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(scanner)


class ReleaseEmailScanTest(unittest.TestCase):
    def test_checks_neighboring_window_with_an_invalid_anchor(self):
        # The first @ creates a window that ends inside the long TLD. The
        # original rule recognizes that window's end as a word boundary.
        tail = b'a@b.' + b'a' * 64
        self.assertIsNone(scanner.matches_private_data(tail))
        self.assertEqual(
            scanner.matches_private_data(b'@' + b' ' * 309 + tail), 'email-address'
        )

    def test_accepts_maximum_domain_before_the_tld(self):
        self.assertEqual(
            scanner.matches_private_data(b'a@b' + b'-' * 190 + b'.com'), 'email-address'
        )
        self.assertIsNone(scanner.matches_private_data(b'a@b' + b'-' * 191 + b'.com'))

    def test_detects_encoded_email_split_across_reads(self):
        for address in (b'a\\x40b.com', 'allen@aglit.ai'.encode('utf-16-le'),
                        'allen@aglit.ai'.encode('utf-16-be')):
            with self.subTest(address=address):
                data = b' ' * (1024 * 1024 - 2) + address
                with self.assertRaisesRegex(scanner.Rejected, '^email-address$'):
                    scanner.scan_stream(io.BytesIO(data), len(data))


if __name__ == '__main__':
    unittest.main()
